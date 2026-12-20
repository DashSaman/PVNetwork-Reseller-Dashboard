import type { PanelAuth, PanelApiResult, PanelClient } from "./panel";
import type { NodeTls } from './private-node-http';
import { createHash } from 'node:crypto';

/** Explicit repair peers, never additional billing/statistics panels. */
export type NodePeer = {
  key: string;
  baseUrl: string;
  token: string;
  masterInboundIds: number[];
  tls?: NodeTls;
  nativeNodeId?: number;
  /** Historical endpoint for the same native node; retain its journal key. */
  nativeAliasNodeId?: number;
};
type RecordData = Record<string, unknown>;
type ClientDetail = { client: RecordData; inboundIds: number[]; usedTraffic?: unknown };
export type NativeRequest = <T>(auth: PanelAuth, path: string, init?: { method?: string; json?: unknown }) => Promise<PanelApiResult<T>>;
type RevokeStep = { key: string; ids: number[]; identity: string; endpoint: string; before?: RecordData; usageBefore?: number };
export type MembershipRevokeProgress = { version: 1; email: string; subId: string; removed: number[]; steps: RevokeStep[] };
type Step = { key: string; identity: string; status: "PENDING" | "STARTED" | "DONE"; wasEnabled?: boolean; reactivateExhausted?: boolean; usageBytes?: number; retainedDetachedUsage?: number; resetScope?: string };
export type NodeMutationState = { version: 1; email: string; op: "delete" | "reset"; steps: Step[]; deleteTargets?: string[]; deleteVerified?: boolean };
export type NodeMutationProgress = {
  load(): Promise<NodeMutationState | undefined>;
  save(state: NodeMutationState): Promise<void>;
  expectedSubId?: string;
  keepDisabled?: boolean;
  previousResetState?: NodeMutationState;
  preserveExplicitDisable?: boolean;
  checkpointUsage?(bytes: number): Promise<void>;
};
const failure = (reason: string): PanelApiResult => ({ ok: false, msg: `NODE_SYNC_FAILED: ${reason} — عملیات کامل نشده؛ پس از رفع مشکل دوباره ادامه دهید` });
function identity(c: RecordData): string {
  return typeof c.uuid === "string" && c.uuid ? c.uuid : typeof c.id === "string" ? c.id : "";
}
function missing(r: PanelApiResult): boolean {
  return !r.ok && /^(?:client )?(?:not found|does not exist)$|^obtain \(record not found\)$|^کلاینت یافت نشد[.!]?$/.test((r.msg || "").trim().toLowerCase());
}
async function detail(request: NativeRequest, auth: PanelAuth, email: string): Promise<ClientDetail | null> {
  const r = await request<ClientDetail>(auth, `/panel/api/clients/get/${encodeURIComponent(email)}`);
  if (missing(r)) return null;
  if (!r.ok || !r.data?.client || r.data.client.email !== email || !identity(r.data.client) || !Array.isArray(r.data.inboundIds)) throw new Error("خواندن مشخصات معتبر حساب ممکن نشد");
  return r.data;
}

/** A successful write is not evidence that every requested location was saved. */
export async function ensureClientMembership(auth: PanelAuth, email: string, inboundIds: number[], request: NativeRequest, expected?: Partial<PanelClient>, attempts = 1): Promise<PanelApiResult> {
  try {
    let current = await detail(request, auth, email);
    let pending = false;
    if (!current) return failure("حساب ساخته‌شده در پنل تأیید نشد");
    if (expected?.subId && current.client.subId !== expected.subId) return failure("شناسهٔ اشتراک با درخواست ساخت مطابقت ندارد");
    if (expected?.id && identity(current.client) !== expected.id) return failure("هویت حساب با درخواست ساخت مطابقت ندارد");
    for (let attempt = 0; attempt < attempts; attempt++) {
      const missingIds = [...new Set(inboundIds)].filter(id => !current!.inboundIds.includes(id));
      if (!missingIds.length) break;
      const attached = await request(auth, `/panel/api/clients/${encodeURIComponent(email)}/attach`, { method: "POST", json: { inboundIds: missingIds } });
      if (!attached.ok) return failure("تکمیل اینباندهای انتخابی موفق نبود");
      pending ||= (attached.data as { nodePending?: boolean } | undefined)?.nodePending === true;
      const before = current;
      current = await detail(request, auth, email);
      if (!current) return failure("تأیید اینباندها ممکن نشد");
      assertSame(before.client, current.client);
      if (expected?.subId && current.client.subId !== expected.subId) return failure("شناسهٔ اشتراک پس از اتصال تغییر کرد");
    }
    if (!inboundIds.every(id => current!.inboundIds.includes(id))) return failure("همهٔ اینباندهای انتخابی هنوز ثبت نشده‌اند");
    if (expected && !creationFieldsMatch(current.client, expected)) return failure("مشخصات ثبت‌شدهٔ حساب با درخواست ساخت یکسان نیست");
    return pending ? { ok: false, pending: true, msg: "ثبت حساب تأیید شد؛ همگام‌سازی لوکیشن‌ها در جریان است" } : { ok: true };
  } catch { return failure("تأیید هویت و اینباندهای حساب ممکن نشد"); }
}

