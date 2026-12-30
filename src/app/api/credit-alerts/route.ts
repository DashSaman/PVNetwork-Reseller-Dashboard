import { NextResponse } from 'next/server';
import { getSession } from '@/lib/session';
import { db } from '@/lib/db';
import { adminManagedResellers } from '@/lib/reseller-ownership';
import { billingKey, parseMeter } from '@/lib/usage-billing';
import { creditWarning, creditText } from '@/lib/credit-alerts';

export async function GET() {
  const session = await getSession();
  if (!session || !['ADMIN','RESELLER'].includes(session.role)) return NextResponse.json({}, { status: 401 });
  const excluded = await adminManagedResellers();
  const owners = await db.reseller.findMany({
    where: { active: true, trafficPoolGB: { gt: 0 }, id: session.role === 'ADMIN' ? { notIn: [...excluded.keys()] } : session.uid },
    select: { id: true, username: true, trafficPoolGB: true, consumedGB: true },
  });
  const readings = new Map((await db.setting.findMany({ where: { key: { in: owners.map(o => billingKey(o.id)) } } }))
    .map(row => [row.key, parseMeter(row.value)]));
  const warnings = owners.flatMap(owner => {
    if (excluded.has(owner.id)) return [];
    const alert = creditWarning(owner.trafficPoolGB, owner.consumedGB, readings.get(billingKey(owner.id)));
    return alert && alert.remaining > 0 ? [{ ...alert, username: owner.username, text: creditText(owner.username, alert) }] : [];
  });
  return NextResponse.json({ warnings: warnings.sort((a,b) => a.level - b.level) }, { headers: { 'Cache-Control': 'private, no-store' } });
}
