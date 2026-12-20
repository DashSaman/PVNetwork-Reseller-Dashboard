import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import ts from 'typescript';

function compile(path, dependencies = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Function('exports', 'require', code)(exports, name => dependencies[name]);
  return exports;
}

const refund = compile('src/lib/deletion-refund.ts');
const reviewed = (allocatedGB, reason, verifiedUsageGB) => ({
  type: 'CREATE', resellerId: 'rep', status: 'CANCELLED', userId: null,
  accountingCommitted: true, reservedGB: 0, usageSnapshotGB: null,
  metadata: JSON.stringify({ trafficGB: allocatedGB, creationReconciliation: {
    version: 1, reason, allocatedGB, verifiedUsageGB, forfeitedGB: allocatedGB, refundedGB: 0,
  } }),
});
function ledger(rows) {
  const db = { operationJournal: { findMany: async ({ where }) => rows.filter(row =>
    row.accountingCommitted === where.accountingCommitted &&
    (where.resellerId === undefined || row.resellerId === where.resellerId) &&
    (typeof where.type === 'string' ? row.type === where.type : where.type.in.includes(row.type)),
  ) } };
  return compile('src/lib/deletion-refund-ledger.ts', {
    './db': { db }, './deletion-refund': refund,
  });
}
test('administrator closed an expired and uncertain creation without crediting its reservation or inflating measured consumption', async () => {
  const deleted = { type: 'DELETE', resellerId: 'rep', accountingCommitted: true,
    metadata: JSON.stringify({ deletionSettlement: refund.deletionSettlement(
      refund.deletionRefundPolicy([1], 2), 20, 10) }) };
  const expired = reviewed(40, 'expired-untracked', 0);
  const uncertain = reviewed(100, 'unverified-historical', null);
  const pending = { ...reviewed(60, 'unverified-historical', null), accountingCommitted: false, reservedGB: 60, status: 'NEEDS_REPAIR' };
  const other = { ...reviewed(5, 'expired-untracked', 0), resellerId: 'other' };
  const rows = [deleted, expired, uncertain, pending, other];
  assert.equal(await ledger(rows).getForfeitedGB('rep'), 150);
  assert.equal(await ledger(rows).getForfeitedGB('other'), 5);
  assert.equal(1000 - 400 - 50 - 140 - 10, 1000 - 400 - 50 - 150);
});
test('malformed or still-active reconciliation cannot silently release a financial hold', async () => {
  const good = reviewed(40, 'expired-untracked', 0);
  const data = JSON.parse(good.metadata);
  for (const patch of [
    { status: 'NEEDS_REPAIR' }, { reservedGB: 40 }, { userId: 'linked' }, { usageSnapshotGB: 5 },
    { metadata: JSON.stringify({ ...data, creationReconciliation: { ...data.creationReconciliation, refundedGB: 1 } }) },
    { metadata: JSON.stringify({ ...data, creationReconciliation: { ...data.creationReconciliation, forfeitedGB: 1 } }) },
    { metadata: JSON.stringify({ ...data, creationReconciliation: { ...data.creationReconciliation, verifiedUsageGB: null } }) },
  ]) await assert.rejects(ledger([{ ...good, ...patch }]).getForfeitedGB('rep'));
});