function creationFieldsMatch(actual: RecordData, expected: Partial<PanelClient>): boolean {
  return (!expected.id || identity(actual) === expected.id) && (["email", "totalGB", "expiryTime", "enable", "subId", "limitIp"] as const).every(k => expected[k] === undefined || actual[k] === expected[k]);
}
/** This verification never attaches, adds, enables or resets a customer. */
export async function verifyClientCreationRecord(auth: PanelAuth, email: string, inboundIds: number[], expected: Partial<PanelClient>, request: NativeRequest): Promise<PanelApiResult> {
  try { const current = await detail(request, auth, email); return current && creationFieldsMatch(current.client, expected) && inboundIds.every(id => current.inboundIds.includes(id)) ? { ok: true } : failure("ثبت کامل حساب با مشخصات اصلی تأیید نشد"); }
  catch { return failure("خواندن حساب ساخته‌شده ممکن نشد"); }
}
type InboundHost = { id: number; nodeId?: number | null };

/** Read the current controller mapping, including newly added or moved
 * inbounds. For older panels the full catalog is the fallback. */
async function liveHostingNodes(auth: PanelAuth, ids: number[], request: NativeRequest): Promise<Map<number, number | null> | null> {
  const targets = [...new Set(ids)];
  if (!targets.length) return new Map();
  for (const endpoint of ['/panel/api/inbounds/options', '/panel/api/inbounds/list']) {
    const catalog = await request<InboundHost[]>(auth, endpoint);
    if (!catalog.ok || !Array.isArray(catalog.data)) continue;
    const hosts = new Map<number, number | null>();
    for (const id of targets) {
      const matches = catalog.data.filter(inbound => inbound.id === id);
      if (matches.length !== 1) break;
      const node = matches[0].nodeId ?? null;
      if (node !== null && (!Number.isSafeInteger(node) || node <= 0)) break;
      hosts.set(id, node);
    }
    if (hosts.size === targets.length) return hosts;
  }
  return null;
}

async function peersFor(auth: PanelAuth, master: ClientDetail, request: NativeRequest): Promise<NodePeer[]> {
  const peers = auth.nodePeers || [];
  const hosts = peers.some(peer => peer.nativeNodeId !== undefined || peer.nativeAliasNodeId !== undefined)
    ? await liveHostingNodes(auth, master.inboundIds, request) : new Map<number, number | null>();
  if (!hosts) throw Error('Current native inbound hosting could not be verified');
  // Native fan-out handles the live linked nodes. Legacy peer records without
  // a native node identity retain their explicitly provisioned mapping.
  const linked = new Set(hosts.values());
  return peers.filter(peer => {
    const nativeNode = peer.nativeNodeId ?? peer.nativeAliasNodeId;
    return nativeNode !== undefined
      ? !linked.has(nativeNode)
      : !peer.masterInboundIds.some(id => master.inboundIds.includes(id));
  });
}
function assertSame(a: RecordData, b: RecordData): void {
  if (!identity(a) || identity(a) !== identity(b)) throw new Error("شناسهٔ حساب روی نود متفاوت است؛ نیاز به بررسی مدیر دارد");
}
function nodePayload(current: RecordData, patch: RecordData): RecordData {
  // Use the NODE's complete record, not the master's per-inbound defaults.
  const payload = { ...current, ...patch, id: identity(current), uuid: identity(current) };
  for (const k of ["traffic", "inboundIds", "externalConfigIds", "externalLinks", "usedTraffic", "createdAt", "updatedAt"]) delete payload[k];
  // Native models serialize empty WireGuard fields as strings although the update
  // DTO expects arrays/numbers. Omit only empty values; retain meaningful values.
  for (const k of ["allowedIPs", "privateKey", "publicKey", "preSharedKey", "keepAlive", "forwardedPorts"]) if (!payload[k]) delete payload[k];
  return payload;
}

async function readUsage(request: NativeRequest, auth: PanelAuth, email: string, observed?: ClientDetail): Promise<number> {
  const current = observed ?? await detail(request, auth, email);
  if (typeof current?.usedTraffic === "number" && Number.isFinite(current.usedTraffic) && current.usedTraffic >= 0) return current.usedTraffic;
  const r = await request<{ clientStats?: { email: string; up: number; down: number }[] }[]>(auth, "/panel/api/inbounds/list");
  if (!r.ok || !Array.isArray(r.data)) throw new Error("Usage unavailable");
  const stats = r.data.flatMap(i => i.clientStats || []).filter(s => s.email === email);
  if (!stats.length) throw new Error("Usage missing");
  const values = stats.map(s => Number(s.up) + Number(s.down));
  if (values.some(v => !Number.isFinite(v) || v < 0)) throw new Error("Usage invalid");
  return Math.max(...values);
}

/** Membership-only revocation. Central/native records and traffic counters stay
 * intact even when no inbound remains. Every target/identity is saved before a
 * write; an uncertain detach is reconciled by readback, never by resetting data. */
