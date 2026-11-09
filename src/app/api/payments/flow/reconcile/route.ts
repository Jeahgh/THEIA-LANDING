import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { refreshSubscription } from '@/lib/billing';
import { getFlowEnvironment } from '@/lib/flow';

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
  const subscriptions = await prisma.billingSubscription.findMany({
    where: { environment: getFlowEnvironment(), flowSubscriptionId: { not: null },
      OR: [{ closedAt: null }, { lastSyncedAt: { lt: new Date(Date.now() - 24 * 60 * 60_000) } }],
    },
    orderBy: [{ lastSyncedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
    take: 20, select: { id: true },
  });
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
  return NextResponse.json({ checked: subscriptions.length, updated }, {
    status: updated < subscriptions.length ? 503 : 200, headers: { 'Cache-Control': 'no-store' },
  });
}
