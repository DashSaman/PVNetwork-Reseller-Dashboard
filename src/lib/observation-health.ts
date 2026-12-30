// Only allow short, predefined diagnostics in the dashboard and operational log.
// Native and Prisma messages can contain subscriber names, endpoints and secrets.
export const observationStages = {
  recovery: 'پیگیری حذف و ریست',
  locations: 'همگام‌سازی دسترسی لوکیشن‌ها',
  edits: 'تأیید ویرایش',
  creates: 'تأیید ساخت اشتراک',
  preferences: 'خواندن تنظیمات هشدار',
  inventory: 'خواندن اشتراک‌ها و عملیات',
  accounting: 'محاسبهٔ مصرف',
  history: 'خواندن سابقهٔ مصرف',
  write: 'ثبت سابقهٔ مصرف',
  alerts: 'بررسی شرایط اعلان',
};
const reasons = {
  changed: 'حساب در حال تغییر است. در نوبت بعد دوباره بررسی می‌شود.',
  membership: 'عضویت یا سابقهٔ لوکیشن قابل تأیید نیست.',
  counters: 'آمار کامل همهٔ لوکیشن‌های لازم نرسیده است.',
  lease: 'مهلت ثبت این نوبت پایان یافته است.',
  busy: 'دیتابیس مشغول بود و فرصت ثبت تمام شد.',
  transaction: 'زمان تراکنش به پایان رسید یا تراکنش بسته شد.',
  unavailable: 'ارتباط با دیتابیس برقرار نشد.',
  constraint: 'ثبت اطلاعات با محدودیت دیتابیس برخورد کرد.',
  timeout: 'مهلت دریافت پاسخ تمام شد.',
  network: 'ارتباط با پنل مقصد برقرار نشد.',
  history: 'ساختار سابقهٔ مصرف معتبر نیست.',
  measurement: 'مقدار مصرف قابل تأیید نیست.',
  unknown: 'علت دقیق در پاسخ عملیات مشخص نبود.',
};
type Stage = keyof typeof observationStages;
type Reason = keyof typeof reasons;
export type ObservationIssue = { username: string; stage: Stage; reason: Reason; count: number };
export type ObservationIncident = { at: number; issues: ObservationIssue[] };
export type ObservationHealth = {
  completedAt: number; observed: number; skipped: number; failures: number; overdue: boolean;
  incident?: ObservationIncident;
  waiting?: ObservationIssue[];
};

export function observationReason(error: unknown): Reason {
  const err = error as { code?: string; message?: string; name?: string; meta?: { code?: string } } | null;
  const code = err?.code;
  const msg = String(err?.message || '');
  if (code === 'P2028') return 'transaction';
  if (code === 'P1008' || code === 'P2024' || code === 'P2034' ||
      code === 'P2010' && ['5','6'].includes(String(err?.meta?.code)) ||
      /SQLITE_BUSY|SQLITE_LOCKED|database (?:table )?is locked|database is busy/i.test(msg)) return 'busy';
  if (code === 'P1001' || code === 'P1017') return 'unavailable';
  if (code === 'P2002' || code === 'P2003' || code === 'P2010' && String(err?.meta?.code) === '19') return 'constraint';
  if (err?.name === 'TimeoutError' || /timed out|timeout|deadline exceeded/i.test(msg)) return 'timeout';
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|fetch failed/i.test(msg)) return 'network';
  if (msg === 'Invalid observation') return 'measurement';
  if (msg === 'Invalid usage history') return 'history';
  return 'unknown';
}

export function addWaiting(list: ObservationIssue[], username: string, reason: 'changed'|'membership'|'counters'|'lease') {
  const prior = list.find(i => i.username === username && i.reason === reason);
  if (prior) prior.count++;
  else list.push({ username, stage: 'accounting', reason, count: 1 });
}

export function recordIssue(issues: ObservationIssue[], username: string, stage: Stage, error: unknown) {
  const reason = observationReason(error);
  const known = issues.find(i => i.username === username && i.stage === stage && i.reason === reason);
  if (known) { known.count++; return; }
  const issue = { username, stage, reason, count: 1 };
  issues.push(issue);
  console.warn('[customer-observations]', JSON.stringify(issue));
}

export function readObservationHealth(value?: string | null): ObservationHealth | null {
  try {
    const row = JSON.parse(value || 'null');
    const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
    if (!row || !count(row.completedAt) || !count(row.observed) || !count(row.skipped) || !count(row.failures)) return null;
    const { observed, skipped, failures, completedAt } = row;
    const result: ObservationHealth = { observed, skipped, failures, completedAt, overdue: Date.now() - completedAt > 65 * 60000 };
    if (skipped && Array.isArray(row.waiting)) {
      result.waiting = row.waiting.filter((i: ObservationIssue) => typeof i?.username === 'string' &&
        i.username.length <= 128 && i.stage === 'accounting' && Object.hasOwn(reasons,i.reason) && count(i.count) && i.count);
    }
    const incident = row.incident;
    if (incident && count(incident.at) && incident.at <= completedAt && Array.isArray(incident.issues)) {
      const issues: ObservationIssue[] = [];
      for (const item of incident.issues) {
        if (typeof item?.username === 'string' && item.username.length <= 128 &&
            Object.hasOwn(observationStages, item.stage) && Object.hasOwn(reasons, item.reason) && count(item.count) && item.count)
          issues.push({ username: item.username, stage: item.stage, reason: item.reason, count: item.count });
      }
      if (issues.length) result.incident = { at: incident.at, issues };
    }
    return result;
  } catch { return null; }
}

export function issueLabel(issue: ObservationIssue) {
  return observationStages[issue.stage] + ' — ' + reasons[issue.reason];
}