export async function revokeClientMemberships(auth: PanelAuth, email: string, subId: string, removed: number[], request: NativeRequest,
  progress: { load(): Promise<MembershipRevokeProgress | undefined>; save(value: MembershipRevokeProgress): Promise<void> }, verifyOnly = false): Promise<PanelApiResult> {
  try {
    const endpoint = (target: PanelAuth) => createHash('sha256').update(JSON.stringify([target.baseUrl, target.tls || null, (target as NodePeer).nativeNodeId ?? null])).digest('hex');
    let state = await progress.load();
    if (verifyOnly && !state) throw Error('Read-only revocation proof missing');
    const master = await detail(request, auth, email);
    if (!subId || !master || master.client.subId !== subId) throw Error('Revocation master identity unavailable');
    const targets = new Map<string, { auth: PanelAuth; ids: number[] }>();targets.set('master', { auth, ids: removed });
    if (!state) {
      type Binding = { id: number; nodeId?: unknown; tag: string; port: number; protocol: string };
      let catalog = await request<Binding[]>(auth, '/panel/api/inbounds/options');
      if (!catalog.ok) catalog = await request<Binding[]>(auth, '/panel/api/inbounds/list');
      if (!catalog.ok || !Array.isArray(catalog.data)) throw Error('Revocation catalog unavailable');
      for (const id of removed) {
        const rows = catalog.data.filter(i => i.id === id);
        if (!rows.length && !master.inboundIds.includes(id)) continue;
        if (rows.length !== 1) throw Error('Revoked inbound identity unavailable');
        const row = rows[0], node = row.nodeId;
        if (node == null) continue;
        if (!Number.isSafeInteger(node) || (node as number) <= 0) throw Error('Invalid revoked node identity');
        const peers = (auth.nodePeers || []).filter(p => p.nativeNodeId === node || p.nativeNodeId === undefined && p.masterInboundIds.includes(id));
        if (!peers.some(p => p.nativeNodeId === node)) throw Error('Revoked native node is not provisioned');
        for (const peer of peers) {
          let native = await request<Binding[]>(peer, '/panel/api/inbounds/options');
          if (!native.ok) native = await request<Binding[]>(peer, '/panel/api/inbounds/list');
          if (!native.ok || !Array.isArray(native.data)) throw Error('Native revocation catalog unavailable');
          const tag = row.tag.replace(new RegExp(`^n${node}-`), '');
          const mapped = native.data.filter(i => i.tag === tag && i.port === row.port && i.protocol === row.protocol);
          if (mapped.length !== 1) throw Error('Ambiguous native inbound mapping');
          const target = targets.get(peer.key) || { auth: peer, ids: [] as number[] };target.ids.push(mapped[0].id);targets.set(peer.key, target);
        }
      }
      const steps: RevokeStep[] = [];
      for (const [key, target] of targets) {
        const current = key === 'master' ? master : await detail(request, target.auth, email);
        if (current && (identity(current.client) !== identity(master.client) || current.client.subId !== subId)) throw Error('Foreign native identity');
        steps.push({ key, ids: [...new Set(target.ids)], identity: identity(master.client), endpoint: endpoint(target.auth), before: current?.client, usageBefore: current ? await readUsage(request, target.auth, email, current) : undefined });
      }
      state = { version: 1, email, subId, removed: [...removed], steps };await progress.save(state);
    }
    if (state.version !== 1 || state.email !== email || state.subId !== subId || JSON.stringify(state.removed) !== JSON.stringify(removed) || state.steps.some(step => step.identity !== identity(master.client))
      || !state.steps.length || state.steps[0].key !== 'master' || new Set(state.steps.map(s => s.key)).size !== state.steps.length) throw Error('Revocation intent changed');
    // 3x-ui derives the record's effective flow from its remaining inbound
    // overrides on detach. We never send a flow/configuration change ourselves.
    const protectedProfile = (value: RecordData) => JSON.stringify(Object.entries(value).filter(([k]) => !['updatedAt', 'updated_at', 'createdAt', 'created_at', 'flow'].includes(k)).sort(([a], [b]) => a.localeCompare(b)));
    const masterBefore = state.steps[0].usageBefore ?? -1;
    let masterUsed = -1;
    const read = async (step: RevokeStep) => {
      const target = step.key === 'master' ? auth : auth.nodePeers?.find(p => p.key === step.key);
      if (!target) throw Error('Revocation target removed');
      if (step.endpoint !== endpoint(target)) throw Error('Revocation endpoint changed');
      const current = await detail(request, target, email);
      if (!current) { if (step.before || step.key === 'master') throw Error('Revocation erased a retained account');return { target, current }; }
      if (identity(current.client) !== step.identity || current.client.subId !== subId) throw Error('Revocation identity changed');
      let expected = step.before;
      if (expected && step.key !== 'master' && Number.isSafeInteger(master.client.expiryTime) && current.client.expiryTime === master.client.expiryTime) {
        // Native replication can bring an old peer expiry into line mid-retry.
        expected = { ...expected, expiryTime: master.client.expiryTime };
      }
      if (expected && protectedProfile(current.client) !== protectedProfile(expected)) throw Error('Revocation profile changed');
      const used = await readUsage(request, target, email, current);
      const usageBefore = step.usageBefore ?? 0;
      // The billing panel counts the maximum verified mirror for this account.
      // A peer regression can settle only if the master covered that recorded
      // usage before the detach and still covers it on the current readback.
      const coveredByMaster = step.key !== 'master' && masterBefore >= usageBefore && masterUsed >= usageBefore;
      if (used < usageBefore && !coveredByMaster) throw Error('Revocation lost traffic counters');
      if (step.key === 'master') masterUsed = used;
      if (!step.before) { step.before = current.client;step.usageBefore = used;await progress.save(state!); }
      return { target, current };
    };
    // Recheck every identity before the first write of this continuation.
    for (const step of state.steps) await read(step);
    for (let pass = 0; pass < 2; pass++) {
      for (const step of state.steps) {
        const { target, current } = await read(step);
        const ids = step.ids.filter(id => current?.inboundIds.includes(id));
        if (!ids.length) continue;
        if (verifyOnly) throw Error('Revoked membership still present');
        await request(target, `/panel/api/clients/${encodeURIComponent(email)}/detach`, { method: 'POST', json: { inboundIds: ids } });
        const after = await read(step);
        if (ids.some(id => after.current?.inboundIds.includes(id))) throw Error('Native detach not acknowledged');
        if (current!.inboundIds.some(id => !ids.includes(id) && !after.current?.inboundIds.includes(id))) throw Error('Unrelated membership was detached');
      }
      let complete = true;
      for (const step of state.steps) { const { current } = await read(step);if (step.ids.some(id => current?.inboundIds.includes(id))) complete = false; }
      if (complete) return { ok: true };
    }
    throw Error('Late native membership not settled');
  } catch { return failure('جداسازی لوکیشن‌های لغوشده هنوز تأیید نشده؛ مصرف و سهمیهٔ حساب محفوظ است'); }
}

