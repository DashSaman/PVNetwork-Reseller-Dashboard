export type AvailabilityInbound = { id: number; enable?: boolean; nodeId?: number | null };
export type InboundRuntimeHealth = { observedAt: number; localRunning: boolean; controllerGuid?: string; nodes: unknown };
const MAX_HEARTBEAT_AGE_MS = 120000;

export type InboundAvailability = 'ready' | 'syncing' | 'unavailable';

/** Availability is a selection policy, never a filter on accounting snapshots.
 * A known synchronizing node still requires direct target verification before
 * it can accept a queued creation. Readiness remains strict. */
export function inboundRuntimeAvailability(inbound: AvailabilityInbound, health: InboundRuntimeHealth | undefined, now = Date.now()): InboundAvailability {
  if (inbound.enable !== true || !health || !Number.isFinite(health.observedAt) || now - health.observedAt > 10000 || health.observedAt - now > 30000) return "unavailable";
  if (inbound.nodeId === null) return health.localRunning === true ? "ready" : "unavailable";
  if (!Number.isSafeInteger(inbound.nodeId) || inbound.nodeId! <= 0 || !Array.isArray(health.nodes)) return "unavailable";
  // Direct native nodes can name this controller as their parent. Foreign child
  // IDs belong to another namespace and cannot override that direct node.
  const matches = health.nodes.filter(n => n && typeof n === 'object' && n.id === inbound.nodeId && n.transitive !== true &&
    (n.parentGuid == null || n.parentGuid === '' || typeof n.parentGuid === 'string' && n.parentGuid === health.controllerGuid));
  if (matches.length !== 1) return "unavailable";
  const node = matches[0];
  const heartbeat = typeof node.lastHeartbeat === 'number' ? node.lastHeartbeat : NaN;
  const stamp = heartbeat < 1e12 ? heartbeat * 1000 : heartbeat;
  if (node.enable !== true || node.status !== 'online' || node.xrayState !== 'running' ||
      !Number.isFinite(stamp) || stamp <= 0 || now - stamp > MAX_HEARTBEAT_AGE_MS || stamp - now > 30000) return 'unavailable';
  if (node.configDirty === false) return 'ready';
  if (node.configDirty === true) return 'syncing';
  return 'unavailable';
}

export function inboundAvailable(inbound: AvailabilityInbound, health: InboundRuntimeHealth | undefined, now = Date.now()): boolean {
  return inboundRuntimeAvailability(inbound, health, now) === 'ready';
}

type LocationSignature = AvailabilityInbound & { tag: string; port: number; protocol: string };

/** A controller's imported ID is distinct from the node-local ID. Require a
 * unique local enabled listener with the same tag, port and protocol. */
export function matchesLocalInbound(inbound: LocationSignature, direct: LocationSignature[]): boolean {
  const localTag = typeof inbound.nodeId === "number" ? inbound.tag.replace(new RegExp(`^n${inbound.nodeId}-`), "") : inbound.tag;
  const matches = direct.filter(i => i.tag === localTag && i.port === inbound.port && i.protocol === inbound.protocol);
  return matches.length === 1 && matches[0].enable === true && matches[0].nodeId === null;
}
