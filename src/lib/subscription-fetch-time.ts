import { onlineTimestamp } from './customer-model';
import type { PanelInbound } from './panel';
import { subscriptionTimesWasm } from './subscription-times-wasm';

type Panel = { inbounds: PanelInbound[] };
type Account = { email: string; subId: string | null };
type Reducer = {
  memory: WebAssembly.Memory;
  BUFFER: WebAssembly.Global;
  collect: (n: number, split: number, end: number, count: number, now: number) => number;
};

// Cache code only. Every request has its own bounded memory and its own owner
// index. Customer names and subscription IDs never enter the Wasm module.
let compiled: WebAssembly.Module | undefined;
export function reduceFetchTimes(panels: Panel[], users: Account[]): Map<string, number> | null {
  const size = users.length;
  if (!size || size > 8192) return null;
  const ids = new Map<string, number>();
  const subscriptions = new Set<string>();
  for (const [i, user] of users.entries()) {
    if (!user.subId || ids.has(user.email) || subscriptions.has(user.subId)) return null;
    ids.set(user.email, i + 1);
    subscriptions.add(user.subId);
  }
  try {
    compiled ??= new WebAssembly.Module(Buffer.from(subscriptionTimesWasm, 'base64'));
    const wasm = new WebAssembly.Instance(compiled).exports as unknown as Reducer;
    const data = new Float64Array(wasm.memory.buffer, wasm.BUFFER.value, 65536);
    data.fill(-1, size, size * 2);
    const now = Date.now();
    let count = 0;
    for (const panel of panels) for (const inbound of panel.inbounds) {
      let offset = 3 * size;
      for (const client of inbound.clients) {
        const id = ids.get(client.email);
        if (!id) continue;
        if (offset >= data.length) return null;
        data[offset++] = users[id - 1].subId === client.subId ? id : -id;
      }
      const split = offset;
      for (const stat of inbound.clientStats) {
        const id = ids.get(stat.email);
        if (!id || typeof stat.lastSubFetch !== 'number') continue;
        if (stat.subId && users[id - 1].subId !== stat.subId) continue;
        if (offset + 2 > data.length) return null;
        data[offset++] = stat.subId ? -id : id;
        data[offset++] = stat.lastSubFetch;
      }
      count = wasm.collect(size, split, offset, count, now);
    }
    const result = new Map<string, number>();
    for (let i = 0; i < count; i++) {
      const row = data[2 * size + i];
      result.set(users[row].subId!, data[size + row]);
    }
    return result;
  } catch {
    // Includes runtimes that prohibit WASM code generation. Never return a
    // partial map or a made-up timestamp when the accelerator is unavailable.
    return null;
  }
}

export function subscriptionFetchTimes(panels: Panel[], users: Account[]) {
  if (users.length >= 512 && users.length <= 8192) {
    let count = 0;
    for (const panel of panels) for (const inbound of panel.inbounds) count += inbound.clientStats.length;
    if (count >= 4096) {
      const reduced = reduceFetchTimes(panels, users);
      if (reduced) return reduced;
    }
  }
  return subscriptionFetchTimesLocal(panels, users);
}

export function subscriptionFetchTimesLocal(panels: Panel[], users: Account[]) {
  const ownerBySubscription = new Map(users.flatMap(user => user.subId ? [[user.subId, user.email] as const] : []));
  const result = new Map<string, number>();
  if (!ownerBySubscription.size) return result;
  const trackedEmails = new Set(ownerBySubscription.values());
  for (const { inbounds } of panels) {
    for (const inbound of inbounds) {
      // Only a single unambiguous membership can supply an omitted stat.subId.
      // Keep ambiguous entries null even after additional duplicates.
      const subscriptions = new Map<string, string | undefined | null>();
      for (const client of inbound.clients) {
        if (!trackedEmails.has(client.email)) continue;
        if (!subscriptions.has(client.email)) subscriptions.set(client.email, client.subId);
        else if (subscriptions.get(client.email) !== client.subId) subscriptions.set(client.email, null);
      }
      for (const stat of inbound.clientStats) {
        const subId = stat.subId || subscriptions.get(stat.email);
        if (!subId || ownerBySubscription.get(subId) !== stat.email) continue;
        const stamp = onlineTimestamp(stat.lastSubFetch);
        if (stamp !== null) result.set(subId, Math.max(stamp, result.get(subId) ?? 0));
      }
    }
  }
  return result;
}