export type UsageVerification = { resetState?: NodeMutationState; renewalSubId?: string };

function retainedCounter(state: NodeMutationState | undefined, email: string, key: string, current: ClientDetail): number | undefined {
  if (state?.version !== 1 || state.email !== email || state.op !== 'reset') return undefined;
  const retained = state.steps.find(step => step.key === key && step.identity === identity(current.client) && step.status === 'DONE')?.retainedDetachedUsage;
  return typeof retained === 'number' && Number.isSafeInteger(retained) && retained >= 0 ? retained : undefined;
}

export async function verifiedClientUsage(auth: PanelAuth, email: string, request: NativeRequest, expectedTotalBytes?: number, verification?: UsageVerification): Promise<PanelApiResult<number>> {
  const { resetState, renewalSubId } = verification ?? {};
  try {
    const master = await detail(request, auth, email);
    if (!master) return { ok: false, msg: "حساب مرجع برای تأیید مصرف در دسترس نیست" };
    if (expectedTotalBytes !== undefined && master.client.totalGB !== expectedTotalBytes) return { ok: false, msg: "سهمیهٔ نهایی حساب مرجع تأیید نشد" };
    let used = await readUsage(request, auth, email, master);
    let localCounter: Promise<number | null> | undefined;
    for (const peer of await peersFor(auth, master, request)) {
      const current = await detail(request, peer, email);
      if (!current) continue;
      assertSame(master.client, current.client);
      const bytes = await readUsage(request, peer, email, current);
      const retained = retainedCounter(resetState, email, peer.key, current);
      if (retained !== undefined && Number.isSafeInteger(bytes) && bytes <= retained &&
          (!resetState?.steps.some(step => step.key === "master") || resetState.steps.some(step => step.key === "master" && step.identity === identity(master.client) && step.status === "DONE")) &&
          !current.inboundIds.length && typeof master.client.subId === 'string' && master.client.subId && current.client.subId === master.client.subId &&
          (!renewalSubId || master.client.subId === renewalSubId)) {
        localCounter ??= localRenewalCounter(auth, email, master.client.subId, identity(master.client), request);
        if (await localCounter !== null && await hasNoLegacyMembership(peer, email, request)) continue;
      }
      if (expectedTotalBytes !== undefined && current.client.totalGB !== expectedTotalBytes) {
        // Only a proven detached copy may carry an older package. Its counter
        // must already be covered by the authoritative local period.
        if (!renewalSubId || master.client.subId !== renewalSubId || current.client.subId !== renewalSubId || current.inboundIds.length) {
          return { ok: false, msg: "سهمیهٔ نهایی نود تأیید نشد" };
        }
        localCounter ??= localRenewalCounter(auth, email, renewalSubId, identity(master.client), request);
        const authoritative = await localCounter;
        if (authoritative === null || !Number.isSafeInteger(bytes) || bytes > authoritative ||
            !await hasNoLegacyMembership(peer, email, request)) return { ok: false, msg: "سهمیهٔ نهایی نود تأیید نشد" };
        used = Math.max(used, authoritative);
        continue;
      }
      used = Math.max(used, bytes);
    }
    return { ok: true, data: used };
  } catch { return { ok: false, msg: "مصرف معتبر حساب قابل دریافت نیست" }; }
}

export async function updateMasterClient(auth: PanelAuth, email: string, patch: Partial<PanelClient>, request: NativeRequest): Promise<PanelApiResult> {
  try {
    const current = await detail(request, auth, email);
    if (!current || patch.id && patch.id !== identity(current.client)) return failure("هویت حساب برای ویرایش مطابقت ندارد");
    const supplied = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
    const r = await request(auth, `/panel/api/clients/update/${encodeURIComponent(email)}`, { method: "POST", json: nodePayload(current.client, supplied) });
    if (!r.ok) return r;
    const verified = await verifyMasterClientUpdate(auth, email, { ...patch, id: identity(current.client) }, request);
    if (!verified.ok) return verified;
    if ((r.data as { nodePending?: boolean } | undefined)?.nodePending) return { ok: false, pending: true, msg: "تغییر در مرجع تأیید شد؛ همگام‌سازی برخی لوکیشن‌ها هنوز کامل نشده است" };
    return verified;
  } catch { return failure("خواندن و ذخیرهٔ کامل مشخصات حساب ممکن نشد"); }
}

