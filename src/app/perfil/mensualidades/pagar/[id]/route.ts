import { notFound } from 'next/navigation';
import { NextResponse } from 'next/server';
import { requireActiveUser } from '@/lib/authz';
import { refreshSubscription } from '@/lib/billing';
import { checkoutResultPath } from '@/lib/billing-checkout';
import { prisma } from '@/lib/prisma';
import { getFlowEnvironment, safeFlowCheckout } from '@/lib/flow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const user = await requireActiveUser('/perfil/mensualidades/pagar/' + encodeURIComponent(id));
  const loadInvoice = () => prisma.billingInvoice.findFirst({
    where: { id, environment: getFlowEnvironment(), isObligation: true, subscription: { userId: user.id, closedAt: null } },
    select: { subscriptionId: true, status: true, checkoutUrl: true, adminAdjustmentKind: true, subscription: { select: {
      autoRenew: true,
      replacementCheckouts: { where: { environment: getFlowEnvironment(), status: 'OPEN' }, select: { id: true }, take: 1 },
    } } },
  });
  let invoice = await loadInvoice();
  if (!invoice) notFound();

  function returnWithError(message: string) {
    return new NextResponse(null, {
      status: 303,
      headers: { ...headers, Location: '/perfil/mensualidades?error=' + encodeURIComponent(message) },
    });
  }

  if (invoice.status === 'PENDING' && !invoice.checkoutUrl && !invoice.adminAdjustmentKind && !invoice.subscription.autoRenew) {
    try {
      await refreshSubscription(invoice.subscriptionId);
      invoice = await loadInvoice();
    } catch {
      return returnWithError('No pudimos abrir el pago. Inténtalo nuevamente.');
    }
    if (!invoice) notFound();
  }

  if (invoice.status === 'PAID') return returnWithError('Esta mensualidad ya está pagada.');
  if (invoice.adminAdjustmentKind && invoice.status === 'PENDING') return returnWithError('Esta mensualidad está en revisión.');
  if (invoice.subscription.autoRenew) return returnWithError('Esta mensualidad tiene un cobro automático programado.');
  if (invoice.status !== 'PENDING') return returnWithError('Esta mensualidad no está disponible para pagar.');
  const replacement = invoice.subscription.replacementCheckouts?.[0];
  if (replacement) return new NextResponse(null, { status: 303, headers: { ...headers, Location: checkoutResultPath(replacement.id) } });
  if (!invoice.checkoutUrl) return returnWithError('Estamos preparando el pago. Inténtalo nuevamente en unos segundos.');

  try {
    return NextResponse.redirect(safeFlowCheckout(invoice.checkoutUrl), { status: 303, headers });
  } catch {
    return returnWithError('Por ahora no se puede abrir el pago. Actualiza el estado e inténtalo nuevamente.');
  }
}
