import type { OperationJournal, ResellerUser } from '@prisma/client';
import { isTrafficQuotaGB } from './traffic-quota';

export function updateMetadata(value: string | null): Record<string, unknown> {
  try { const parsed = JSON.parse(value || '{}'); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; } catch { return {}; }
}

/** A saved, fully funded edit is distinct from an incomplete native write. */
export function isSavedQueuedUpdate(user: Pick<ResellerUser, 'id' | 'email' | 'resellerId' | 'trafficGB'>, journal: Pick<OperationJournal, 'type' | 'status' | 'userId' | 'email' | 'resellerId' | 'reservedGB' | 'metadata'>): boolean {
  const meta = updateMetadata(journal.metadata);
  return journal.type === 'UPDATE' && journal.status === 'PARTIAL' && journal.userId === user.id && journal.email === user.email && journal.resellerId === user.resellerId && journal.reservedGB === 0 && !meta.kind && !meta.bulkJobId && meta.localCommitted === true && meta.nativePending === true && isTrafficQuotaGB(meta.newTrafficGB) && meta.newTrafficGB === user.trafficGB;
}

/** Unknown, disabled, dirty or unreachable nodes never prove propagation. */
export function nodesSynchronized(value: unknown): boolean {
  if (!Array.isArray(value) || !value.length) return false;
  return value.every(node => node && typeof node === 'object' && Number.isSafeInteger(node.id) && node.id > 0 && node.enable === true && node.status === 'online' && node.configDirty === false && (node.children === undefined || Array.isArray(node.children) && (!node.children.length || nodesSynchronized(node.children))));
}

// A pre-commit decrease cannot release allocation on a mere acknowledgement.
// Legacy journals written before the explicit marker are eligible only for
// the single, exact propagation error and a quota-only payload.
export const QUOTA_SYNC_WAIT = 'کاهش سهمیه تا پایان همگام\u200cسازی لوکیشن\u200cها ثبت نهایی نمی\u200cشود';
export function pendingReductionGB(
  user: Pick<ResellerUser, 'id' | 'email' | 'resellerId' | 'trafficGB' | 'subId' | 'inboundIds'>,
  journal: Pick<OperationJournal, 'type' | 'status' | 'userId' | 'email' | 'resellerId' | 'reservedGB' | 'metadata' | 'lastError' | 'accountingCommitted'>,
): number | undefined {
  const meta = updateMetadata(journal.metadata);
  const target = meta.newTrafficGB;
  if (journal.type !== 'UPDATE' || journal.status !== 'PARTIAL' || journal.userId !== user.id ||
      journal.resellerId !== user.resellerId || journal.email !== user.email || journal.reservedGB !== 0 ||
      journal.accountingCommitted || journal.lastError !== QUOTA_SYNC_WAIT || !user.subId ||
      !isTrafficQuotaGB(target) || target <= 0 || !isTrafficQuotaGB(user.trafficGB) || user.trafficGB <= target) return;
  if (meta.localCommitted === false && meta.nativePending === false &&
      Object.keys(meta).every(k => ['newTrafficGB', 'localCommitted', 'nativePending'].includes(k))) return target;
  if (meta.quotaOnly === true && meta.oldTrafficGB === user.trafficGB && meta.expectedSubId === user.subId &&
      meta.expectedRefs === user.inboundIds && Object.keys(meta).every(k =>
        ['newTrafficGB', 'oldTrafficGB', 'expectedSubId', 'expectedRefs', 'quotaOnly'].includes(k))) return target;
}