async function setEnabled(request: NativeRequest, target: PanelAuth, email: string, current: ClientDetail, enable: boolean): Promise<void> {
  const r = await request(target, `/panel/api/clients/update/${encodeURIComponent(email)}`, { method: "POST", json: nodePayload(current.client, { enable }) });
  if (!r.ok) throw new Error("Enable update failed");
  const after = await detail(request, target, email);
  if (!after || after.client.enable !== enable) throw new Error("Enable verification failed");
  assertSame(current.client, after.client);
}
export async function syncNodeClientUpdate(auth: PanelAuth, email: string, client: Partial<PanelClient>, request: NativeRequest): Promise<PanelApiResult> {
  try {
    const master = await detail(request, auth, email);
    if (!master) return failure("حساب مرجع در دسترس نیست");
    if (client.id && client.id !== identity(master.client)) return failure("تغییر شناسهٔ اتصال نیاز به بررسی مدیر دارد");
    const patch: RecordData = {};
    for (const k of ["totalGB", "expiryTime", "enable"] as const) if (client[k] !== undefined) patch[k] = client[k];
    // Propagate intentional settings/subscription changes, but preserve existing
    // node-specific settings when the master value has not actually changed.
    for (const k of ["subId", "password", "flow", "limitIp", "tgId", "reset"] as const) if (client[k] !== undefined && client[k] !== master.client[k]) patch[k] = client[k];
    const targets: { peer: NodePeer; current: ClientDetail; targetPatch: RecordData }[] = [];
    for (const peer of await peersFor(auth, master, request)) {
      const current = await detail(request, peer, email);
      if (!current) continue; // Never invent a location or import an old account.
      assertSame(master.client, current.client);
      let targetPatch = patch;
      if (patch.enable === true && !current.inboundIds.length) {
        if (current.client.subId !== master.client.subId && current.client.subId !== client.subId ||
            !await hasNoLegacyMembership(peer, email, request)) return failure("عضویت نسخهٔ جداشده روی نود تأیید نشد");
        // An unbound copy retains accounting data but has no service to activate.
        targetPatch = { ...patch, enable: false };
      }
      targets.push({ peer, current, targetPatch });
    }
    // All reads/identity checks precede the first write. Fix the stale local
    // quota before enabling the master, so the node quota job cannot undo it.
    for (const { peer, current, targetPatch } of targets) {
      if (Object.entries(targetPatch).every(([k, v]) => current.client[k] === v)) continue;
      const r = await request(peer, `/panel/api/clients/update/${encodeURIComponent(email)}`, { method: "POST", json: nodePayload(current.client, targetPatch) });
      if (!r.ok) return failure("ذخیرهٔ تغییرات روی نود موفق نبود");
      const after = await detail(request, peer, email);
      if (!after) return failure("تأیید تغییرات روی نود ممکن نشد");
      assertSame(current.client, after.client);
      if (!Object.entries(targetPatch).every(([k, v]) => after.client[k] === v)) return failure("نود تغییرات را تأیید نکرد");
    }
    return { ok: true };
  } catch { return failure("خواندن نود یا تطبیق هویت حساب موفق نبود"); }
}

export async function verifyMasterClientUpdate(auth: PanelAuth, email: string, client: Partial<PanelClient>, request: NativeRequest): Promise<PanelApiResult> {
  try {
    const after = await detail(request, auth, email);
    if (!after || client.id !== undefined && identity(after.client) !== client.id || !(["totalGB", "expiryTime", "enable", "subId", "limitIp", "flow", "password", "tgId", "reset"] as const).every(k => client[k] === undefined || after.client[k] === client[k])) return failure("ذخیرهٔ نهایی حساب مرجع تأیید نشد");
    return { ok: true };
  } catch { return failure("خواندن نتیجهٔ نهایی حساب مرجع موفق نبود"); }
}

type ResetInbound = { id: number; nodeId?: number | null; settings?: string | { clients?: unknown } };

async function localRenewalCounter(auth: PanelAuth, email: string, expectedSubId: string, expectedIdentity: string, request: NativeRequest) {
  const master = await detail(request, auth, email);
  if (!master?.inboundIds.length || master.client.subId !== expectedSubId || identity(master.client) !== expectedIdentity) return null;
  const hosts = await liveHostingNodes(auth, master.inboundIds, request);
  if (!hosts || [...hosts.values()].some(node => node !== null)) return null;
  const bytes = await readUsage(request, auth, email, master);
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
}

async function hasNoLegacyMembership(target: PanelAuth, email: string, request: NativeRequest): Promise<boolean> {
  const catalog = await request<ResetInbound[]>(target, '/panel/api/inbounds/list');
  return !!catalog.ok && Array.isArray(catalog.data) && catalog.data.every(inbound => {
    const settings = typeof inbound.settings === 'string' ? JSON.parse(inbound.settings) : inbound.settings;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return false;
    return settings.clients === undefined || Array.isArray(settings.clients) &&
      settings.clients.every(client => client && typeof client.email === 'string' && client.email !== email);
  });
}

