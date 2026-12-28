import { BYTES_PER_GIB } from './traffic-quota';

export const USAGE_BLOCK = 'اعتبار مصرفی نماینده تمام شده یا آمار معتبر در دسترس نیست. موجودی و وضعیت همگام‌سازی را بررسی کنید.';
export const billingPrefix = 'usageBilling:';
export const billingKey = (id: string) => billingPrefix + id;
export const meterLifetimeMs = 45_000;
export type Meter = { bytes: number | null; sampledAt: number; stopped: boolean; confirmed?: boolean; restoring?: boolean };

export function parseMeter(value: string | null | undefined): Meter | undefined {
  if (value == null) return;
  try {
    const m = JSON.parse(value);
    if (Number.isSafeInteger(m.bytes) && m.bytes >= 0 && Number.isSafeInteger(m.sampledAt) && m.sampledAt >= 0 &&
        typeof m.stopped === 'boolean') return { bytes: m.bytes, sampledAt: m.sampledAt, stopped: m.stopped, confirmed: m.confirmed === true, restoring: m.restoring === true };
  } catch { /* Treat corrupt meter data as unverified. */ }
  return { bytes: null, sampledAt: 0, stopped: false };
}

// Consumption of previous periods is already included in consumedGB. Current
// counters are a fresh snapshot, never a delta against sold or reserved volume.
export function meteredBalance(pool: number, consumed: number, meter: Meter, now = Date.now()) {
  const historicalBytes = Math.round(consumed * BYTES_PER_GIB);
  const known = meter.bytes !== null && Number.isSafeInteger(historicalBytes) && historicalBytes >= 0 &&
    meter.sampledAt > 0 && meter.sampledAt <= now && now - meter.sampledAt <= meterLifetimeMs;
  const bytes = known ? Math.max(historicalBytes, meter.bytes!) : null;
  const remaining = bytes == null ? 0 : Math.max(0, pool - bytes / BYTES_PER_GIB);
  return { remaining, blocked: meter.stopped || remaining <= 0, known };
}

export function observeMeter(previous: Meter, pool: number, historicalGB: number, activeBytes: number, at: number): Meter {
  const total = Math.round(historicalGB * BYTES_PER_GIB) + activeBytes;
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(activeBytes) || activeBytes < 0 ||
      !Number.isFinite(historicalGB) || historicalGB < 0 || at < previous.sampledAt) throw new Error('Invalid pool reading');
  const bytes = Math.max(previous.bytes ?? 0, total);
  return { bytes, sampledAt: at, stopped: bytes >= pool * BYTES_PER_GIB };
}
