// Synthetic, offline benchmark. No dashboard, database or credentials required.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { performance } from 'node:perf_hooks';

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(['./customer-model', './subscription-times-wasm'].includes(name) ? name + '.ts' : name, context);
  },
});
const { subscriptionFetchTimes, subscriptionFetchTimesLocal, reduceFetchTimes } =
  await import('../src/lib/subscription-fetch-time.ts');
hooks.deregister();

function fixture(total, tracked, locations) {
  const users = Array.from({ length: tracked }, (_, i) => ({ email: 'u' + i, subId: 's' + i }));
  const inbounds = Array.from({ length: locations }, (_, j) => ({
    clients: Array.from({ length: total }, (_, i) => ({ email: 'u' + i, subId: 's' + i })),
    clientStats: Array.from({ length: total }, (_, i) => ({
      email: 'u' + i, lastSubFetch: 1700000000 + i + j,
    })),
  }));
  return [[{ inbounds }], users];
}

const paths = [subscriptionFetchTimesLocal, reduceFetchTimes, subscriptionFetchTimes];
console.log('Node', process.version, process.platform, process.arch);
console.log('tracked / total × locations | median ms per round (TS, Rust/Wasm, automatic)');
for (const shape of [[40, 4000, 10], [512, 512, 8], [1000, 1000, 10], [1000, 4000, 10], [4000, 4000, 10]]) {
  const [tracked, total, locations] = shape;
  const args = fixture(total, tracked, locations);
  const expected = subscriptionFetchTimesLocal(...args);
  assert.equal(expected.size, tracked);
  for (let round = 0; round < 3; round++) {
    const samples = paths.map(() => []);
    for (let i = 0; i < 36; i++) {
      // Rotate the order so a single path never always gets the first run.
      for (let j = 0; j < paths.length; j++) {
        const k = (j + i) % paths.length;
        const start = performance.now();
        const result = paths[k](...args);
        const elapsed = performance.now() - start;
        if (i >= 5) samples[k].push(elapsed);
        assert.deepEqual(result, expected);
      }
    }
    const medians = samples.map(values => values.sort((a, b) => a - b)[15].toFixed(3));
    console.log(tracked + ' / ' + total + ' × ' + locations, '|', ...medians);
  }
}
