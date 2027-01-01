import { USAGE_BLOCK, billingKey, parseMeter, meteredBalance } from './usage-billing';
import { db } from "@/lib/db";
import { withResellerLock, canonicalUserUsage, parseInboundRefs, validateInboundSelection, type ResellerWithInbounds, type InboundRef } from "./reseller-helpers";
import { readMembershipState, type MembershipPage } from './membership-state';
import { retainDetachedAccounting, verifiedCentralAccountingRow } from './retained-accounting';
import { scopeBridgeBundles } from './bridge-snapshot';
import { getAllPanelInboundsFresh, getPanelConnection, type PanelBundle } from "./panel-manager";
import { deleteClient, resetClientTraffic, getClientProfile, updateClient, getVerifiedClientUsage, arePanelNodesSynchronized, getPanelNodeSyncSnapshot, isQueuedClientSaved, readClientCreation, readClientDeletion, type PanelAuth, type PanelNodeSyncSnapshot } from "./panel";
import { isSavedQueuedCreation, creationMetadata } from './queued-create';
import { isSavedQueuedUpdate, updateMetadata, pendingReductionGB, QUOTA_SYNC_WAIT } from './queued-update';
import { logActivity } from "./logger";
import type { NodeMutationState, NodeMutationProgress } from "./node-client-sync";
import type { Prisma } from '@prisma/client';
import { operationInstallation } from './operation-installation';
import { canCancelUnstartedOperation, canFinalizeAcknowledgedDeletion, isCurrentDestructiveRequest, manualResetNeedsReview, wasCancelledBeforeExecution } from './pending-reset';
import { deletionRefundPolicy, deletionSettlement, readDeletionSettlement } from './deletion-refund';
import { completedAutoRenewals, isRenewalPaused, manualUserStatusKey, renewalStatusKey, saveManualUserStatus } from './renewal-status';
import { queueAccountingEvents } from './event-webhooks';
import { manualRenewalDraftKey, readManualRenewalDraft, renewalCap } from './renewal-plan';
import { getForfeitedGB } from './deletion-refund-ledger';
import { BYTES_PER_GIB, isTrafficQuotaGB } from './traffic-quota';
import { parseRenewalPlan, readAutoRenewal, readRenewalJournal, renewalSettingKey, type RenewalPlan } from './renewal-plan';

/**
 * سرویس متمرکز عملیات تخریبی/حسابداری (فاز ۱.۲) — داشبورد و پل ربات از همین‌جا عبور می‌کنند.
 *
 * تضمین‌ها:
 * - رزرو ماندگار سهمیه: reservedGB ژورنال فعال (PENDING/RUNNING/PARTIAL/NEEDS_REPAIR از نوع CREATE)
 *   در محاسبه باقیمانده لحاظ می‌شود (getActiveReservationsGB) — یتیم NEEDS_REPAIR سهمیه را نگه می‌دارد
 * - commit اتمیک: increment consumedGB + accountingCommitted=true در «یک» تراکنش — تکرار no-op
 * - شناسه عملیات tenant-safe: (resellerId, email, type) — دو نماینده با ایمیل یکسال هرگز عملیات هم را resume نمی‌کنند
 * - کلید چرخه‌ای reset/delete: هر عملیات جدید = شناسه یکتا؛ retry همان ژورنال را ادامه می‌دهد (نه بر اساس مقدار مصرف)
 * - targetPanels تغییرناپذیر: عملیات resume‌شده از journal.targetPanels استفاده می‌کند، نه refs فعلی
 * - reload داخل قفل: reseller و tracked داخل قفل دوباره خوانده می‌شوند (ورودی فقط resellerId/email)
 * - fail-closed refs: refs خالی/خراب که به هیچ پنلی اشاره نکنند ← رد با خطای تعمیر
 */

export type PanelOpResult = "SUCCESS" | "ALREADY_MISSING" | "FAILED" | "UNREACHABLE";

function classifyOpError(_msg: string | undefined): PanelOpResult {
  // Only the native adapter may prove absence by reading the client record.
  return "FAILED";
}

/**
 * اعتبارسنج مرجع سهمیهٔ کاربر — تنها نگهبان «کاربر نامحدود برای نمایندهٔ محدود ممنوع».
 * همهٔ مسیرهای ساخت/ویرایش (داشبورد، گروهی، پل) موظف‌اند قبل از هر اثر ماندگار این را صدا بزنند.
 */
export function validateRequestedUserQuota(
  quotaState: QuotaState,
  requestedTrafficGB: number
): { ok: true } | { ok: false; msg: string } {
  if (!isTrafficQuotaGB(requestedTrafficGB)) {
    return { ok: false, msg: "سهمیه باید معادل تعداد صحیح مگابایت باشد" };
  }
  if (quotaState.unlimited) return { ok: true }; // نمایندهٔ نامحدود: ۰ = نامحدود مجاز (رفتار قدیمی)
  if (!Number.isFinite(requestedTrafficGB) || requestedTrafficGB <= 0) {
    return { ok: false, msg: "پول ترافیک شما محدود است — سهمیهٔ کاربر باید عددی مثبت باشد (۰/نامحدود مجاز نیست)" };
  }
  return { ok: true };
}

export type QuotaState = {
  pool: number; allocated: number; consumed: number; reserved: number; forfeited: number;
  remaining: number; unlimited: boolean; usageBilling?: boolean; usageBlocked?: boolean; usagePending?: boolean;
};

/**
 * وضعیت سهمیهٔ نماینده — تابع مرجع و واحد؛ همهٔ مسیرهای create/bulk/PUT/پل باید از همین استفاده کنند.
 * remaining = pool − allocated − reserved − consumed − forfeited
 */
export async function getQuotaState(resellerId: string, reseller?: { trafficPoolGB: number }): Promise<QuotaState> {
  const row = reseller ?? (await db.reseller.findUnique({ where: { id: resellerId }, select: { trafficPoolGB: true } }));
  const pool = row?.trafficPoolGB ?? 0;
  const { getAllocatedGB, getConsumedGB } = await import("./reseller-helpers");
  const [allocated, consumed, reserved, forfeited, policy] = await Promise.all([
    getAllocatedGB(resellerId),
    getConsumedGB(resellerId),
    getActiveReservationsGB(resellerId),
    getForfeitedGB(resellerId),
    pool > 0 ? db.setting.findUnique({ where: { key: billingKey(resellerId) } }) : null,
  ]);
  const meter = parseMeter(policy?.value);
  if (meter) {
    const balance = meteredBalance(pool, consumed, meter);
    return { pool, allocated, consumed, reserved, forfeited, unlimited: false,
      remaining: balance.remaining, usageBilling: true, usageBlocked: balance.blocked, usagePending: !balance.known && !meter.stopped };
  }
  return {
    pool, allocated, consumed, reserved, forfeited,
    unlimited: pool <= 0,
    remaining: pool > 0 ? Math.max(0, pool - allocated - reserved - consumed - forfeited) : 0,
  };
}

/** رزروهای فعال سهمیه — باید در remaining لحاظ شوند (ضد بازیابی سهمیه از یتیم NEEDS_REPAIR) */
export async function getActiveReservationsGB(resellerId: string): Promise<number> {
  const rows = await db.operationJournal.findMany({
    where: {
      resellerId,
      type: { in: ["CREATE", "UPDATE", "RESET"] },
      status: { in: ["PENDING", "RUNNING", "PARTIAL", "NEEDS_REPAIR"] },
    },
    select: { reservedGB: true },
  });
  return rows.reduce((s, r) => s + (r.reservedGB || 0), 0);
}

type TrackedUser = { id: string; email: string; subId?: string | null; inboundIds: string; panelId: string; trafficGB: number };

/** پنل‌های مرتبط با کاربر — خالی/خراب = خطای تعمیر */
export async function getRequiredUserPanelIds(tracked: TrackedUser, membership?: MembershipPage): Promise<{ ok: true; panelIds: string[] } | { ok: false; msg: string }> {
  let refs: InboundRef[] = [];
  try {
    refs = parseInboundRefs(tracked.inboundIds, tracked.panelId);
  } catch {
    refs = [];
  }
  let retained: string[] = [];
  const primary = refs.some(r => !r.panelId) ? (await (await import("./panel-manager")).getPrimaryPanel())?.id || "" : "";
  try { retained = (await readMembershipState(tracked, membership))?.panels || []; }
  catch { return { ok: false, msg: 'اطلاعات حسابداری لوکیشن‌های جداشده نیاز به بررسی مدیر دارد' }; }
  const panelIds = [...new Set([...refs.map((r) => r.panelId || primary).filter(Boolean), ...retained])];
  if (panelIds.length === 0) {
    return { ok: false, msg: "ارجاع اینباندهای این کاربر خالی یا نامعتبر است — ابتدا باید توسط مدیر تعمیر شود" };
  }
  return { ok: true, panelIds };
}

function scopedAccountingPanels(panels: PanelBundle[], tracked: TrackedUser, required: string[]) {
  return scopeBridgeBundles(panels.filter(panel => required.includes(panel.panelId)),
    new Map([[tracked.email, { subId: tracked.subId || null, panelIds: new Set(required) }]]));
}

function countersConfirmed(panels: PanelBundle[], email: string, required: string[]) {
  return required.every(id => panels.some(panel => panel.panelId === id &&
    panel.inbounds.some(inbound => inbound.clientStats.some(stat => stat.email === email))));
}

/** Read missing counters only for centrally verified accounts with no membership.
 * Missing stats for a live inbound remain unresolved and cannot release quota. */
async function confirmAccountingCounters(panels: PanelBundle[], tracked: TrackedUser, required: string[]) {
  for (const id of required) {
    if (countersConfirmed(panels, tracked.email, [id])) continue;
    const bundle = panels.find(panel => panel.panelId === id);
    if (!bundle) return false;
    try {
      bundle.inbounds.push(await verifiedCentralAccountingRow(id, { email: tracked.email, subId: tracked.subId || '' }, true));
    } catch { return false; }
  }
  return countersConfirmed(panels, tracked.email, required);
}

function assertRequiredPanelsReadable(
  snapshot: { ok: boolean; msg?: string; panels: PanelBundle[] },
  requiredPanelIds: string[]
): { ok: true } | { ok: false; msg: string } {
  const readable = new Set(snapshot.panels.map((b) => b.panelId));
  const missing = requiredPanelIds.filter((id) => !readable.has(id));
  if (missing.length > 0) {
    return { ok: false, msg: `پنل(های) مرتبط با این کاربر در دسترس نیستند (${missing.length} از ${requiredPanelIds.length}) — برای جلوگیری از خطای حساب، عملیات انجام نشد` };
  }
  return { ok: true };
}

