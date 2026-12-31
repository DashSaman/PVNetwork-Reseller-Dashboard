import type { Prisma } from '@prisma/client';
import { db } from './db';
import { connection, connectionKey, grantKey, type Connection, type Location } from './openvpn-client';
import { operationInstallation } from './operation-installation';

export type GrantEdit = { expected: Location[]; selected: Location[] };

export class GrantError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

function matches(a: Location, b: Location) {
  return a.id === b.id && a.name === b.name;
}

function valid(nodes: unknown): nodes is Location[] {
  return Array.isArray(nodes) && nodes.every(n => n && Number.isSafeInteger(n.id) && n.id > 0 &&
    typeof n.name === 'string' && n.name.length > 0) && new Set(nodes.map(n => n.id)).size === nodes.length;
}

export async function adminGrants() {
  const [config, rows] = await Promise.all([connection(),
    db.setting.findMany({ where: { key: { startsWith: grantKey('') } } })]);
  const nodes = config?.installation && config.installation === operationInstallation() ? config.nodes : [];
  const grants = new Map(rows.map(r => [r.key, JSON.parse(r.value) as Location[]]));
  return { nodes, grants };
}

// Recheck the catalogue and the previous grant inside the reseller transaction.
// Clients may retain/remove an unavailable node but cannot grant it to another seller.
export async function writeGrant(tx: Prisma.TransactionClient, owner: string, edit: GrantEdit) {
  if (!edit || !valid(edit.expected) || !valid(edit.selected)) {
    throw new GrantError('فهرست نودهای OpenVPN معتبر نیست.', 400);
  }
  const key = grantKey(owner);
  const saved = await tx.setting.findUnique({ where: { key } });
  const before: Location[] = JSON.parse(saved?.value ?? '[]');
  if (before.length !== edit.expected.length || before.some(n => !edit.expected.some(g => matches(g, n)))) {
    throw new GrantError('دسترسی OpenVPN تغییر کرده است. فهرست نماینده‌ها را دوباره باز کنید.');
  }
  const row = await tx.setting.findUnique({ where: { key: connectionKey } });
  const config: Connection | null = row && JSON.parse(row.value);
  const nodes = config?.installation && config.installation === operationInstallation() ? config.nodes : [];
  const resolved = edit.selected.map(g => {
    const node = nodes.find(n => matches(n, g)) ?? before.find(n => matches(n, g));
    if (!node) throw new GrantError('نود OpenVPN تغییر کرده یا در دسترس نیست. فهرست را به‌روز کنید.');
    return { id: node.id, name: node.name };
  });
  if (!resolved.length) {
    if (saved) await tx.setting.delete({ where: { key } });
    return;
  }
  const value = JSON.stringify(resolved);
  await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}
