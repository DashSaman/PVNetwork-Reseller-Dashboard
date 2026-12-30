import { db } from '@/lib/db';
import { buildSubLink } from '@/lib/panel-manager';
import { creationMetadata } from '@/lib/queued-create';
import { requireReseller } from '@/lib/session';

const headers = { 'Cache-Control': 'private, no-store' };

function unavailable() {
  return Response.json({ error: 'لینک این سابقه در دسترس نیست' }, { status: 404, headers });
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireReseller();
  if (!session) return Response.json({ error: 'دسترسی غیرمجاز' }, { status: 401, headers });
  const { id } = await params;
  const operation = await db.operationJournal.findFirst({
    where: { id, resellerId: session.uid, status: 'SUCCESS', type: { in: ['CREATE', 'DELETE'] } },
    select: { userId: true, email: true, type: true, metadata: true, accountingCommitted: true, createdAt: true },
  });
  if (!operation?.userId) return unavailable();
  const { userId, email } = operation;
  const [customer, reseller] = await Promise.all([
    db.resellerUser.findUnique({ where: { id: userId }, select: { resellerId: true, email: true, subId: true, panelId: true } }),
    db.reseller.findUnique({ where: { id: session.uid }, select: { allowWhitelabel: true, customDomain: true, domainVerified: true, verifyToken: true } }),
  ]);
  if (!reseller) return unavailable();

  if (customer) {
    if (customer.resellerId !== session.uid || customer.email !== email || !customer.subId) return unavailable();
    const subLink = await buildSubLink(customer.subId, reseller, customer.panelId);
    return subLink ? Response.json({ subLink, archived: false }, { headers }) : unavailable();
  }

  const lifecycle = { resellerId: session.uid, userId, email, status: 'SUCCESS' };
  const deletion = operation.type === 'DELETE' && operation.accountingCommitted ? operation
    : await db.operationJournal.findFirst({
      where: { ...lifecycle, type: 'DELETE', accountingCommitted: true, createdAt: { gte: operation.createdAt } },
      select: { createdAt: true },
    });
  if (!deletion) return unavailable();

  const creation = operation.type === 'CREATE' ? operation : await db.operationJournal.findFirst({
    where: { ...lifecycle, type: 'CREATE', createdAt: { lte: deletion.createdAt } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { metadata: true },
  });
  const saved = creationMetadata(creation?.metadata ?? null);
  if (!saved || saved.email && saved.email !== email || !/^[a-zA-Z0-9_-]{1,32}$/.test(saved.subId)) return unavailable();
  if (await db.resellerUser.findUnique({ where: { subId: saved.subId }, select: { id: true } })) return unavailable();
  const subLink = await buildSubLink(saved.subId, reseller, saved.refs[0].panelId);
  return subLink ? Response.json({ subLink, archived: true }, { headers }) : unavailable();
}
