/**
 * محدودکننده نرخ ورود (ضد بشکن) — درون‌حافظه‌ای، پنجره لغزان
 * برای استقرار تک‌نمونه‌ای پنل کافی است؛ کلیدها: «نام‌کاربری» و «IP»
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { dataDirectory } from '../../scripts/runtime-secret.cjs';
const hash = (key:string)=>createHash('sha256').update(key).digest('hex');
type Bucket = { hits: number[]; blockedUntil?: number };

const MAX_PER_USERNAME = 10; // حداکثر خطای رمز برای هر نام کاربری
const MAX_PER_IP = 30; // حداکثر خطای رمز برای هر IP (حمله روی همه نام‌ها)
const WINDOW_MS = 15 * 60 * 1000; // پنجره ۱۵ دقیقه‌ای
const BLOCK_MS = 15 * 60 * 1000; // مدت مسدودسازی

const store = (() => {
  const g = globalThis as unknown as { __pvnetRateLimit?: Map<string, Bucket> };
  if (!g.__pvnetRateLimit) {
    g.__pvnetRateLimit = new Map();
    if (process.env.NODE_ENV==='production') {
      try {
        const rows=JSON.parse(readFileSync(join(dataDirectory(),'.login-limits.json'),'utf8'));
        for (const [k,v] of rows) if (/^[0-9a-f]{64}$/.test(k) && Number.isSafeInteger(v) &&
          v>Date.now() && v<=Date.now()+BLOCK_MS) g.__pvnetRateLimit.set(k,{hits:[],blockedUntil:v});
      } catch (e) { if ((e as NodeJS.ErrnoException).code!=='ENOENT') console.warn('[login] saved limits unavailable'); }
    }
  }
  return g.__pvnetRateLimit;
})();

// Persist only current lockouts, never IPs, names, credentials or per-attempt logs.
function saveBlocks() {
  if(process.env.NODE_ENV!=='production') return;
  const file=join(dataDirectory(),'.login-limits.json');
  try {
    const rows=[...store].filter(([,v])=>(v.blockedUntil||0)>Date.now()).map(([k,v])=>[k,v.blockedUntil]);
    writeFileSync(file+'.tmp',JSON.stringify(rows),{mode:0o600});
    renameSync(file+'.tmp',file);
  } catch { console.warn('[login] could not save lockouts'); }
}
let nextSweep=0;
function sweep(now:number) {
  if(now<nextSweep)return;
  nextSweep=now+60000;
  for (const [key,v] of store) if((v.blockedUntil||0)<=now && (v.hits.at(-1)||0)<=now-WINDOW_MS) store.delete(key);
}

function prune(bucket: Bucket, now: number) {
  bucket.hits = bucket.hits.filter((t) => now - t < WINDOW_MS);
}

/** آیا این کلید مسدود است؟ */
export function isBlocked(key: string): { blocked: boolean; retryAfterSec?: number } {
  const now = Date.now();
  sweep(now);
  const bucket = store.get(hash(key));
  if (!bucket) return { blocked: false };
  prune(bucket, now);
  if (bucket.blockedUntil && bucket.blockedUntil > now) {
    return { blocked: true, retryAfterSec: Math.ceil((bucket.blockedUntil - now) / 1000) };
  }
  if (bucket.blockedUntil && bucket.blockedUntil <= now) {
    bucket.blockedUntil = undefined;
    bucket.hits = [];
  }
  return { blocked: false };
}

/** ثبت یک تلاش ناموفق — در صورت عبور از حد، مسدودسازی فعال می‌شود */
export function recordFailure(key: string, max: number): { nowBlocked: boolean } {
  const now = Date.now();
  sweep(now);
  key=hash(key);
  let bucket = store.get(key);
  if (!bucket) {
    bucket = { hits: [] };
    store.set(key, bucket);
  }
  prune(bucket, now);
  bucket.hits.push(now);
  if (bucket.hits.length >= max) {
    bucket.blockedUntil = now + BLOCK_MS;
    bucket.hits = [];
    saveBlocks();
    return { nowBlocked: true };
  }
  return { nowBlocked: false };
}

/** پاک‌سازی خطاهای یک کلید (پس از ورود موفق) */
export function clearFailures(key: string) {
  const id = hash(key);
  const blocked = store.get(id)?.blockedUntil;
  store.delete(id);
  if (blocked) saveBlocks();
}

/** استخراج IP واقعی از هدرها (پشت Caddy) */
export function clientIp(req: Request): string {
  const h = req.headers;
  return (
    h.get("x-real-ip") ||
    h.get("cf-connecting-ip") ||
    h.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

export const LIMITS = { MAX_PER_USERNAME, MAX_PER_IP, WINDOW_MS, BLOCK_MS };