/** ژورنال قابل-ادامه — tenant-safe: scoped با resellerId+email+type */
function findResumableJournal(
  resellerId: string,
  email: string,
  type: "DELETE" | "RESET" | "UPDATE"
) {
  return db.operationJournal.findFirst({
    where: { resellerId, email, type, status: { in: ["PENDING", "RUNNING", "PARTIAL"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

export const INBOUND_REVOCATION_PENDING_MESSAGE = 'جداسازی لوکیشن‌های لغوشده در جریان است. مصرف و سهمیه محفوظ است. پس از تأیید جداسازی، دوباره تلاش کنید.';

/** آیا عملیات فعالی برای کاربر در جریان است؟ (مانع تداخل ویرایش/حذف/ریست هم‌زمان) */
export async function hasActiveOperation(
  resellerId: string,
  email: string,
  types: ("DELETE" | "RESET" | "UPDATE" | "CREATE" | "REVOKE")[] = ["DELETE", "RESET", "UPDATE", "CREATE", "REVOKE"]
): Promise<boolean> {
  const n = await db.operationJournal.count({
    where: { resellerId, email, type: { in: types }, status: { in: ["PENDING", "RUNNING", "PARTIAL", "NEEDS_REPAIR"] } },
  });
  return n > 0;
}

// Run before waiting on a reseller lock. A bulk child can complete while the
// request waits, making an older form appear to be a fresh edit.
export async function pendingEditKind(resellerId: string, email: string) {
  const updates = await db.operationJournal.findMany({
    where: { resellerId, email, type: 'UPDATE', status: { in: ['PENDING', 'RUNNING', 'PARTIAL', 'NEEDS_REPAIR'] } },
    select: { metadata: true, status: true, reservedGB: true },
  });
  if (updates.some(row => updateMetadata(row.metadata).bulkJobId)) return 'bulk';
  return updates.some(row => row.status === 'PARTIAL' && row.reservedGB === 0) ? 'verify' : 'none';
}

function parseArr(v: string): string[] {
  try { const a = JSON.parse(v || "[]"); return Array.isArray(a) ? a.map(String) : []; } catch { return []; }
}

function opKey(prefix: string, userId: string): string {
  return `${prefix}:${userId}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 10)}`;
}

/** commit اتمیک بدهکاری — تراکنش واحد: یا هر دو، یا هیچ */
async function commitJournalAccounting(journalId: string, resellerId: string, usageGB: number): Promise<void> {
  await db.$transaction(async (tx) => {
    const j = await tx.operationJournal.findUnique({ where: { id: journalId } });
    if (!j || j.resellerId !== resellerId) throw new Error('Accounting operation owner mismatch');
    if (j.accountingCommitted) return;
    const claimed = await tx.operationJournal.updateMany({
      where: { id: journalId, resellerId, accountingCommitted: false },
      data: { accountingCommitted: true, reservedGB: 0 },
    });
    if (claimed.count !== 1) return;
    await tx.reseller.update({ where: { id: resellerId }, data: { consumedGB: { increment: usageGB } } });
  });
}

/** The most recent completed accounting cycle is the only source of evidence
 * that a detached copy's historical counter has already been paid. Live native
 * identity, membership and counter checks still happen at every use. */
async function settledResetStates(resellerId: string, tracked: TrackedUser): Promise<Record<string, NodeMutationState>> {
  const installation = operationInstallation();
  if (!installation || !tracked.subId) return {};
  const row = await db.operationJournal.findFirst({
    where: { resellerId, userId: tracked.id, email: tracked.email, type: 'RESET', status: 'SUCCESS' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  if (!row?.accountingCommitted || row.reservedGB !== 0 || !Number.isFinite(row.usageSnapshotGB) || row.usageSnapshotGB! < 0) return {};
  const metadata = updateMetadata(row.metadata);
  const targets = parseArr(row.targetPanels), completed = parseArr(row.completedPanels);
  if (metadata.operationInstallation !== installation || !targets.length || !targets.every(id => completed.includes(id)) || parseArr(row.failedPanels).length) return {};
  const states = metadata.nodeSync as Record<string, NodeMutationState> | undefined;
  const usage = metadata.usageByPanel as Record<string, number> | undefined;
  if (!states || !usage || !targets.every(id => Number.isFinite(usage[id]) && usage[id] >= 0) ||
      Math.abs(targets.reduce((sum, id) => sum + usage[id], 0) - row.usageSnapshotGB!) > 1e-8) return {};
  const result: Record<string, NodeMutationState> = {};
  for (const id of targets) {
    const state = states[id];
    if (state?.version !== 1 || state.email !== tracked.email || state.op !== 'reset' || !Array.isArray(state.steps)) continue;
    const master = state.steps.find(step => step.key === 'master');
    if (!master?.identity || state.steps.some(step => step.status !== 'DONE' || step.identity !== master.identity) ||
        new Set(state.steps.map(step => step.key)).size !== state.steps.length ||
        !state.steps.some(step => Number.isSafeInteger(step.retainedDetachedUsage) && step.retainedDetachedUsage! >= 0)) continue;
    result[id] = state;
  }
  return result;
}

function nodeProgress(journalId: string, panelId: string): NodeMutationProgress {
  async function metadata(): Promise<Record<string, unknown>> {
    const row = await db.operationJournal.findUnique({ where: { id: journalId }, select: { metadata: true } });
    if (!row) throw new Error("Operation journal missing");
    return row.metadata ? JSON.parse(row.metadata) : {};
  }
  return {
    async checkpointUsage(bytes) {
      const row = await db.operationJournal.findUniqueOrThrow({ where: { id: journalId } });
      const m = JSON.parse(row.metadata || "{}");
      const byPanel = m.usageByPanel as Record<string, number> | undefined;
      if (!byPanel) throw new Error("Legacy operation needs accounting review");
      byPanel[panelId] = Math.max(byPanel[panelId] || 0, bytes / 1073741824);
      const usage = Object.values(byPanel).reduce((a, b) => a + b, 0);
      const renewal = readRenewalJournal(m.renewal);
      const additional = usage + (renewal ? renewal.trafficGB - renewal.previousGB : 0);
      if (row.type === "RESET" && !row.accountingCommitted) {
        const q = await getQuotaState(row.resellerId);
        if (q.usageBlocked) throw new Error("Usage balance unavailable or exhausted");
        if (!q.unlimited && !q.usageBilling && additional > q.pool - q.allocated - q.consumed - q.forfeited - Math.max(0, q.reserved - row.reservedGB)) throw new Error("Insufficient pool for reset");
      }
      await db.operationJournal.update({ where: { id: journalId }, data: { metadata: JSON.stringify({ ...m, usageByPanel: byPanel }), usageSnapshotGB: usage, ...(row.type === "RESET" && !row.accountingCommitted ? { reservedGB: Math.max(0, additional) } : {}) } });
    },
    async load() {
      const m = await metadata();
      return (m.nodeSync as Record<string, NodeMutationState> | undefined)?.[panelId];
    },
    async save(state) {
      const m = await metadata();
      const states = (m.nodeSync || {}) as Record<string, NodeMutationState>;
      states[panelId] = state;
      await db.operationJournal.update({ where: { id: journalId }, data: { metadata: JSON.stringify({ ...m, nodeSync: states }) } });
    },
  };
}

async function runPanelOp(journalId: string, panelId: string, op: "delete" | "reset", email: string): Promise<{ panelId: string; result: PanelOpResult }> {
  const conn = await getPanelConnection(panelId);
  if (!conn.ok) return { panelId, result: "UNREACHABLE" };
  const progress = nodeProgress(journalId, panelId);
  const journal = await db.operationJournal.findUniqueOrThrow({ where: { id: journalId } });
  const tracked = await db.resellerUser.findUnique({ where: { resellerId_email: { resellerId: journal.resellerId, email } } });
  progress.expectedSubId = tracked?.subId || undefined;
  if (tracked) progress.previousResetState = (await settledResetStates(journal.resellerId, tracked))[panelId];
  progress.keepDisabled = op === 'reset' && !!readRenewalJournal(updateMetadata(journal.metadata).renewal);
  if (op === 'reset' && !progress.keepDisabled && tracked) {
    progress.preserveExplicitDisable = await isRenewalPaused(tracked);
  }
  const r = op === "delete"
    ? await deleteClient(conn.conn as PanelAuth, email, progress)
    : await resetClientTraffic(conn.conn as PanelAuth, email, progress);
  if (r.ok) return { panelId, result: "SUCCESS" };
  return { panelId, result: classifyOpError(r.msg) };
}

/** اجرای عملیات روی پنل‌های هدف + ثبت per-panel در ژورنال */
async function executeAcrossPanels(
  journalId: string,
  targetPanels: string[],
  alreadyCompleted: string[],
  op: "delete" | "reset",
  email: string,
  completionOnly = false
): Promise<{ failed: { panelId: string; result: PanelOpResult }[]; completed: string[] }> {
  const completed = new Set(alreadyCompleted);
  const failed: { panelId: string; result: PanelOpResult }[] = [];
  for (const panelId of targetPanels) {
    if (completed.has(panelId) && (op !== 'delete' || completionOnly)) continue;
    const r = await runPanelOp(journalId, panelId, op, email);
    if (r.result === "SUCCESS" || r.result === "ALREADY_MISSING") {
      completed.add(panelId);
      await db.operationJournal.update({ where: { id: journalId }, data: { completedPanels: JSON.stringify([...completed]) } });
    }
    else failed.push(r);
  }
  if (failed.length > 0) {
    await db.operationJournal.update({
      where: { id: journalId },
      data: {
        status: "PARTIAL",
        completedPanels: JSON.stringify([...completed]),
        failedPanels: JSON.stringify(failed.map((f) => `${f.panelId}:${f.result}`)),
        lastError: failed.map((f) => `${f.panelId}=${f.result}`).join(", "),
      },
    });
  } else if (targetPanels.every(panelId => completed.has(panelId))) {
    // A previous attempt may have failed before these targets later acknowledged
    // the same operation. Do not let that stale failure block read-only final
    // accounting while the native synchronization marker briefly settles.
    await db.operationJournal.update({ where: { id: journalId }, data: { failedPanels: "[]", lastError: null } });
  }
  return { failed, completed: [...completed] };
}

type OpFailure = { ok: false; status: number; msg: string; partial?: boolean };
export type OpResult = { ok: true; debitedGB: number; refundedGB?: number; forfeitedGB?: number; pending?: boolean; message?: string } | OpFailure;

function refundPolicyForPanels(panels: PanelBundle[], panelIds: string[], tracked: TrackedUser, at: number) {
  return deletionRefundPolicy(panelIds.flatMap(id => {
    const clients = panels.find(p => p.panelId === id)?.inbounds.flatMap(i => i.clients).filter(c => c.email === tracked.email && c.subId === tracked.subId) || [];
    return clients.length ? clients.map(c => typeof c.expiryTime === 'number' ? c.expiryTime : null) : [null];
  }), at);
}

async function prepareUsageLedger(journalId: string, panels: PanelBundle[], email: string): Promise<void> {
  const row = await db.operationJournal.findUniqueOrThrow({ where: { id: journalId } });
  const m = JSON.parse(row.metadata || "{}");
  if (m.usageByPanel) return;
  const targets = parseArr(row.targetPanels), completed = parseArr(row.completedPanels);
  // Old multi-panel partial journals cannot safely reconstruct a deleted counter.
  const destructiveProgress = Object.values(m.nodeSync || {}).some(s => (s as NodeMutationState).steps.some(step => step.status !== "PENDING"));
  if (targets.length > 1 && (completed.length || destructiveProgress)) throw new Error("Legacy partial operation needs accounting review");
  const usageByPanel = Object.fromEntries(targets.map(id => [id, canonicalUserUsage(panels.filter(p => p.panelId === id), email).usedBytes / 1073741824]));
  if (targets.length === 1) usageByPanel[targets[0]] = Math.max(usageByPanel[targets[0]], row.usageSnapshotGB || 0);
  await db.operationJournal.update({ where: { id: journalId }, data: { metadata: JSON.stringify({ ...m, usageByPanel }) } });
}

/** بارگذاری داخل قفل: reseller و tracked تازه */
async function loadWithinLock(resellerId: string, email: string): Promise<{ reseller: ResellerWithInbounds; tracked: TrackedUser } | { err: OpFailure }> {
  const reseller = await db.reseller.findUnique({ where: { id: resellerId }, include: { inbounds: true } });
  if (!reseller || !reseller.active) return { err: { ok: false, status: 403, msg: "حساب شما فعال نیست" } };
  const tracked = await db.resellerUser.findUnique({ where: { resellerId_email: { resellerId, email } } });
  if (!tracked) return { err: { ok: false, status: 404, msg: "کاربر پیدا نشد" } };
  return { reseller: reseller as ResellerWithInbounds, tracked };
}

/** مانع تداخل: عملیات تخریبی/ویرایش هم‌زمان روی یک کاربر مجاز نیست */
async function assertNoConflictingOperation(resellerId: string, email: string, self: "DELETE" | "RESET" | "UPDATE", superseded: string[] = []): Promise<OpFailure | null> {
  const rows = await db.operationJournal.findMany({
    where: { resellerId, email, status: { in: ["PENDING", "RUNNING", "PARTIAL", "NEEDS_REPAIR"] } },
  });
  const conflict = rows.find(r => (r.type !== self || r.status === 'NEEDS_REPAIR') && !superseded.includes(r.id));
  if (conflict) {
    if (conflict.status === 'NEEDS_REPAIR') return { ok: false, status: 409, msg: 'نتیجهٔ عملیات قبلی نیازمند بررسی مدیر است؛ رزرو و مصرف محفوظ است.' };
    if (conflict.type === 'REVOKE') return { ok: false, status: 409, msg: INBOUND_REVOCATION_PENDING_MESSAGE };
    if (['DELETE', 'RESET'].includes(conflict.type)) {
      const name = conflict.type === 'DELETE' ? 'حذف' : 'ریست';
      return { ok: false, status: 409, msg: canCancelUnstartedOperation(conflict, operationInstallation())
        ? `درخواست ${name} هنوز اجرا نشده است؛ برای تمدید، «لغو درخواست و ویرایش» را در ردیف همین کاربر بزنید. مصرف و سهمیه حفظ می‌شوند.`
        : `${name} این حساب شروع شده یا نتیجهٔ آن نامشخص است؛ ابتدا همان درخواست باید تکمیل شود. مصرف و سهمیه محفوظ است.` };
    }
    return { ok: false, status: 409, msg: conflict.type === 'CREATE' ? 'ساخت حساب ثبت شده؛ تا تأیید همگام‌سازی لوکیشن‌ها، تغییر یا آزادسازی سهمیه مجاز نیست' : `عملیات ${conflict.type === "UPDATE" ? "ویرایش" : "تخریبی"} دیگری برای این کاربر در جریان است — ابتدا آن را تمام کنید` };
  }
  return null;
}

/** A paid, fully saved CREATE/UPDATE can be superseded by the owner's explicit
 * delete/reset. Uncertain writes, reservations, identity changes and bulk jobs
 * remain blocked. No quota is released by superseding a journal. */
async function verifiedSavedPredecessors(resellerId: string, tracked: TrackedUser) {
  const rows = await db.operationJournal.findMany({ where: { resellerId, email: tracked.email, type: { in: ['CREATE', 'UPDATE'] }, status: { in: ['PENDING', 'RUNNING', 'PARTIAL', 'NEEDS_REPAIR'] } } });
  const result: typeof rows = [];
  const refs = parseInboundRefs(tracked.inboundIds, tracked.panelId);
  for (const row of rows) {
    const user = { ...tracked, subId: tracked.subId || null, resellerId };
    if (row.type === 'CREATE' ? !isSavedQueuedCreation(user, row) : !isSavedQueuedUpdate(user, row)) continue;
    let verified = refs.length > 0;
    for (const id of new Set(refs.map(r => r.panelId))) {
      const connection = await getPanelConnection(id), ids = refs.filter(r => r.panelId === id).map(r => r.inboundId);
      if (!connection.ok || !await isQueuedClientSaved(connection.conn, tracked.email, tracked.trafficGB * 1073741824, tracked.subId || '', ids)) { verified = false;break; }
      const meta = row.type === 'CREATE' ? creationMetadata(row.metadata) : null;
      if (meta && !(await readClientCreation(connection.conn, ids, { id: meta.uuid, email: tracked.email, subId: meta.subId, totalGB: meta.trafficGB * 1073741824 })).ok) { verified = false;break; }
    }
    if (verified) result.push(row);
  }
  return result;
}

async function supersedeSavedPredecessors(tx: Prisma.TransactionClient, predecessors: Awaited<ReturnType<typeof verifiedSavedPredecessors>>, nextId: string) {
  for (const old of predecessors) {
    const changed = await tx.operationJournal.updateMany({ where: { id: old.id, status: old.status, updatedAt: old.updatedAt, metadata: old.metadata, reservedGB: 0 }, data: { status: 'SUCCESS', lastError: 'عملیات ذخیره‌شده با درخواست جدید مالک جایگزین شد', metadata: JSON.stringify({ ...updateMetadata(old.metadata), supersededBy: nextId, supersededWhilePending: true }) } });
    if (changed.count !== 1) throw new Error('Predecessor changed during operation');
  }
}

async function requiredTargetsReady(tracked: TrackedUser): Promise<boolean> {
  const refs = parseInboundRefs(tracked.inboundIds, tracked.panelId);
  if (!refs.length) return !!await readMembershipState(tracked);
  for (const id of new Set(refs.map(r => r.panelId))) {
    const connection = await getPanelConnection(id);
    if (!connection.ok || !await arePanelNodesSynchronized(connection.conn, true, refs.filter(r => r.panelId === id).map(r => r.inboundId))) return false;
  }
  return true;
}

/** A short native config push must not strand an explicit operation until the next
 * observer tick. Read-triggered completion still performs one read only. */
async function destructiveTargetsReady(tracked: TrackedUser, completionOnly: boolean): Promise<boolean> {
  const deadline = Date.now() + (completionOnly ? 0 : 8000);
  do {
    if (await requiredTargetsReady(tracked)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise(resolve => setTimeout(resolve, 500));
  } while (Date.now() < deadline);
  return false;
}

const waitingForTargets = (): OpResult => ({ ok: true, pending: true, debitedGB: 0, refundedGB: 0, message: 'درخواست ثبت شد؛ یک لوکیشن مرتبط پاسخ نمی‌دهد. بعد از تأیید همهٔ لوکیشن‌ها تکمیل می‌شود؛ تا آن زمان سهمیه محفوظ است.' });

/** Fast confirmation on normal metadata reads, without dispatching native work. */
export async function confirmAcknowledgedDeletions(resellerId: string, budgetMs = 4000): Promise<void> {
  const rows = await db.operationJournal.findMany({ where: { resellerId, type: 'DELETE', status: { in: ['RUNNING', 'PARTIAL'] } }, orderBy: { updatedAt: 'asc' }, take: 100 });
  const deadline = Date.now() + budgetMs;
  for (const row of rows) {
    if (Date.now() > deadline) break;
    if (canFinalizeAcknowledgedDeletion(row, operationInstallation())) await deleteUserByJournal(resellerId, row.email, row.id, true);
  }
}

/** A synchronous bot must not mistake a briefly dirty, already-deleted native
 * customer for a failed deletion. Only finish this exact acknowledged request. */
export async function confirmAcknowledgedDeletion(resellerId: string, userId: string, email: string): Promise<boolean> {
  const row = await db.operationJournal.findFirst({ where: { resellerId, userId, email, type: 'DELETE', status: { in: ['RUNNING', 'PARTIAL', 'SUCCESS'] } }, orderBy: { createdAt: 'desc' } });
  const complete = (value: typeof row, missing: boolean) => !!value && value.status === 'SUCCESS' && value.accountingCommitted && value.resellerId === resellerId && value.userId === userId && value.email === email && missing
    && canFinalizeAcknowledgedDeletion({ ...value, status: 'RUNNING' }, operationInstallation());
  if (!row) return false;
  // A metadata poll may have completed this same request after the pending
  // response was produced. Recognize it without acting on a replacement user.
  if (row.status === 'SUCCESS') return complete(row, !await db.resellerUser.findUnique({ where: { id: userId } }));
  if (!canFinalizeAcknowledgedDeletion(row, operationInstallation())) return false;
  const deadline = Date.now() + 6000;
  do {
    const result = await deleteUserByJournal(resellerId, email, row.id, true);
    const [current, customer] = await Promise.all([db.operationJournal.findUnique({ where: { id: row.id } }), db.resellerUser.findUnique({ where: { id: userId } })]);
    if (complete(current, !customer)) return true;
    if (!result.ok || !current || !canFinalizeAcknowledgedDeletion(current, operationInstallation()) || Date.now() >= deadline) return false;
    await new Promise(resolve => setTimeout(resolve, 500));
  } while (Date.now() < deadline);
  return false;
}

/** Only explicitly requested new operations are eligible. Durable node steps
 * prevent replaying a reset whose response was lost. Old repair journals are
 * never enrolled in automatic recovery. Called by the existing observation job. */
export async function continuePendingDestructiveOperations(resellerId: string): Promise<void> {
  const rows = await db.operationJournal.findMany({ where: { resellerId, type: { in: ['DELETE', 'RESET'] }, status: { in: ['RUNNING', 'PARTIAL'] } }, orderBy: { updatedAt: 'asc' }, take: 100 });
  const deadline = Date.now() + 5000;
  for (const row of rows) {
    if (Date.now() > deadline) break;
    const metadata = updateMetadata(row.metadata);
    if (metadata.explicitDestructive !== true || manualResetNeedsReview(row, !!(metadata.renewal && readRenewalJournal(metadata.renewal)))) continue;
    const installation = operationInstallation();
    if (!installation || metadata.operationInstallation !== installation) continue;
    if (row.type === 'DELETE') await deleteUserByJournal(resellerId, row.email, row.id);
    else await resetUserByJournal(resellerId, row.email, row.id);
  }
}

async function continuedDestructiveMetadata(journalId: string): Promise<string | null> {
  const row = await db.operationJournal.findUniqueOrThrow({ where: { id: journalId } });
  const metadata = updateMetadata(row.metadata);
  return metadata.explicitDestructive === true
    ? JSON.stringify({ ...metadata, operationInstallation: operationInstallation(true) })
    : row.metadata;
}

/** حذف کاربر — مسیر مشترک داشبورد و پل */
async function recordedDeletionAccountingPanels(resellerId: string, tracked: TrackedUser, journalId?: string): Promise<Set<string>> {
  const result = new Set<string>();
  if (!journalId) return result;
  const row = await db.operationJournal.findUnique({ where: { id: journalId } });
  if (!row || row.resellerId !== resellerId || row.userId !== tracked.id || row.email !== tracked.email || row.type !== 'DELETE' || !isCurrentDestructiveRequest(row, operationInstallation())) return result;
  const meta = updateMetadata(row.metadata), ledger = meta.usageByPanel as Record<string, number> | undefined, targets = parseArr(row.targetPanels);
  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger) || !targets.length || new Set(targets).size !== targets.length || Object.keys(ledger).length !== targets.length
    || targets.some(id => !Object.hasOwn(ledger, id) || typeof ledger[id] !== 'number' || !Number.isFinite(ledger[id]) || ledger[id] < 0)
    || row.usageSnapshotGB === null || !Number.isFinite(row.usageSnapshotGB) || Math.abs(targets.reduce((sum, id) => sum + ledger[id], 0) - row.usageSnapshotGB) > 1e-9) return result;
  // The ledger precedes every native delete. A crash may lose DONE and even
  // deleteVerified after the record vanished. Do not require the deleted record
  // to reconstruct already-durable spending. This is NOT absence/completion
  // proof: executeAcrossPanels and the final full-native read still reconcile
  // every exact target/identity and prove absence before any refund or debit.
  return new Set(targets);
}

export async function deleteUserByJournal(resellerId: string, email: string, expectedJournalId?: string, completionOnly = false): Promise<OpResult> {
  return withResellerLock(resellerId, async () => {
    const loaded = await loadWithinLock(resellerId, email);
    if ("err" in loaded) return loaded.err;
    const { reseller, tracked } = loaded;

    if (expectedJournalId && !await currentContinuation(resellerId, expectedJournalId, tracked, 'DELETE')) return { ok: true, debitedGB: 0 };
    if (completionOnly) {
      const current = expectedJournalId ? await db.operationJournal.findUnique({ where: { id: expectedJournalId } }) : null;
      if (!current || !canFinalizeAcknowledgedDeletion(current, operationInstallation())) return { ok: true, debitedGB: 0 };
    }

    const predecessors = await verifiedSavedPredecessors(resellerId, tracked);
    const conflict = await assertNoConflictingOperation(resellerId, email, "DELETE", predecessors.map(j => j.id));
    if (conflict) return conflict;

    const req = await getRequiredUserPanelIds(tracked);
    if (!req.ok) return { ok: false, status: 409, msg: req.msg };

    let journal = await findResumableJournal(resellerId, email, "DELETE");
    if (expectedJournalId && journal?.id !== expectedJournalId) return { ok: true, debitedGB: 0 };
    const snapshot = await getAllPanelInboundsFresh();
    snapshot.panels = scopedAccountingPanels(await retainDetachedAccounting(snapshot.panels, tracked,
      await recordedDeletionAccountingPanels(resellerId, tracked, journal?.id)), tracked, req.panelIds);
    const readable = assertRequiredPanelsReadable(snapshot, req.panelIds);
    if (!readable.ok) return { ok: false, status: 502, msg: `حذف انجام نشد: ${readable.msg}` };

    let usageGB = journal?.usageSnapshotGB ?? null;
    if (usageGB === null) {
      if (!await confirmAccountingCounters(snapshot.panels, tracked, req.panelIds)) return { ok: false, status: 502, msg: 'مصرف یا هویت حساب روی همهٔ پنل‌ها قابل تأیید نیست؛ سهمیه محفوظ است.' };
      usageGB = canonicalUserUsage(snapshot.panels, email).usedBytes / 1073741824;
    }

    if (!journal) {
      journal = await db.$transaction(async tx => { const next = await tx.operationJournal.create({
        data: {
          idempotencyKey: opKey("delete", tracked.id),
          resellerId, userId: tracked.id, email, type: "DELETE", status: "RUNNING",
          usageSnapshotGB: usageGB,
          metadata: JSON.stringify({ explicitDestructive: true, operationInstallation: operationInstallation(true), deletionRefundPolicy: refundPolicyForPanels(snapshot.panels, req.panelIds, tracked, Date.now()) }),
          targetPanels: JSON.stringify(req.panelIds), completedPanels: "[]", failedPanels: "[]",
        },
      });await supersedeSavedPredecessors(tx, predecessors, next.id);return next; });
    } else {
      await db.operationJournal.update({ where: { id: journal.id }, data: { status: "RUNNING", lastError: null, metadata: await continuedDestructiveMetadata(journal.id) } });
    }

    const targetPanels = parseArr(journal.targetPanels); // تغییرناپذیر
    if (!await destructiveTargetsReady(tracked, completionOnly)) return waitingForTargets();
    await prepareUsageLedger(journal.id, snapshot.panels, email);
    const { failed, completed } = await executeAcrossPanels(journal.id, targetPanels, parseArr(journal.completedPanels), "delete", email, completionOnly);

    if (failed.length > 0) {
      return { ok: false, status: 502, partial: true, msg: `حذف ناقص بود — ${failed.length} پنل انجام نشد (${failed.map((f) => f.result).join(", ")}). مصرف ثبت‌شده حفظ شد؛ پس از رفع مشکل دوباره تلاش کنید.` };
    }

    if (!await destructiveTargetsReady(tracked, completionOnly)) return waitingForTargets();

    // Native health and a vanished master are not proof that its remote copies
    // vanished. Recheck every configured peer without writes before any refund.
    const readAbsence = () => Promise.all(targetPanels.map(async id => {
      const connection = await getPanelConnection(id);
      return connection.ok && (await readClientDeletion(connection.conn, email)).ok;
    }));
    let absent = await readAbsence();
    if (!absent.every(Boolean) && !completionOnly) {
      // Native fan-out may land after the adapter's first absence proof, while
      // the controller is settling its dirty marker. Reconcile the SAME journal
      // once after that gate; persisted identities and usage checkpoints still
      // guard every write. Never dispatch this reconciliation from a GET.
      const retry = await executeAcrossPanels(journal.id, targetPanels, completed, "delete", email);
      if (retry.failed.length) return { ok: false, status: 502, partial: true, msg: "تأیید نهایی حذف کامل نشد؛ سهمیه و مصرف ثبت‌شده محفوظ است" };
      if (!await destructiveTargetsReady(tracked, false)) return waitingForTargets();
      absent = await readAbsence();
    }
    if (!absent.every(Boolean)) return waitingForTargets();

    usageGB = (await db.operationJournal.findUniqueOrThrow({ where: { id: journal.id } })).usageSnapshotGB || 0;
    // Settle usage, non-refundable allocation, ownership removal and SUCCESS in
    // one transaction. The committed journal is the sole forfeiture ledger.
    const settlement = await db.$transaction(async (tx) => {
      const current = await tx.operationJournal.findUniqueOrThrow({ where: { id: journal.id } });
      const meta = updateMetadata(current.metadata);
      // A legacy pending delete retains its originally accepted refund policy.
      const policy = meta.deletionRefundPolicy as ReturnType<typeof deletionRefundPolicy> | undefined;
      const saved = readDeletionSettlement(current.metadata);
      const next = saved || deletionSettlement(policy || deletionRefundPolicy([0], current.createdAt.getTime()), tracked.trafficGB, usageGB);
      if (!current.accountingCommitted) {
        await tx.reseller.update({ where: { id: resellerId }, data: { consumedGB: { increment: usageGB } } });
      }
      const stillThere = await tx.resellerUser.findUnique({ where: { id: tracked.id } });
      if (stillThere) await tx.resellerUser.delete({ where: { id: tracked.id } });
      await tx.setting.deleteMany({ where: { key: { in: [renewalSettingKey(tracked.id), renewalStatusKey(tracked.id), manualUserStatusKey(tracked.id)] } } });
      await tx.operationJournal.update({ where: { id: journal.id }, data: { status: "SUCCESS", accountingCommitted: true, reservedGB: 0, completedPanels: JSON.stringify(completed), failedPanels: "[]", metadata: JSON.stringify({ ...meta, deletionSettlement: next }) } });
      if (!current.accountingCommitted) {
        await queueAccountingEvents(tx, { id: journal.id, resellerId, customerId: tracked.id }, [
          { event: 'subscription.deleted', data: { usedGB: usageGB, forfeitedGB: next.forfeitedGB } },
          ...(next.refundedGB > 0 && reseller.trafficPoolGB > 0
            ? [{ event: 'quota.refunded' as const, data: { refundedGB: next.refundedGB } }] : []),
        ]);
      }
      return next;
    });
    const message = settlement.forfeitedGB > 0 ? 'حجم مصرف‌نشده به‌دلیل ورود به هفتهٔ آخر اعتبار، انقضا یا نامشخص‌بودن تاریخ قابل برگشت نیست.' : undefined;
    await logActivity({ actorType: "RESELLER", actorName: reseller.username, action: "حذف کاربر", detail: `${email} | مصرف قطعی: ${usageGB} گیگ | برگشت: ${settlement.refundedGB} گیگ | غیرقابل‌برگشت: ${settlement.forfeitedGB} گیگ (${settlement.reason})`, resellerId });
    return { ok: true, debitedGB: usageGB, refundedGB: settlement.refundedGB, forfeitedGB: settlement.forfeitedGB, message };
  });
}

/** ریست ترافیک — مسیر مشترک داشبورد و پل؛ هر چرخه = عملیات جدید با شناسه یکتا */
export async function resetUserByJournal(resellerId: string, email: string, expectedJournalId?: string): Promise<OpResult> {
  return withResellerLock(resellerId, async () => {
    const loaded = await loadWithinLock(resellerId, email);
    if ("err" in loaded) return loaded.err;
    const { reseller, tracked } = loaded;

    if (expectedJournalId && !await currentContinuation(resellerId, expectedJournalId, tracked, 'RESET')) return { ok: true, debitedGB: 0 };

    const predecessors = await verifiedSavedPredecessors(resellerId, tracked);
    const conflict = await assertNoConflictingOperation(resellerId, email, "RESET", predecessors.map(j => j.id));
    if (conflict) return conflict;

    const req = await getRequiredUserPanelIds(tracked);
    if (!req.ok) return { ok: false, status: 409, msg: req.msg };

    const activeReset = await findResumableJournal(resellerId, email, 'RESET');
    if (activeReset) {
      const row = await db.operationJournal.findUniqueOrThrow({ where: { id: activeReset.id } });
      if (row.userId !== tracked.id || manualResetNeedsReview(row, !!readRenewalJournal(updateMetadata(row.metadata).renewal))) {
        return { ok: false, status: 502, partial: true, msg: 'نتیجهٔ ریست قبلی مشخص نیست؛ برای جلوگیری از ریست دوباره، بررسی مدیر لازم است. رزرو و مصرف محفوظ است.' };
      }
    }
    const snapshot = await getAllPanelInboundsFresh();
    snapshot.panels = scopedAccountingPanels(await retainDetachedAccounting(snapshot.panels, tracked), tracked, req.panelIds);
    const readable = assertRequiredPanelsReadable(snapshot, req.panelIds);
    if (!readable.ok) return { ok: false, status: 502, msg: `ریست انجام نشد: ${readable.msg}` };

    let journal = await findResumableJournal(resellerId, email, "RESET");
    if (expectedJournalId && journal?.id !== expectedJournalId) return { ok: true, debitedGB: 0 };
    if (!journal && !await confirmAccountingCounters(snapshot.panels, tracked, req.panelIds)) {
      return { ok: false, status: 502, msg: 'مصرف یا هویت حساب روی همهٔ پنل‌ها قابل تأیید نیست؛ سهمیه محفوظ است.' };
    }
    let usageGB =
      journal?.usageSnapshotGB ??
      canonicalUserUsage(snapshot.panels, email).usedBytes / 1073741824;

    const quota = await getQuotaState(resellerId);
    const own = journal ? await db.operationJournal.findUniqueOrThrow({ where: { id: journal.id } }) : null;
    if (own && updateMetadata(own.metadata).renewal) return { ok: false, status: 409, msg: "شروع دورهٔ جدید این حساب در جریان است" };
    if (!own?.accountingCommitted && quota.usageBlocked) return { ok: false, status: 409, msg: USAGE_BLOCK };
    if (!own?.accountingCommitted && !quota.unlimited && !quota.usageBilling && usageGB > quota.pool - quota.allocated - quota.consumed - quota.forfeited - Math.max(0, quota.reserved - (own?.reservedGB || 0))) {
      return { ok: false, status: 403, msg: "برای ریست ترافیک، موجودی آزاد کافی نیست؛ مصرف قبلی باید از پول نماینده پرداخت شود" };
    }

    if (!journal) {
      journal = await db.$transaction(async tx => { const next = await tx.operationJournal.create({
        data: {
          idempotencyKey: opKey("reset", tracked.id),
          resellerId, userId: tracked.id, email, type: "RESET", status: "RUNNING",
          reservedGB: usageGB,
          usageSnapshotGB: usageGB,
          metadata: JSON.stringify({ explicitDestructive: true, operationInstallation: operationInstallation(true) }),
          targetPanels: JSON.stringify(req.panelIds), completedPanels: "[]", failedPanels: "[]",
        },
      });await supersedeSavedPredecessors(tx, predecessors, next.id);return next; });
    } else {
      await db.operationJournal.update({ where: { id: journal.id }, data: { status: "RUNNING", lastError: null, metadata: await continuedDestructiveMetadata(journal.id) } });
    }

    const targetPanels = parseArr(journal.targetPanels);
    if (!await destructiveTargetsReady(tracked, false)) return waitingForTargets();
    await prepareUsageLedger(journal.id, snapshot.panels, email);
    const { failed, completed } = await executeAcrossPanels(journal.id, targetPanels, parseArr(journal.completedPanels), "reset", email);

    if (failed.length > 0) {
      return { ok: false, status: 502, partial: true, msg: `ریست ناقص بود — ${failed.length} پنل انجام نشد. مصرف ثبت‌شده حفظ شد؛ پس از رفع مشکل دوباره تلاش کنید.` };
    }

    if (!await destructiveTargetsReady(tracked, false)) return waitingForTargets();

    usageGB = (await db.operationJournal.findUniqueOrThrow({ where: { id: journal.id } })).usageSnapshotGB || 0;
    await commitJournalAccounting(journal.id, resellerId, usageGB);
    await db.operationJournal.update({ where: { id: journal.id }, data: { status: "SUCCESS", completedPanels: JSON.stringify(completed), failedPanels: "[]" } });
    await logActivity({ actorType: "RESELLER", actorName: reseller.username, action: "ریست ترافیک کاربر", detail: `${email}${usageGB > 0 ? ` | مصرف قطعی: ${usageGB} گیگ` : ""}`, resellerId });
    return { ok: true, debitedGB: usageGB };
  });
}

/** Starts a funded cycle on the same native account. The reset never exposes
 * the old allowance, and activation happens only after atomic settlement. */
export async function renewUserByJournal(
  resellerId: string,
  email: string,
  request: { plan?: RenewalPlan; requestId?: string; automatic?: boolean; journalId?: string; useSavedDraft?: boolean },
): Promise<OpResult> {
  return withResellerLock(resellerId, async () => {
    const loaded = await loadWithinLock(resellerId, email);
    if ('err' in loaded) return loaded.err;
    const { tracked } = loaded;
    if (!tracked.subId) return { ok: false, status: 409, msg: 'شناسهٔ اشتراک برای شروع دورهٔ جدید قابل تأیید نیست' };
    let requestedPlan = request.plan;
    if (request.useSavedDraft) {
      const stored = await db.setting.findUnique({ where: { key: manualRenewalDraftKey(resellerId, tracked.id) } });
      const draft = readManualRenewalDraft(stored?.value);
      if (!draft || draft.requestId !== request.requestId) {
        return { ok: false, status: 409, msg: 'حجم کل و مدت بستهٔ جدید را ذخیره و دوباره تأیید کنید' };
      }
      requestedPlan = draft;
    }
    const key = request.requestId ? `renew:${tracked.id}:${request.requestId}` : undefined;
    if (key) {
      const previous = await db.operationJournal.findUnique({ where: { idempotencyKey: key } });
      const intent = readRenewalJournal(updateMetadata(previous?.metadata ?? null).renewal);
      if (previous && (!intent || requestedPlan?.trafficGB !== intent.trafficGB || requestedPlan.days !== intent.days)) {
        return { ok: false, status: 409, msg: 'حجم یا مدت با درخواست ثبت‌شدهٔ قبلی مطابقت ندارد' };
      }
      if (previous?.status === 'SUCCESS' && previous.accountingCommitted) return { ok: true, debitedGB: previous.usageSnapshotGB || 0 };
      if (request.useSavedDraft && previous && ['FAILED', 'CANCELLED'].includes(previous.status)) {
        return { ok: false, status: 409, msg: 'برای شروع دوباره، حجم و مدت بسته را مجدداً ذخیره کنید' };
      }
    }
    const conflict = await assertNoConflictingOperation(resellerId, email, "RESET");
    if (conflict) return conflict;
    let journal = await db.operationJournal.findFirst({ where: { resellerId, email, type: 'RESET', status: { in: ['PENDING','RUNNING','PARTIAL','NEEDS_REPAIR'] } } });
    if (request.journalId && journal?.id !== request.journalId) return { ok: true, debitedGB: 0 };
    // A resumed renewal can already have an accounting journal. The credit
    // guard must cover those retries as well as manual and automatic orders.
    const renewalQuota = await getQuotaState(resellerId);
    if (renewalQuota.usageBlocked) return { ok: false, status: 409, msg: USAGE_BLOCK };
    const installation = operationInstallation(!!requestedPlan);
    if (!installation) return { ok: false, status: 409, msg: 'شناسهٔ نصب برای تمدید در دسترس نیست' };
    let metadata = updateMetadata(journal?.metadata ?? null);
    let renewal = readRenewalJournal(metadata.renewal);
    if (journal && (!renewal || metadata.operationInstallation !== installation || journal.userId !== tracked.id || journal.status === 'NEEDS_REPAIR'
      || request.useSavedDraft && journal.idempotencyKey !== key
      || requestedPlan && (requestedPlan.trafficGB !== renewal.trafficGB || requestedPlan.days !== renewal.days))) {
      return { ok: false, status: 409, msg: 'ابتدا عملیات قبلی این کاربر را تکمیل کنید' };
    }
    const required = await getRequiredUserPanelIds(tracked);
    if (!required.ok) return { ok: false, status: 409, msg: required.msg };
    if (journal && [...parseArr(journal.targetPanels)].sort().join(',') !== [...required.panelIds].sort().join(',')) {
      return { ok: false, status: 409, msg: 'لوکیشن‌های تمدید با درخواست ثبت‌شده مطابقت ندارند' };
    }
    const saved = request.automatic && !journal ? await db.setting.findUnique({ where: { key: renewalSettingKey(tracked.id) } }) : null;
    const autoPlan = saved ? readAutoRenewal(saved.value, installation) : null;
    if (autoPlan && (await isRenewalPaused({ ...tracked, resellerId }) || renewalCap(autoPlan, autoPlan.maxRenewals ? await completedAutoRenewals(resellerId, tracked.id, autoPlan) : 0))) {
      return { ok: true, debitedGB: 0 };
    }
    const plan = renewal ?? (request.automatic ? autoPlan : parseRenewalPlan(requestedPlan));
    if (!plan) return request.automatic ? { ok: true, debitedGB: 0 } : { ok: false, status: 400, msg: 'حجم و مدت دورهٔ جدید نامعتبر است' };
    if (!journal) {
      const refs = parseInboundRefs(tracked.inboundIds, tracked.panelId);
      const selection = await validateInboundSelection(loaded.reseller, refs);
      if (!selection.ok) return { ok: false, status: 403, msg: selection.msg || 'لوکیشن مجاز برای دورهٔ جدید وجود ندارد' };
    }
    if (!await destructiveTargetsReady(tracked, false)) return journal ? waitingForTargets() : { ok: false, status: 502, msg: 'لوکیشن‌های دورهٔ جدید آماده نیستند' };
    const targets: { id: string; conn: PanelAuth; identity: string; expiry: number }[] = [];
    for (const id of required.panelIds) {
      const connection = await getPanelConnection(id);
      if (!connection.ok) return { ok: false, status: 502, msg: 'اتصال لوکیشن‌های تمدید قابل تأیید نیست' };
      const profile = await getClientProfile(connection.conn, email);
      const client = profile.data?.client;
      const identity = client?.uuid || client?.id;
      if (!profile.ok || client?.subId !== tracked.subId || !identity || !Number.isSafeInteger(client.expiryTime) || !Number.isSafeInteger(client.totalGB)) {
        return { ok: false, status: 502, msg: 'هویت و مشخصات دورهٔ فعلی روی همهٔ لوکیشن‌ها تأیید نشد' };
      }
      targets.push({ id, conn: connection.conn, identity, expiry: client.expiryTime! });
    }
    if (!journal) {
      const snapshot = await getAllPanelInboundsFresh();
      const readable = assertRequiredPanelsReadable(snapshot, required.panelIds);
      if (!readable.ok) return { ok: false, status: 502, msg: readable.msg };
      const usageByPanel: Record<string, number> = {};
      const previousStates = await settledResetStates(resellerId, tracked);
      for (const target of targets) {
        const usage = await getVerifiedClientUsage(target.conn, email, tracked.trafficGB * 1073741824, { renewalSubId: tracked.subId, resetState: previousStates[target.id] });
        if (!usage.ok || usage.data === undefined) return { ok: false, status: 502, msg: 'سهمیه و مصرف قبلی روی همهٔ لوکیشن‌ها تأیید نشد' };
        usageByPanel[target.id] = Math.max(usage.data, canonicalUserUsage(scopedAccountingPanels(snapshot.panels, tracked, [target.id]), email).usedBytes) / 1073741824;
      }
      const usage = Object.values(usageByPanel).reduce((a, b) => a + b, 0);
      const now = Date.now();
      if (autoPlan && renewalCap(autoPlan, 0, now)) return { ok: true, debitedGB: 0 };
      if (!(tracked.trafficGB > 0 && usage >= tracked.trafficGB) && !targets.every(t => t.expiry > 0 && t.expiry <= now)) {
        if (request.automatic) return { ok: true, debitedGB: 0 };
        const left = Math.max(1, Math.round((tracked.trafficGB - usage) * BYTES_PER_GIB));
        const remaining = tracked.trafficGB === 0 ? 'حجم دورهٔ فعلی نامحدود است'
          : left >= BYTES_PER_GIB ? `${(left / BYTES_PER_GIB).toLocaleString('fa-IR', { maximumFractionDigits: 2 })} گیگابایت از دورهٔ فعلی باقی مانده`
          : left >= 1024 ** 2 ? `${Math.ceil(left / 1024 ** 2).toLocaleString('fa-IR')} مگابایت از دورهٔ فعلی باقی مانده`
          : `${Math.ceil(left / 1024).toLocaleString('fa-IR')} کیلوبایت از دورهٔ فعلی باقی مانده`;
        return { ok: false, status: 409, msg: `${remaining}. بستهٔ جدید پس از اتمام حجم یا انقضا قابل شروع است.` };
      }
      const quota = renewalQuota;
      const additional = usage + plan.trafficGB - tracked.trafficGB;
      if (quota.usageBlocked || !quota.unlimited && !quota.usageBilling && additional > quota.pool - quota.allocated - quota.reserved - quota.consumed - quota.forfeited) {
        if (autoPlan) {
          const key = renewalStatusKey(tracked.id), value = JSON.stringify({ cycleId: autoPlan.cycleId, reason: 'balance' });
          await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
        }
        return { ok: false, status: 403, msg: 'موجودی پول ترافیک برای شروع دورهٔ جدید کافی نیست' };
      }
      renewal = { trafficGB: plan.trafficGB, days: plan.days, previousGB: tracked.trafficGB, expiryTime: 0, automatic: !!request.automatic, cycleId: autoPlan?.cycleId };
      metadata = { renewal, operationInstallation: installation, usageByPanel, identities: Object.fromEntries(targets.map(t => [t.id, t.identity])) };
      journal = await db.operationJournal.create({ data: { idempotencyKey: key || opKey('renew',tracked.id), resellerId, userId: tracked.id, email,
        type: 'RESET', status: 'RUNNING', usageSnapshotGB: usage, reservedGB: Math.max(0, additional), targetPanels: JSON.stringify(required.panelIds), metadata: JSON.stringify(metadata) } });
    }
    if (!renewal || targets.some(t => (metadata.identities as Record<string,string> | undefined)?.[t.id] !== t.identity)) {
      return { ok: false, status: 409, msg: 'هویت حساب پس از ثبت تمدید تغییر کرده است' };
    }
    const journalId = journal.id;
    const pending = async (message: string): Promise<OpResult> => {
      await db.operationJournal.update({ where: { id: journalId }, data: { status: 'PARTIAL', lastError: message } });
      return { ok: true, pending: true, debitedGB: 0, message };
    };
    if (!journal.accountingCommitted) {
      const reset = await executeAcrossPanels(journalId, required.panelIds, parseArr(journal.completedPanels), 'reset', email);
      if (reset.failed.length) return pending('مصرف دورهٔ قبلی محفوظ است؛ تمدید در انتظار تأیید همهٔ لوکیشن‌هاست');
      const checkpoint = await db.operationJournal.findUniqueOrThrow({ where: { id: journalId }, select: { metadata: true } });
      const resetMetadata = updateMetadata(checkpoint.metadata);
      if (!renewal.expiryTime) {
        renewal = { ...renewal, expiryTime: Date.now() + renewal.days * 86400000 };
        await db.operationJournal.update({ where: { id: journalId }, data: { metadata: JSON.stringify({ ...resetMetadata, renewal }) } });
      }
      const totalBytes = renewal.trafficGB * BYTES_PER_GIB;
      const priorUsage = resetMetadata.usageByPanel as Record<string, number> | undefined;
      const resetStates = resetMetadata.nodeSync as Record<string, NodeMutationState> | undefined;
      let usedAfterReset = 0;
      for (const target of targets) {
        const update = await updateClient(target.conn, email, '', { id: target.identity, subId: tracked.subId, enable: false, totalGB: totalBytes, expiryTime: renewal.expiryTime });
        if (!update.ok) return pending('بستهٔ جدید روی همهٔ لوکیشن‌ها تأیید نشده است');
        const used = await getVerifiedClientUsage(target.conn, email, totalBytes, { resetState: resetStates?.[target.id] });
        if (!used.ok || used.data === undefined || !Number.isSafeInteger(used.data) || used.data < 0) {
          return pending('تأیید مصرف دورهٔ جدید در انتظار همگام‌سازی است');
        }
        // A completed reset may be followed by late counter writes. Keep those
        // bytes on the new quota. A stale pre-reset reading still blocks activation.
        const previousGB = priorUsage?.[target.id];
        if (used.data > 0 && (typeof previousGB !== 'number' || !Number.isFinite(previousGB)
          || previousGB < 0 || (previousGB > 0 && used.data >= previousGB * BYTES_PER_GIB))) {
          return pending('تأیید کاهش شمارنده پس از ریست در انتظار همگام‌سازی است');
        }
        usedAfterReset += used.data;
        if (usedAfterReset >= totalBytes) return pending('مصرف ثبت‌شده به سقف بستهٔ جدید رسیده است');
      }
      const trafficGB = renewal.trafficGB;
      await db.$transaction(async tx => {
        const row = await tx.operationJournal.findUniqueOrThrow({ where: { id: journalId } });
        if (row.resellerId !== resellerId || row.userId !== tracked.id) throw new Error('Renewal accounting owner mismatch');
        const claimed = await tx.operationJournal.updateMany({
          where: { id: journalId, resellerId, userId: tracked.id, accountingCommitted: false },
          data: { accountingCommitted: true, reservedGB: 0 },
        });
        if (claimed.count !== 1) return;
        await tx.reseller.update({ where: { id: resellerId }, data: { consumedGB: { increment: row.usageSnapshotGB || 0 } } });
        await tx.resellerUser.update({ where: { id: tracked.id }, data: { trafficGB } });
      });
    }
    if (renewalQuota.usageBilling && (await getQuotaState(resellerId)).usageBlocked) return pending(USAGE_BLOCK);
    for (const target of targets) {
      const activated = await updateClient(target.conn, email, '', { id: target.identity, subId: tracked.subId, enable: true, totalGB: renewal.trafficGB * 1073741824, expiryTime: renewal.expiryTime });
      if (!activated.ok) return pending('دورهٔ جدید ثبت شده؛ فعال‌سازی لوکیشن‌ها در انتظار تأیید است');
    }
    const settled = await db.$transaction(async tx => {
      await tx.setting.deleteMany({ where: { key: renewalStatusKey(tracked.id) } });
      if (!renewal.automatic) await saveManualUserStatus(tx, tracked.id, true);
      const current = await tx.operationJournal.update({ where: { id: journalId }, data: { status: 'SUCCESS', failedPanels: '[]', lastError: null } });
      await queueAccountingEvents(tx, { id: journalId, resellerId, customerId: tracked.id }, [
        { event: 'subscription.renewed', data: { trafficGB: renewal.trafficGB, days: renewal.days, usedGB: current.usageSnapshotGB || 0, automatic: renewal.automatic } },
      ]);
      return current;
    });
    await logActivity({ actorType: "RESELLER", actorName: loaded.reseller.username, action: renewal.automatic ? "تمدید خودکار" : "شروع دورهٔ جدید", detail: `${email} | بستهٔ تازه: ${renewal.trafficGB} گیگ، ${renewal.days} روز | مصرف قبلی: ${settled.usageSnapshotGB || 0} گیگ`, resellerId });
    return { ok: true, debitedGB: settled.usageSnapshotGB || 0 };
  });
}

/** Called inside the same owner lock as cancellation; a stale observer must not
 * revive a cancelled/completed generation or create a fresh destructive job. */
async function currentContinuation(resellerId: string, id: string, user: TrackedUser, type: 'RESET' | 'DELETE'): Promise<boolean> {
  const row = await db.operationJournal.findUnique({ where: { id } });
  return !!row && row.userId === user.id && row.resellerId === resellerId
    && row.email === user.email && row.type === type && isCurrentDestructiveRequest(row, operationInstallation());
}

export async function cancelUnstartedReset(resellerId: string, email: string, operationId: string): Promise<OpResult> {
  return cancelUnstartedOperation(resellerId, email, operationId, 'RESET');
}

export async function cancelUnstartedOperation(resellerId: string, email: string, operationId: string, expectedType?: 'RESET'): Promise<OpResult> {
  return withResellerLock(resellerId, async () => {
    const loaded = await loadWithinLock(resellerId, email);
    if ('err' in loaded) return loaded.err;
    const { reseller, tracked } = loaded;
    const row = await db.operationJournal.findUnique({ where: { id: operationId } });
    if (!row || !['RESET', 'DELETE'].includes(row.type) || expectedType && row.type !== expectedType || row.resellerId !== resellerId || row.userId !== tracked.id || row.email !== email) return { ok: false, status: 404, msg: 'درخواست پیدا نشد' };
    const name = row.type === 'DELETE' ? 'حذف' : 'ریست';
    if (wasCancelledBeforeExecution(row)) return { ok: true, debitedGB: 0 };
    if (!canCancelUnstartedOperation(row, operationInstallation())) return { ok: false, status: 409, msg: `اجرای ${name} آغاز شده یا نتیجهٔ آن نامشخص است؛ لغو امن مجاز نیست. مصرف و سهمیه حفظ شدند.` };
    await db.$transaction(async tx => {
      const changed = await tx.operationJournal.updateMany({
        where: { id: row.id, userId: tracked.id, resellerId, email, type: row.type, status: row.status, updatedAt: row.updatedAt, metadata: row.metadata, accountingCommitted: false, reservedGB: row.reservedGB, usageSnapshotGB: row.usageSnapshotGB, completedPanels: row.completedPanels, failedPanels: row.failedPanels },
        data: { status: 'CANCELLED', reservedGB: 0, lastError: null, metadata: JSON.stringify({ ...JSON.parse(row.metadata!), cancelledBeforeExecution: true, cancelledAt: new Date().toISOString() }) },
      });
      if (changed.count !== 1) throw Error('Reset changed during cancellation');
      await tx.activityLog.create({ data: { actorType: 'RESELLER', actorName: reseller.username, resellerId, action: `لغو ${name} اجرا‌نشده`, detail: `${email} | مصرف و سهمیهٔ کاربر حفظ شد` } });
    });
    return { ok: true, debitedGB: 0, message: `درخواست ${name} اجرا‌نشده لغو شد؛ مصرف و سهمیهٔ کاربر تغییری نکرد. اکنون می‌توانید ویرایش کنید.` };
  });
}


// Successful operations are terminal and retained. Count them for this owner and
// email, independent of the wall clock (which can go backwards or repeat a ms).
function completedEditCount(resellerId: string, email: string) {
  return db.operationJournal.count({
    where: { resellerId, email, type: { in: ["UPDATE", "REVOKE", "RESET"] }, status: "SUCCESS" },
  });
}

function pendingEditVersion(row: Awaited<ReturnType<typeof findResumableJournal>>) {
  // A retry can change an existing journal in place. Compare values, never age.
  return row && JSON.stringify([
    row.id, row.status, row.updatedAt.getTime(), row.metadata, row.reservedGB,
    row.accountingCommitted, row.targetPanels, row.completedPanels, row.failedPanels,
  ]);
}

export async function readUserForEdit(resellerId: string, email: string) {
  // Take one consistent SQLite snapshot, then release it before any panel calls.
  const [tracked, completed, pending] = await db.$transaction([
    db.resellerUser.findUnique({ where: { resellerId_email: { resellerId, email } } }),
    completedEditCount(resellerId, email),
    findResumableJournal(resellerId, email, "UPDATE"),
  ]);
  return { tracked, editVersion: { completed, pending: pendingEditVersion(pending) } };
}

type EditVersion = Awaited<ReturnType<typeof readUserForEdit>>["editVersion"];

/**
 * ویرایش کاربر — سرویس مشترک داشبورد و پل، ژورنال RESUMABLE:
 * retry همان ژورنال PARTIAL را ادامه می‌دهد (RUNNING → SUCCESS)، هرگز ژورنال دوم نمی‌سازد.
 * applyRemote: اجرای عملیات ریموت توسط route (منطق attach/detach خودش) — خروجی: لیست خطاها
 * commitLocal: ثبت نهایی محلی (ResellerUser) توسط route
 */
export async function updateUserByJournal(
  resellerId: string,
  email: string,
  desired: { trafficGB: number; quotaOnly?: boolean; enable?: boolean; note?: string; editVersion: EditVersion; intent?: string; inboundRefs?: InboundRef[]; expectedInboundIds?: string; expectedAccount?: { id: string; subId: string | null }; newSubId?: string; statusOnly?: { userId: string; subId: string } },
  applyRemote: () => Promise<string[] | { errors: string[]; pending: boolean }>,
  commitLocal: (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => Promise<void>
): Promise<{ ok: true; pending?: boolean; refundedGB: number } | OpFailure> {
  return withResellerLock(resellerId, async () => {
    const loaded = await loadWithinLock(resellerId, email);
    if ("err" in loaded) return loaded.err;

    if (desired.expectedAccount && (desired.expectedAccount.id !== loaded.tracked.id || desired.expectedAccount.subId !== loaded.tracked.subId)) {
      return { ok: false, status: 409, msg: 'اشتراک هنگام آماده‌سازی تغییر کرد؛ صفحه را بازخوانی کنید.' };
    }
    if (desired.newSubId !== undefined && desired.newSubId !== loaded.tracked.subId) {
      if (typeof desired.newSubId !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(desired.newSubId) ||
          await db.resellerUser.findUnique({ where: { subId: desired.newSubId }, select: { id: true } })) {
        return { ok: false, status: 409, msg: 'شناسهٔ اشتراک جدید نامعتبر یا قبلاً استفاده شده است' };
      }
    }
    if (desired.statusOnly && (desired.statusOnly.userId !== loaded.tracked.id || desired.statusOnly.subId !== loaded.tracked.subId || desired.trafficGB !== loaded.tracked.trafficGB)) {
      return { ok: false, status: 409, msg: 'مشخصات دوره هنگام تغییر وضعیت عوض شد. صفحه را بازخوانی کنید.' };
    }
    if (desired.expectedInboundIds !== undefined && desired.expectedInboundIds !== loaded.tracked.inboundIds) return { ok: false, status: 409, msg: 'لوکیشن‌های حساب هنگام آماده‌سازی تغییر کرده‌اند؛ صفحه را بازخوانی کنید' };
    if (desired.inboundRefs) {
      const selection = desired.inboundRefs.length ? await validateInboundSelection(loaded.reseller, desired.inboundRefs) : { ok: !!await readMembershipState(loaded.tracked), msg: 'حداقل یک لوکیشن مجاز انتخاب کنید' };
      if (!selection.ok) return { ok: false, status: 403, msg: selection.msg || 'لوکیشن انتخابی مجاز نیست' };
    }
    const conflict = await assertNoConflictingOperation(resellerId, email, 'UPDATE');
    if (conflict) return conflict;

    // Resolve an unfinished target before validating a stale inherited quota.
    const [completed, existingRow] = await db.$transaction([
      completedEditCount(resellerId, email),
      findResumableJournal(resellerId, email, "UPDATE"),
    ]);
    if (desired.editVersion.completed !== completed || desired.editVersion.pending !== pendingEditVersion(existingRow)) {
      return { ok: false, status: 409, msg: "کاربر هنگام آماده‌سازی درخواست تغییر کرده؛ صفحه را بازخوانی و دوباره ویرایش کنید" };
    }
    const meta = updateMetadata(existingRow?.metadata || null);
    const savedQueue = !!existingRow && isSavedQueuedUpdate({ ...loaded.tracked, resellerId }, existingRow);
    if (existingRow) {
      if (desired.statusOnly) return { ok: false, status: 409, msg: 'تغییر دیگری در حال تکمیل است. دوباره تلاش کنید.' };
      if (meta.newSubId !== undefined && meta.newSubId !== (desired.newSubId ?? loaded.tracked.subId)) return { ok: false, status: 409, msg: 'تغییر لینک قبلی باید با همان شناسه تکمیل شود' };
      if ((meta.intent || undefined) !== desired.intent) return { ok: false, status: 409, msg: 'عملیات قبلی این حساب باید از همان مسیر و با همان لوکیشن‌ها ادامه پیدا کند' };
      if (meta.kind === "SUBSCRIPTION_ROTATION") return { ok: false, status: 409, msg: "تغییر لینک اشتراک در جریان است؛ ابتدا همان عملیات را ادامه دهید" };
      if (meta.kind === "CUSTOMER_STATUS") return { ok: false, status: 409, msg: "تغییر گروهی وضعیت در جریان است؛ ابتدا همان عملیات را ادامه دهید" };
      if (meta.bulkJobId) return { ok: false, status: 409, msg: "افزایش گروهی این کاربر در جریان است؛ ابتدا همان عملیات را ادامه دهید" };
      if (pendingReductionGB({ ...loaded.tracked, subId: loaded.tracked.subId ?? null, resellerId }, existingRow) !== undefined) {
        if (desired.quotaOnly && desired.trafficGB === meta.newTrafficGB) return { ok: true, pending: true, refundedGB: 0 };
        return { ok: false, status: 409, msg: 'کاهش قبلی در حال بررسی است. پس از تأیید خودکار حجم روی همهٔ لوکیشن‌ها، صفحه را تازه و سهمیهٔ جدید را ثبت کنید.' };
      }
      if (meta.newTrafficGB !== undefined && meta.newTrafficGB !== desired.trafficGB && !(savedQueue && loaded.tracked.trafficGB > 0 && desired.trafficGB > loaded.tracked.trafficGB)) return { ok: false, status: 409, msg: `ویرایش قبلی با سهمیهٔ ${meta.newTrafficGB} گیگ هنوز در جریان است؛ کاهش سهمیه تا پایان همگام‌سازی مجاز نیست` };
    }
    const ownReserved = existingRow?.reservedGB ?? 0;

    // C1: نمایندهٔ محدود هرگز کاربر نامحدود نمی‌سازد
    const quotaBefore = await getQuotaState(resellerId);
    const vq = validateRequestedUserQuota(quotaBefore, desired.trafficGB);
    if (!vq.ok) return { ok: false, status: 403, msg: vq.msg };

    const required = await getRequiredUserPanelIds(loaded.tracked);
    if (!required.ok) return { ok: false, status: 409, msg: required.msg };
    const finalPanelIds = [...new Set([...required.panelIds, ...(desired.inboundRefs || []).map(ref => ref.panelId)])];
    const previousGB = loaded.tracked.trafficGB;
    const disablingOnly = desired.statusOnly && desired.enable === false && desired.trafficGB === previousGB && !existingRow;
    if (quotaBefore.usageBlocked && !disablingOnly) return { ok: false, status: 409, msg: USAGE_BLOCK };
    const live = disablingOnly ? null : await getAllPanelInboundsFresh();
    if (live) {
      const readable = assertRequiredPanelsReadable(live, required.panelIds);
      if (!readable.ok) return { ok: false, status: 502, msg: readable.msg };
    }
    const reductionGB = desired.trafficGB > 0 ? Math.max(0, previousGB - desired.trafficGB) : 0;
    const targetBytes = desired.trafficGB * 1073741824;
    let usedBytes = 0;
    const previousStates = await settledResetStates(resellerId, loaded.tracked);
    if (live) for (const panelId of required.panelIds) {
      const conn = await getPanelConnection(panelId);
      if (!conn.ok) return { ok: false, status: 502, msg: conn.msg };
      const usage = await getVerifiedClientUsage(conn.conn, email, undefined, { resetState: previousStates[panelId], renewalSubId: loaded.tracked.subId || undefined });
      if (!usage.ok || usage.data === undefined) return { ok: false, status: 502, msg: usage.msg || "مصرف حساب قابل تأیید نیست" };
      usedBytes += Math.max(usage.data, canonicalUserUsage(scopedAccountingPanels(live.panels, loaded.tracked, [panelId]), email).usedBytes);
    }
    if (desired.trafficGB > 0 && usedBytes > targetBytes && (desired.trafficGB !== previousGB || desired.enable === true)) {
      if (reductionGB > 0) {
        const unitsPerGib = Number.isInteger(previousGB) && Number.isInteger(desired.trafficGB) ? 1 : 1024;
        const unit = unitsPerGib === 1 ? "گیگ" : "مگابایت";
        const requested = reductionGB * unitsPerGib;
        const available = Math.max(0, previousGB * unitsPerGib - Math.ceil(usedBytes * unitsPerGib / 1073741824));
        return { ok: false, status: 403, msg: `مقدار کسر درخواستی (${requested.toLocaleString("fa-IR")} ${unit}) بیشتر از حجم قابل‌کسر بر اساس مصرف واقعی مشتری (${available.toLocaleString("fa-IR")} ${unit}) است.` };
      }
      return { ok: false, status: 403, msg: "سهمیهٔ کاربر از مصرف فعلی کمتر است؛ ابتدا حجم کافی اضافه کنید و سپس فعال کنید" };
    }

    // C2: دلتای افزایش سهمیه باید قبل از اولین اثر ریموت رزرو شود
    const delta = Math.max(0, desired.trafficGB - previousGB);
    if (!quotaBefore.unlimited && !quotaBefore.usageBilling && delta > 0) {
      const reservedOthers = Math.max(0, quotaBefore.reserved - ownReserved);
      const available = quotaBefore.pool - quotaBefore.allocated - reservedOthers - quotaBefore.consumed - quotaBefore.forfeited;
      if (delta > available) {
        return { ok: false, status: 403, msg: `پول ترافیک برای این افزایش کافی نیست — باقیماندهٔ مؤثر: ${Math.round(available * 100) / 100} گیگ` };
      }
    }

    // resume همان ژورنال یا ایجاد یکتا
    let journal = existingRow;
    if (!journal) {
      journal = await db.operationJournal.create({
        data: {
          idempotencyKey: opKey("update", loaded.tracked.id),
          resellerId, userId: loaded.tracked.id, email, type: "UPDATE", status: "RUNNING",
          reservedGB: delta,
          targetPanels: JSON.stringify(finalPanelIds),
          metadata: JSON.stringify({ newTrafficGB: desired.trafficGB, note: desired.note, intent: desired.intent, newSubId: desired.newSubId }),
        },
      });
    } else {
      // همان ژورنال: PARTIAL → RUNNING (ادامهٔ همان عملیات، نه عملیات جدید) — رزرو دلتا حفظ می‌شود
      await db.operationJournal.update({ where: { id: journal.id }, data: { status: "RUNNING", lastError: null, reservedGB: Math.max(ownReserved, delta), metadata: JSON.stringify({ ...meta, newTrafficGB: desired.trafficGB, localCommitted: false, nativePending: false, intent: desired.intent, newSubId: desired.newSubId }) } });
    }

    const remote = await applyRemote();
    const errors = Array.isArray(remote) ? remote : remote.errors;
    const pending = !Array.isArray(remote) && remote.pending;
    let finalUsedBytes = 0;
    // A route must not silently skip a required or newly added target and then release allocation.
    for (const panelId of finalPanelIds) {
      const conn = await getPanelConnection(panelId);
      if (!conn.ok) { errors.push("تأیید پنل مرتبط ممکن نشد"); continue; }
      const usage = await getVerifiedClientUsage(conn.conn, email, targetBytes, { resetState: previousStates[panelId], renewalSubId: desired.newSubId ?? loaded.tracked.subId ?? undefined });
      if (!usage.ok || usage.data === undefined) errors.push("مصرف نهایی حساب قابل تأیید نیست");
      else finalUsedBytes += usage.data;
    }
    if (!errors.length && reductionGB > 0 && finalUsedBytes > targetBytes) {
      errors.push("مصرف در زمان ویرایش تغییر کرده و کسر درخواستی بیشتر از حجم باقی‌مانده است؛ سهمیه‌ای به موجودی برنگشت");
    }
    // A queued decrease must keep the larger allocation until every node confirms.
    if (pending && (desired.trafficGB < loaded.tracked.trafficGB || loaded.tracked.trafficGB === 0 && desired.trafficGB > 0)) errors.push(QUOTA_SYNC_WAIT);
    if (errors.length > 0) {
      const waitingOnly = errors.length === 1 && errors[0] === QUOTA_SYNC_WAIT;
      const quotaOnly = waitingOnly && desired.quotaOnly && reductionGB > 0 && desired.trafficGB > 0 &&
        !existingRow && !!loaded.tracked.subId && !desired.intent && desired.enable === undefined && desired.newSubId === undefined;
      await db.operationJournal.update({
        where: { id: journal.id },
        data: { status: "PARTIAL", lastError: errors.join(" | "),
          ...(quotaOnly ? { metadata: JSON.stringify({
                quotaOnly: true, newTrafficGB: desired.trafficGB, oldTrafficGB: previousGB,
                expectedSubId: loaded.tracked.subId, expectedRefs: loaded.tracked.inboundIds,
              }) } : waitingOnly ? { metadata: JSON.stringify({ ...meta, newTrafficGB: desired.trafficGB, quotaOnly: false }) } : {}),
        },
      });
      if (quotaOnly) {
        return { ok: true, pending: true, refundedGB: 0 };
      }
      return { ok: false, status: 502, partial: true, msg: "ویرایش ناقص بود: " + errors.join(" | ") };
    }

    const jid = journal.id;
    const jTargets = journal.targetPanels;
    await db.$transaction(async (tx) => {
      await commitLocal(tx);
      if (desired.enable !== undefined) await saveManualUserStatus(tx, loaded.tracked.id, desired.enable);
      await tx.operationJournal.update({
        where: { id: jid },
        data: { status: pending ? "PARTIAL" : "SUCCESS", reservedGB: 0, completedPanels: pending ? "[]" : jTargets, failedPanels: "[]", lastError: pending ? "تغییر در مرجع ثبت شده؛ برخی لوکیشن‌ها در انتظار همگام‌سازی هستند" : null, metadata: JSON.stringify({ ...meta, newTrafficGB: desired.trafficGB, localCommitted: true, nativePending: pending, intent: desired.intent, newSubId: desired.newSubId }) },
      });
      if (!pending && !quotaBefore.unlimited && reductionGB > 0) {
        await queueAccountingEvents(tx, { id: jid, resellerId, customerId: loaded.tracked.id }, [
          { event: 'quota.refunded', data: { refundedGB: reductionGB } },
        ]);
      }
    });
    // The smaller allocation releases this volume in getQuotaState after the
    // transaction commits. A separate balance credit would count it twice.
    return { ok: true, pending, refundedGB: quotaBefore.unlimited ? 0 : reductionGB };
  });
}

/** An enable-only continuation must not resurrect the old pre-increase quota. */
export async function pendingUpdateQuota(resellerId: string, email: string, fallback: number): Promise<number> {
  const journal = await findResumableJournal(resellerId, email, "UPDATE");
  if (!journal) return fallback;
  const row = await db.operationJournal.findUnique({ where: { id: journal.id }, select: { metadata: true } });
  try {
    const meta = JSON.parse(row?.metadata || "{}");
    return !meta.kind && !meta.bulkJobId && isTrafficQuotaGB(meta.newTrafficGB) && meta.newTrafficGB >= fallback ? meta.newTrafficGB : fallback;
  } catch { return fallback; }
}

/** Confirm saved updates and quota-only decreases by readback, never by replaying writes.
 * The collector passes locked=true because it already owns this reseller lock.
 */
export async function confirmQueuedUserUpdates(resellerId: string, locked = false, budgetMs?: number, onlyEmail?: string): Promise<number> {
  const confirm = async () => {
    const signal = budgetMs ? AbortSignal.timeout(budgetMs) : undefined;
    const journals = await db.operationJournal.findMany({ where: { resellerId, email: onlyEmail, type: 'UPDATE', status: 'PARTIAL', reservedGB: 0 }, take: 2000 });
    if (!journals.length) return 0;
    const users = await db.resellerUser.findMany({ where: { resellerId, id: { in: journals.flatMap(j => j.userId ? [j.userId] : []) } } });
    const usersById = new Map(users.map(user => [user.id, user]));
    const connections = new Map<string, PanelAuth | null>();
    const snapshots = new Map<string, PanelNodeSyncSnapshot>();
    let confirmed = 0;
    for (const journal of journals) {
      if (signal?.aborted) break;
      const user = journal.userId ? usersById.get(journal.userId) : undefined;
      if (!user) continue;
      const reduction = pendingReductionGB(user, journal);
      if (onlyEmail && reduction === undefined) continue;
      if (reduction === undefined && !isSavedQueuedUpdate(user, journal)) continue;
      if (await db.operationJournal.count({ where: { resellerId, email: user.email, id: { not: journal.id }, status: { in: ['PENDING', 'RUNNING', 'PARTIAL', 'NEEDS_REPAIR'] } } })) continue;
      const required = await getRequiredUserPanelIds(user);
      if (!required.ok) continue;
      const refs = parseInboundRefs(user.inboundIds, user.panelId);
      // Detached billing periods require their own manual verification.
      if (reduction !== undefined && (required.panelIds.length !== 1 || !user.panelId || required.panelIds[0] !== user.panelId || !refs.length ||
          refs.some(ref => ref.panelId !== required.panelIds[0]) ||
          JSON.stringify([...(new Set(parseArr(journal.targetPanels)))].sort()) !== JSON.stringify([...required.panelIds].sort()))) continue;
      let ready = true;
      for (const id of required.panelIds) {
        if (!connections.has(id)) {
          const connection = await getPanelConnection(id);
          connections.set(id, connection.ok ? connection.conn : null);
        }
        const auth = connections.get(id);
        const ids = refs.filter(r => r.panelId === id).map(r => r.inboundId);
        if (!auth) { ready = false; break; }
        let snapshot = snapshots.get(id);
        if (!snapshot || Date.now() - snapshot.health.observedAt > 5000) { snapshot = await getPanelNodeSyncSnapshot(auth, signal);snapshots.set(id, snapshot); }
        if (signal?.aborted || !await arePanelNodesSynchronized(auth, true, ids, snapshot)) { ready = false; break; }
        if (reduction !== undefined) {
          const hosts = snapshot.inbounds?.filter(i => ids.includes(i.id));
          if (!hosts || hosts.some(i => i.nodeId != null && auth.nodePeers?.filter(p => p.nativeNodeId === i.nodeId).length !== 1)) { ready = false; break; }
        }
        if (!await isQueuedClientSaved(auth, user.email, (reduction ?? user.trafficGB) * BYTES_PER_GIB, user.subId || '', ids, signal, reduction !== undefined)) { ready = false; break; }
      }
      if (!ready || signal?.aborted) continue;
      if (reduction !== undefined) {
        const settled = await db.$transaction(async tx => {
          const current = await tx.resellerUser.findUnique({ where: { id: user.id } });
          const owner = await tx.reseller.findUnique({ where: { id: resellerId }, select: { trafficPoolGB: true } });
          if (!owner || !current || current.trafficGB !== user.trafficGB || current.subId !== user.subId ||
              current.panelId !== user.panelId || current.inboundIds !== user.inboundIds ||
              pendingReductionGB(current, journal) !== reduction || await tx.operationJournal.count({ where: {
                resellerId, email: user.email, id: { not: journal.id }, status: { in: ['PENDING', 'RUNNING', 'PARTIAL', 'NEEDS_REPAIR'] },
              } })) return 0;
          const claimed = await tx.operationJournal.updateMany({
            where: { id: journal.id, status: 'PARTIAL', updatedAt: journal.updatedAt, metadata: journal.metadata, reservedGB: 0, accountingCommitted: false, lastError: QUOTA_SYNC_WAIT },
            data: { status: 'SUCCESS', completedPanels: journal.targetPanels, failedPanels: '[]', lastError: null,
              accountingCommitted: true, metadata: JSON.stringify({ newTrafficGB: reduction, localCommitted: true, nativePending: false, confirmedByReadback: true }) },
          });
          if (claimed.count !== 1) return 0;
          await tx.resellerUser.update({ where: { id: user.id }, data: { trafficGB: reduction } });
          if (owner.trafficPoolGB > 0) await queueAccountingEvents(tx, { id: journal.id, resellerId, customerId: user.id },
            [{ event: 'quota.refunded', data: { refundedGB: user.trafficGB - reduction } }]);
          return 1;
        });
        confirmed += settled;
        continue;
      }
      const result = await db.operationJournal.updateMany({ where: { id: journal.id, status: journal.status, updatedAt: journal.updatedAt, reservedGB: 0, metadata: journal.metadata }, data: { status: 'SUCCESS', completedPanels: journal.targetPanels, failedPanels: '[]', lastError: null, metadata: JSON.stringify({ ...updateMetadata(journal.metadata), nativePending: false }) } });
      confirmed += result.count;
    }
    return confirmed;
  };
  return locked ? confirm() : withResellerLock(resellerId, confirm);
}
