import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { refreshSubscription, sendPendingReceipts } from '@/lib/billing';
import { sendPendingBillingNotices } from '@/lib/billing-notices';
import { getFlowEnvironment } from '@/lib/flow';
import { verifyCheckoutWithFlow } from '@/lib/billing-checkout';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const secret = process.env.FLOW_SYNC_SECRET?.trim();
  if (!secret || secret.length < 32) return NextResponse.json({ error: 'sync_not_configured' }, { status: 503 });
  const received = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + secret);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  // Flow genera las mensualidades y realiza los cargos. Esta conciliación
  // recupera estados pendientes o avisos perdidos, sin iniciar nuevos contratos.
  const environment = getFlowEnvironment();
  const [subscriptions, checkouts] = await Promise.all([
    prisma.billingSubscription.findMany({
    where: { environment, OR: [{ flowSubscriptionId: { not: null } }, { providerStartDate: { not: null }, closedAt: null }],
      AND: [{ OR: [{ closedAt: null }, { lastSyncedAt: { lt: new Date(Date.now() - 24 * 60 * 60_000) } }] }],
    },
    orderBy: [{ lastSyncedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
    take: 20, select: { id: true },
    }),
    prisma.billingCheckout.findMany({ where: { environment, OR: [
      { status: 'OPEN', OR: [{ flowOrder: { not: null } }, { expiresAt: { lt: new Date(Date.now() - 120_000) } }] },
      { status: { in: ['EXPIRED', 'REJECTED'] }, flowOrder: { not: null }, createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60_000) } },
    ] }, orderBy: [{ checkedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }], take: 12, select: { id: true } }),
  ]);
  let updated = 0;
  for (const subscription of subscriptions) {
    try {
      await refreshSubscription(subscription.id);
      updated++;
    } catch {
      // Un error de un contrato no impide conciliar los demás. La siguiente
      // ejecución reintenta primero los que llevan más tiempo sin consultar.
    }
  }
  for (const checkout of checkouts) {
    try {
      await verifyCheckoutWithFlow(checkout.id);
      updated++;
    } catch {
      await prisma.billingCheckout.updateMany({ where: { id: checkout.id }, data: { checkedAt: new Date() } });
    }
  }
  await Promise.all([sendPendingReceipts(), sendPendingBillingNotices()]);
  const checked = subscriptions.length + checkouts.length;
  return NextResponse.json({ checked, updated }, {
    status: updated < checked ? 503 : 200, headers: { 'Cache-Control': 'no-store' },
  });
}
