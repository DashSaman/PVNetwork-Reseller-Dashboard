// Display snapshots only. Accounting and writes must always read fresh panel data.
type Entry<T> = { value?: T; at: number; flight?: Promise<void>; controller?: AbortController; error?: string; failedAt?: number; latencyMs?: number; retryAt: number };
export type DisplayCache<T> = { entries: Map<string, Entry<T>> };
export function createDisplayCache<T>(): DisplayCache<T> { return { entries: new Map() }; }
const shared = globalThis as { __pvnetDisplayCache?: DisplayCache<unknown>; __pvnetInventoryGeneration?: number };
export function inventoryGeneration() { return shared.__pvnetInventoryGeneration ?? 0; }
export function sharedDisplayCache<T>(): DisplayCache<T> {
  return (shared.__pvnetDisplayCache ??= createDisplayCache()) as DisplayCache<T>;
}
export function clearDisplayCache<T>(cache: DisplayCache<T>) {
  for (const entry of cache.entries.values()) entry.controller?.abort();
  cache.entries.clear();
  if (cache === shared.__pvnetDisplayCache) shared.__pvnetInventoryGeneration = inventoryGeneration() + 1;
}
// A successful scheduled inventory can serve the UI. Never read this cache
// back into the meter, or publish a result across a write/config change.
export function publishDisplayEntry<T>(key: string, value: T, started: number, generation: number) {
  const cache = sharedDisplayCache<T>();
  const current = cache.entries.get(key);
  const now = Date.now();
  if (generation !== inventoryGeneration() || started <= (current?.at ?? 0) ||
      started > now || now - started > 30_000) return;
  cache.entries.set(key, { value, at: started, latencyMs: now - started, retryAt: 0 });
  current?.controller?.abort();
}
export async function readDisplayEntry<T>(
  cache: DisplayCache<T>, key: string, loader: (signal: AbortSignal) => Promise<T>,
  options: { deadlineMs: number; freshMs: number; maxAgeMs: number; retryMs: number; awaitRefresh?: boolean },
) {
  let entry = cache.entries.get(key);
  if (!entry) { entry = { at: 0, retryAt: 0 }; cache.entries.set(key, entry); }
  const current = entry;
  const now = Date.now();
  if ((!current.at || now - current.at > options.freshMs) && !current.flight && now >= current.retryAt) {
    current.controller = new AbortController();
    const started = Date.now();
    current.flight = Promise.resolve().then(() => loader(current.controller!.signal)).then(value => {
      if (cache.entries.get(key) !== current) return;
      current.value = value; current.at = Date.now(); current.latencyMs = current.at - started; current.error = undefined;
    }).catch((e: unknown) => {
      if (cache.entries.get(key) === current) { current.error = e instanceof Error ? e.message : "Read failed"; current.failedAt = Date.now(); }
    }).finally(() => {
      current.flight = undefined; current.controller = undefined;
      current.retryAt = current.error ? Date.now() + options.retryMs : 0;
    });
  }
  // A cold request has a small display deadline; the shared bounded fetch keeps
  // running so a slow response can complete rather than being discarded forever.
  if (current.flight && (current.value === undefined || options.awaitRefresh && now - current.at > options.freshMs)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([current.flight, new Promise<void>(resolve => { timer = setTimeout(resolve, options.deadlineMs); })]); }
    finally { if (timer) clearTimeout(timer); }
  }
  if (cache.entries.get(key) !== current) return { value: undefined, pending: true, stale: false, observedAt: null, error: undefined, latencyMs: null };
  const age = Date.now() - current.at;
  return {
    value: age <= options.maxAgeMs ? current.value : undefined,
    pending: !!current.flight,
    stale: !!current.at && age > options.freshMs,
    observedAt: current.at || null,
    error: current.error,
    failedAt: current.failedAt || null,
    latencyMs: current.latencyMs ?? null,
  };
}

// Keep only a bounded, short-lived reading, never a credential or a panel
// response. Admin charts can use it between the durable half-hour samples.
type UsagePoint = { owner: string; usedGB: number; at: number };
const points = ((globalThis as { __pvUsagePoints?: Map<string, UsagePoint> }).__pvUsagePoints ??= new Map());
export function rememberUsage(id: string, point: UsagePoint) {
  if (!id || !point.owner || !Number.isFinite(point.usedGB) || point.usedGB < 0 ||
      !Number.isSafeInteger(point.at) || point.at > Date.now() || point.at <= (points.get(id)?.at ?? 0)) return;
  points.delete(id);
  points.set(id, point);
  if (points.size > 20_000) points.delete(points.keys().next().value!);
}
export function lastUsage(id: string, owner: string, now: number) {
  const point = points.get(id);
  if (point && point.owner === owner && point.at <= now && now - point.at < 3_600_000) return point;
}