/** Pin the old package and its hosting panels before the reset is sent. */
async function renewalResetScope(target: PanelAuth, current: ClientDetail, request: NativeRequest) {
  if (current.client.enable !== false || !current.inboundIds.length ||
      !Number.isSafeInteger(current.client.totalGB) || !Number.isSafeInteger(current.client.expiryTime)) return null;
  let catalog = await request<ResetInbound[]>(target, '/panel/api/inbounds/options');
  if (!catalog.ok || !Array.isArray(catalog.data)) catalog = await request<ResetInbound[]>(target, '/panel/api/inbounds/list');
  if (!catalog.ok || !Array.isArray(catalog.data)) return null;
  const inbounds = catalog.data;
  const peers = new Map<number, NodePeer>();
  const locations: [number, number | null][] = [];
  for (const id of [...new Set(current.inboundIds)].sort((a, b) => a - b)) {
    const matches = inbounds.filter(inbound => inbound.id === id);
    if (matches.length !== 1) return null;
    const nodeId = matches[0].nodeId ?? null;
    locations.push([id, nodeId]);
    if (nodeId === null) continue;
    if (!Number.isSafeInteger(nodeId) || nodeId <= 0) return null;
    const bound = (target.nodePeers || []).filter(peer => peer.nativeNodeId === nodeId);
    if (bound.length !== 1 || peers.has(nodeId) && peers.get(nodeId) !== bound[0]) return null;
    peers.set(nodeId, bound[0]);
  }
  const bindings = [...peers].map(([id, peer]) => [id, peer.baseUrl, peer.tls ?? null]);
  const key = createHash('sha256').update(JSON.stringify([
    target.baseUrl, target.tls ?? null, current.client.totalGB, current.client.expiryTime, locations, bindings,
  ])).digest('hex');
  return { key, peers: [...peers.values()] };
}

async function confirmPreviousRenewalReset(target: PanelAuth, email: string, current: ClientDetail, step: Step, request: NativeRequest) {
  if (!step.resetScope || !step.usageBytes || !Number.isSafeInteger(step.usageBytes) || step.usageBytes < 0 ||
      await readUsage(request, target, email, current) !== 0) return false;
  const scope = await renewalResetScope(target, current, request);
  if (!scope || scope.key !== step.resetScope) return false;
  for (const peer of scope.peers) {
    const child = await detail(request, peer, email);
    if (!child?.inboundIds.length || identity(child.client) !== step.identity || child.client.subId !== current.client.subId ||
        child.client.enable !== false || child.client.totalGB !== current.client.totalGB ||
        child.client.expiryTime !== current.client.expiryTime || await readUsage(request, peer, email, child) !== 0) return false;
  }
  return true;
}

/** Durable reset/delete progress. An uncertain reset may be confirmed by reads,
 * but the adapter never resends it after marking it STARTED. */
