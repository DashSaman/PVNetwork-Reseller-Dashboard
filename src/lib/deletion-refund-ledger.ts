import { db } from './db';
import { readCreationReconciliationSettlement, readDeletionSettlement } from './deletion-refund';

/** The existing backup already includes the durable operation journal. Keep
 * forfeited unused allocation distinct from measured network consumption. */
export async function getForfeitedGBByReseller(resellerId?: string): Promise<Map<string, number>> {
  const rows = await db.operationJournal.findMany({
    where: { ...(resellerId === undefined ? {} : { resellerId }), type: { in: ['DELETE', 'CREATE'] }, accountingCommitted: true },
    select: { resellerId: true, metadata: true, type: true, status: true, userId: true, reservedGB: true, usageSnapshotGB: true },
  });
  const totals = new Map<string, number>();
  for (const row of rows) {
    const settlement = row.type === 'DELETE' ? readDeletionSettlement(row.metadata) : readCreationReconciliationSettlement(row.metadata);
    if (!settlement) continue;
    if (row.type === 'CREATE' && (row.status !== 'CANCELLED' || row.userId !== null || row.reservedGB !== 0 || row.usageSnapshotGB !== null)) {
      throw new Error('Invalid closed creation accounting state');
    }
    totals.set(row.resellerId, (totals.get(row.resellerId) || 0) + settlement.forfeitedGB);
  }
  return totals;
}

export async function getForfeitedGB(resellerId: string): Promise<number> {
  return (await getForfeitedGBByReseller(resellerId)).get(resellerId) || 0;
}
