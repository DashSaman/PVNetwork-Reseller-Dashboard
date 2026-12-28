import test from 'node:test';
import assert from 'node:assert/strict';
import { resellerPoolView, randomCustomerName } from '../src/lib/reseller-create-view.ts';

test('a new 20 GiB assignment reserves capacity but actual debit follows consumption', () => {
  const initial = { trafficPoolGB: 100, consumedGB: 0, allocatedGB: 0 };
  const sold = { ...initial, allocatedGB: 20 };
  assert.deepEqual(resellerPoolView(initial, 0), { used: 0, balance: 100, unused: 0 });
  assert.deepEqual(resellerPoolView(sold, 0), { used: 0, balance: 100, unused: 20 });
  assert.deepEqual(resellerPoolView(sold, 5), { used: 5, balance: 95, unused: 15 });
  assert.deepEqual(resellerPoolView({ ...initial, consumedGB: 5 }, 0), { used: 5, balance: 95, unused: 0 });
  assert.deepEqual(resellerPoolView({ ...initial, consumedGB: 5, forfeitedGB: 15 }, 0), { used: 5, balance: 80, unused: 0 });
  for (const invalid of [NaN, Infinity, -1, null]) assert.equal(resellerPoolView(sold, invalid).balance, null);
});
test('the name button yields six Latin digits, editable without repeating the current value', () => {
  let name = '';
  for (let i=0;i<1000;i++) {
    const next = randomCustomerName(name);
    assert.match(next,/^[1-9][0-9]{5}$/);
    assert.notEqual(next,name);
    name = next;
  }
});
