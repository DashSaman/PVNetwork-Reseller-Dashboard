type OnlineResult = { ok: boolean; data?: string[]; msg?: string };
type Panel = { id: string; name: string; active: boolean; updatedAt: Date };

// Callers still filter online accounts by owner. Share only native reads in
// flight, never a completed result or a reseller's filtered answer.
export function createOnlineReader() {
  const pending = new Map<string, Promise<OnlineResult>>();
  return async function readOnline(
    configs: Panel[], generation: number, read: (id: string) => Promise<OnlineResult>,
  ) {
    const active = configs.filter(panel => panel.active);
    const results: OnlineResult[] = [];
    let cursor = 0;
    async function worker() {
      while (cursor < active.length) {
        const index = cursor++;
        const panel = active[index];
        const key = JSON.stringify([generation, panel.id, panel.updatedAt.getTime()]);
        let request = pending.get(key);
        if (!request) {
          request = Promise.resolve().then(() => read(panel.id))
            .catch(() => ({ ok: false }))
            .finally(() => pending.delete(key));
          pending.set(key, request);
        }
        results[index] = await request;
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, active.length) }, worker));
    const online = new Set<string>();
    const errors: { panelName: string; msg: string }[] = [];
    let ok = false;
    for (const [index, result] of results.entries()) {
      if (result.ok && Array.isArray(result.data)) {
        for (const email of result.data) if (typeof email === 'string') online.add(email);
        ok = true;
      } else {
        errors.push({ panelName: active[index].name, msg: result.msg || "دریافت آنلاین‌ها ناموفق بود" });
      }
    }
    return { ok, online: [...online], errors };
  };
}