export async function mutateWithNodePeers(auth: PanelAuth, email: string, op: "delete" | "reset", request: NativeRequest, progress?: NodeMutationProgress, reconcilePass = 0): Promise<PanelApiResult> {
  try {
    if (op === "reset" && !progress) return failure("ریست روی نود به ژورنال ماندگار نیاز دارد");
    let state = await progress?.load();
    if (!state) {
      const master = await detail(request, auth, email);
      if (master && progress?.expectedSubId && master.client.subId !== progress.expectedSubId) return failure("هویت حساب مرجع با اشتراک ثبت‌شده مطابقت ندارد");
      if (!master && (op !== "delete" || !progress?.expectedSubId)) return failure("هویت حساب مرجع برای عملیات قابل تأیید نیست");
      const steps: Step[] = [];
      for (const peer of op === 'delete' ? auth.nodePeers || [] : master ? await peersFor(auth, master, request) : auth.nodePeers || []) {
        const current = await detail(request, peer, email);
        if (!current) continue;
        if (master) { assertSame(master.client, current.client);if ((op === 'delete' || progress?.expectedSubId) && current.client.subId !== master.client.subId) return failure('شناسهٔ اشتراک نود متفاوت است'); }
        else if (current.client.subId !== progress?.expectedSubId) return failure("هویت نسخهٔ باقی‌ماندهٔ حساب قابل تأیید نیست");
        steps.push({ key: peer.key, identity: identity(current.client), status: "PENDING" });
      }
      if (master) steps.push({ key: "master", identity: identity(master.client), status: "PENDING" });
      state = { version: 1, email, op, steps };
      await progress?.save(state);
    }
    if (state.version !== 1 || state.email !== email || state.op !== op) return failure("ژورنال نود با عملیات مطابقت ندارد");
    if (op === 'delete') {
      const targets = [{ key: 'master', auth }, ...(auth.nodePeers || []).map(peer => ({ key: peer.key, auth: peer }))];
      const keys = new Set(targets.map(t => t.key));
      if (state.deleteTargets?.some(key => !keys.has(key)) || state.steps.some(step => !keys.has(step.key))) return failure('یک هدف ثبت‌شدهٔ حذف از پیکربندی نودها حذف شده است');
      const copies = await Promise.all(targets.map(async target => ({ ...target, current: await detail(request, target.auth, email) })));
      const expected = state.steps.find(s => s.key === 'master')?.identity || state.steps[0]?.identity;
      if (state.steps.some(step => !expected || step.identity !== expected)) return failure('هویت‌های ثبت‌شدهٔ حذف با هم مطابقت ندارند');
      for (const copy of copies) if (copy.current && (!expected || identity(copy.current.client) !== expected || progress?.expectedSubId && copy.current.client.subId !== progress.expectedSubId)) return failure('هویت نسخهٔ نود با درخواست حذف مطابقت ندارد');
      const master = copies.find(c => c.key === 'master')?.current;
      if (master && auth.nodePeers?.some(p => p.nativeNodeId !== undefined)) {
        const hosts = await liveHostingNodes(auth, master.inboundIds, request);
        if (!hosts || [...hosts.values()].some(node => node !== null && !auth.nodePeers!.some(peer => peer.nativeNodeId === node))) {
          return failure('اتصال مستقیم همهٔ نودهای حساب برای تأیید حذف پیکربندی نشده است');
        }
      }
      // Extend only the same explicitly requested deletion after proving every
      // identity. A DONE copy may have been recreated by delayed native fan-out.
      for (const copy of copies) if (copy.current) {
        let step = state.steps.find(s => s.key === copy.key);
        if (!step) { step = { key: copy.key, identity: identity(copy.current.client), status: 'PENDING' };state.steps.splice(copy.key === 'master' ? state.steps.length : Math.max(0, state.steps.findIndex(s => s.key === 'master')), 0, step); }
        if (step.status === 'DONE') step.status = 'PENDING';
      }
      state.deleteTargets = targets.map(t => t.key);state.deleteVerified = false;await progress?.save(state);
      // Freeze the master before deleting peers. Freezing it later can fan an
      // update back out to a peer which was already removed.
      const masterStep = state.steps.find(s => s.key === 'master');
      if (master?.client.enable === true && masterStep && progress?.checkpointUsage) {
        masterStep.wasEnabled ??= true;await progress.save(state);
        await setEnabled(request, auth, email, master, false);
        masterStep.usageBytes = Math.max(masterStep.usageBytes || 0, await readUsage(request, auth, email));
        await progress.save(state);await progress.checkpointUsage(Math.max(...state.steps.map(s => s.usageBytes || 0)));
      }
    }
    const masterReset = state.steps.find(step => step.key === 'master');
    const mayRestoreEnabled = !progress?.keepDisabled && !progress?.preserveExplicitDisable;
    let localCounter: Promise<number | null> | undefined;
    for (const step of state.steps) {
      const target = step.key === "master" ? auth : auth.nodePeers?.find(p => p.key === step.key);
      if (!target) return failure("نود ثبت‌شده در ژورنال پیکربندی نشده است");
      if (step.status === "DONE") {
        if (op === "reset" && progress?.preserveExplicitDisable) {
          const done = await detail(request, target, email);
          if (!done || identity(done.client) !== step.identity || progress.expectedSubId && done.client.subId !== progress.expectedSubId) return failure("هویت حساب غیرفعال تأیید نشد");
          if (done.client.enable) await setEnabled(request, target, email, done, false);
        } else if (op === "reset" && mayRestoreEnabled && step.retainedDetachedUsage === undefined && (step.wasEnabled || step.reactivateExhausted)) {
          const done = await detail(request, target, email);
          if (!done || identity(done.client) !== step.identity || progress?.expectedSubId && done.client.subId !== progress.expectedSubId) return failure("تأیید بازگشت حساب پس از ریست ممکن نشد");
          if (!done.client.enable) await setEnabled(request, target, email, done, true);
        }
        continue;
      }
      const current = await detail(request, target, email);
      if (!current && op !== "delete") return failure("حساب نود هنگام ریست در دسترس نیست");
      if (current && (identity(current.client) !== step.identity || progress?.expectedSubId && current.client.subId !== progress.expectedSubId)) return failure("هویت حساب پس از ثبت عملیات عوض شده است");
      if (op === 'reset' && progress?.expectedSubId && progress.checkpointUsage && (progress.keepDisabled || progress.previousResetState) &&
          step.key !== 'master' && masterReset?.status === 'PENDING' && masterReset.identity === step.identity &&
          current && !current.inboundIds.length) {
        localCounter ??= localRenewalCounter(auth, email, progress.expectedSubId, step.identity, request);
        const authoritative = await localCounter;
        if (authoritative !== null && await hasNoLegacyMembership(target, email, request)) {
          const retained = await readUsage(request, target, email, current);
          const previouslySettled = retainedCounter(progress.previousResetState, email, step.key, current);
          const alreadyPaid = previouslySettled !== undefined && retained <= previouslySettled;
          if (!Number.isSafeInteger(retained) || retained < 0 || (!alreadyPaid && authoritative < retained) || authoritative < (step.usageBytes ?? 0)) {
            return failure('مصرف نسخهٔ جداشده در مصرف حساب مرجع تأیید نشد');
          }
          // The local master covers the counters of an unbound copy. Preserve the
          // old usage and finish the step without sending or replaying a reset there.
          if (current.client.enable === true) await setEnabled(request, target, email, current, false);
          await progress.checkpointUsage(authoritative);
          step.retainedDetachedUsage = retained;
          step.status = 'DONE';
          await progress.save(state);
          continue;
        }
      }
      if (step.status === "STARTED" && op === "reset") {
        if (!progress?.keepDisabled || !progress.expectedSubId || !current ||
            !await confirmPreviousRenewalReset(target, email, current, step, request)) {
          return failure("پاسخ ریست قبلی قطعی نیست؛ برای جلوگیری از صفر شدن دوبارهٔ مصرف، بررسی مدیر لازم است");
        }
        step.status = "DONE";
        await progress.save(state);
        continue;
      }
      if (current) {
        if (progress?.checkpointUsage) {
          // Persist the original enable state before freezing, so retries preserve it.
          step.wasEnabled ??= current.client.enable === true;
          await progress.save(state);
          if (current.client.enable) await setEnabled(request, target, email, current, false);
          try {
            const frozen = op === 'reset' && progress.keepDisabled && progress.expectedSubId
              ? await detail(request, target, email) : undefined;
            if (frozen && (identity(frozen.client) !== step.identity || frozen.client.subId !== progress.expectedSubId)) {
              throw new Error('Reset account changed after freeze');
            }
            const bytes = await readUsage(request, target, email, frozen ?? undefined);
            const prior = op === 'delete' && step.key !== 'master' && !current.inboundIds.length
              ? retainedCounter(progress.previousResetState, email, step.key, current) : undefined;
            let settled = false;
            if (prior !== undefined && Number.isSafeInteger(bytes) && bytes <= prior && progress.expectedSubId && masterReset?.identity === step.identity) {
              localCounter ??= localRenewalCounter(auth, email, progress.expectedSubId, step.identity, request);
              settled = await localCounter !== null && await hasNoLegacyMembership(target, email, request);
            }
            step.usageBytes = Math.max(step.usageBytes || 0, settled ? 0 : bytes);
            if (frozen && step.usageBytes > 0) step.resetScope = (await renewalResetScope(target, frozen, request))?.key;
            // Reset explicitly renews the usage allowance. An account stopped by
            // quota exhaustion can run again; an ordinary manual disable or an
            // expired account keeps its disabled state.
            const total = Number(current.client.totalGB), expiry = Number(current.client.expiryTime);
            step.reactivateExhausted ??= op === 'reset' && !step.wasEnabled && total > 0 && step.usageBytes >= total && (expiry <= 0 || expiry > Date.now());
            await progress.save(state);
            await progress.checkpointUsage(Math.max(...state.steps.map(s => s.usageBytes || 0)));
          } catch (e) {
            if (step.wasEnabled && !progress.preserveExplicitDisable) {
              const fresh = await detail(request, target, email);
              if (fresh && identity(fresh.client) === step.identity) await setEnabled(request, target, email, fresh, true);
            }
            throw e;
          }
        }
        step.status = "STARTED"; await progress?.save(state);
        const path = op === "delete" ? "del" : "resetTraffic";
        const r = await request(target, `/panel/api/clients/${path}/${encodeURIComponent(email)}`, { method: "POST" });
        if (!r.ok && (op !== 'delete' || await detail(request, target, email))) return failure("پاسخ عملیات نود قطعی نیست؛ بررسی و ادامه لازم است");
        if (op === "delete" && await detail(request, target, email)) return failure("حذف حساب روی نود تأیید نشد");
        if (op === 'reset' && (step.usageBytes || 0) > 0 && await readUsage(request, target, email) >= step.usageBytes!) return failure('صفرشدن مصرف روی نود تأیید نشد؛ درخواست مبهم دوباره اجرا نمی‌شود');
      }
      step.status = "DONE"; await progress?.save(state);
      if (op === "reset" && (progress?.preserveExplicitDisable || mayRestoreEnabled && (step.wasEnabled || step.reactivateExhausted))) {
        const after = await detail(request, target, email);
        if (!after || identity(after.client) !== step.identity || progress?.expectedSubId && after.client.subId !== progress.expectedSubId) return failure("تأیید حساب پس از ریست ممکن نشد");
        const enable = !progress?.preserveExplicitDisable;
        if (after.client.enable !== enable) await setEnabled(request, target, email, after, enable);
      }
    }
    if (op === 'delete') {
      const verified = await verifyClientDeletion(auth, email, request);
      if (!verified.ok) return progress && reconcilePass === 0 ? mutateWithNodePeers(auth, email, op, request, progress, 1) : verified;
      state.deleteVerified = true;await progress?.save(state);
    }
    return { ok: true };
  } catch { return failure("ارتباط یا ثبت پیشرفت عملیات نود موفق نبود"); }
}

/** No native writes. Used again at the accounting boundary after synchronization. */
export async function verifyClientDeletion(auth: PanelAuth, email: string, request: NativeRequest): Promise<PanelApiResult> {
  try { const copies = await Promise.all([auth, ...(auth.nodePeers || [])].map(target => detail(request, target, email)));return copies.every(c => c === null) ? { ok: true } : failure('نسخهٔ حساب هنوز روی یک نود وجود دارد'); }
  catch { return failure('نبودن نسخهٔ حساب روی همهٔ نودها تأیید نشد'); }
}
