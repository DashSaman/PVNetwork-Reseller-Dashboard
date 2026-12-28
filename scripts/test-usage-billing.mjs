import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
const hooks = registerHooks({ resolve(s, context, next) {
  return next(s === './traffic-quota' ? './traffic-quota.ts' : s, context);
} });
const { observeMeter, meteredBalance, parseMeter, meterLifetimeMs } = await import('../src/lib/usage-billing.ts');
hooks.deregister();

const GB = 1024 ** 3;
const initial = { bytes: 0, sampledAt: 0, stopped: false };

test('only observed bytes count, including counters from closed periods', () => {
  const reading = observeMeter(initial, 1000, 100, 899 * GB + GB - 1, 100);
  assert.equal(meteredBalance(1000, 100, reading, 100).remaining, 1 / GB);
  assert.equal(reading.stopped, false);
  const limit = observeMeter(reading, 1000, 100, 900 * GB, 101);
  assert.equal(limit.stopped, true);
  assert.equal(meteredBalance(1000, 100, limit, 101).blocked, true);
  const afterReset = observeMeter(limit, 1000, 1000, 0, 102);
  assert.equal(afterReset.bytes, limit.bytes);
  assert.equal(afterReset.stopped, true);
});

test('overage remains debt, low counters cannot create credit, top-up uses the cumulative pool', () => {
  const over = observeMeter(initial, 1000, 0, 1002 * GB, 10);
  assert.equal(observeMeter(over, 1000, 0, 1, 11).stopped, true);
  assert.equal(meteredBalance(1100, 0, over, 12).blocked, true);
  const next = observeMeter(over, 1100, 0, 1002 * GB, 13);
  assert.equal(meteredBalance(1100, 0, next, 13).remaining, 98);
  assert.equal(next.stopped, false);
});

test('missing policy retains allocation accounting, unknown or stale credit cannot fund orders', () => {
  assert.equal(parseMeter(undefined), undefined);
  const reading = observeMeter(initial, 1000, 0, 0, 100);
  for (const bad of [parseMeter('bad'), parseMeter('{}'), initial]) {
    assert.equal(meteredBalance(1000, 0, bad, 80000).blocked, true);
  }
  assert.equal(meteredBalance(1000, 0, reading, 100 + meterLifetimeMs + 1).blocked, true);
  assert.equal(meteredBalance(1000, 0, reading, 99).blocked, true);
  for (const n of [-1, NaN, Infinity, 2 ** 53]) assert.throws(() => observeMeter(initial, 1000, 0, n, 100));
  assert.throws(() => observeMeter(reading, 1000, 0, 3, 10));
});
