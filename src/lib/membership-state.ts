import { db } from './db';

export type MembershipUser = { id: string; email: string; subId?: string | null; resellerId?: string };
export type MembershipState = {
  version: 1; userId: string; resellerId: string; email: string; subId: string;
  installation: string; panels: string[];
};
export const membershipStateKey = (id: string) => `customerMembershipState:${id}`;

/** An exact customer record retains accounting targets after its last location
 * is detached. The installation/subId are audit values: backups and legitimate
 * subscription rotations preserve this read-only target history. Every native
 * read still verifies the customer's CURRENT subscription; automatic mutations
 * additionally require their own current-installation journal. */
// A snapshot is valid only for the current locked page, never across requests.
export type MembershipPage = ReadonlyMap<string, {value: string} | null>;
export async function readMembershipPage(users: readonly MembershipUser[]): Promise<MembershipPage> {
  const page = new Map<string, {value: string} | null>();
  for (let start=0; start<users.length; start+=400) {
    const keys = users.slice(start,start+400).map(user => membershipStateKey(user.id));
    const rows = await db.setting.findMany({ where: { key: { in: keys } }, select: { key: true, value: true } });
    for (const key of keys) page.set(key,null);
    for (const row of rows) page.set(row.key,row);
  }
  return page;
}

export async function readMembershipState(user: MembershipUser, page?: MembershipPage): Promise<MembershipState | null> {
  const key = membershipStateKey(user.id);
  const row = page?.has(key) ? page.get(key) : await db.setting.findUnique({ where: { key } });
  if (!row) return null;
  const state = JSON.parse(row.value) as MembershipState;
  if (state.version !== 1 || state.userId !== user.id || state.email !== user.email || typeof state.subId !== 'string' || !state.subId
    || user.resellerId && state.resellerId !== user.resellerId || typeof state.installation !== 'string' || !state.installation
    || !Array.isArray(state.panels) || !state.panels.length || state.panels.some(p => typeof p !== 'string' || !p)
    || new Set(state.panels).size !== state.panels.length) throw Error('اطلاعات حسابداری لوکیشن‌های جداشده معتبر نیست؛ بررسی مدیر لازم است');
  return state;
}
