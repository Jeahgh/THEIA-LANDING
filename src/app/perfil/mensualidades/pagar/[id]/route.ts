import { NextResponse } from 'next/server';
import { signOut } from '@/auth';
import { requireActiveUser } from '@/lib/authz';
import { refreshSubscription } from '@/lib/billing';
import { checkoutResultPath } from '@/lib/billing-checkout';
import { isCurrentPaymentLink, isPaymentLinkToken } from '@/lib/billing-payment-link';
import { prisma } from '@/lib/prisma';
import { getFlowEnvironment, safeFlowCheckout } from '@/lib/flow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
const monthlyPath = '/perfil/mensualidades';
const expiredLink = 'Este enlace venció o el cobro fue actualizado.';

function redirectTo(location: string) {
  return new NextResponse(null, { status: 303, headers: { ...headers, Location: location } });
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const tokens = new URL(request.url).searchParams.getAll('enlace');
  const [token] = tokens;
  const monthlyError = (message: string) => redirectTo(monthlyPath + '?' + new URLSearchParams({ error: message }));
  if (tokens.length && (tokens.length !== 1 || !isPaymentLinkToken(token))) return monthlyError(expiredLink);

  const path = `${monthlyPath}/pagar/${encodeURIComponent(id)}`;
  const callbackUrl = token ? path + '?enlace=' + encodeURIComponent(token) : path;
  const paymentUnavailable = 'El pago en línea no está disponible en este momento.';
  const missingInvoice = token ? expiredLink : 'Este cobro no está disponible.';
  const user = await requireActiveUser(callbackUrl);
  const environment = getFlowEnvironment();
  const loadInvoice = () => prisma.billingInvoice.findFirst({
    where: { id, environment, isObligation: true },
    select: { id: true, amount: true, currency: true, subscriptionId: true, status: true,
      checkoutUrl: true, adminAdjustmentKind: true, subscription: { select: {
        userId: true, closedAt: true, autoRenew: true, providerEndedAt: true,
        replacementCheckouts: { where: { environment, status: 'OPEN' }, select: { id: true }, take: 1 },
      } },
    },
  });
  let invoice = await loadInvoice();
  if (!invoice) return monthlyError(missingInvoice);
  const ownerId = invoice.subscription.userId;
  if (token && (ownerId !== user.id || invoice.status !== 'PAID') &&
      !isCurrentPaymentLink(token, invoice, ownerId, environment)) return monthlyError(expiredLink);
  if (ownerId !== user.id) {
    const loginPath = '/login?' + new URLSearchParams({ callbackUrl });
    // A top-level navigation can keep its destination without retaining user activation after a redirect.
    if (request.method === 'GET' && request.headers.get('sec-fetch-mode') === 'navigate' &&
        request.headers.get('sec-fetch-dest') === 'document' &&
        !request.headers.has('sec-purpose') && !request.headers.has('purpose')) {
      await signOut({ redirect: false, redirectTo: loginPath });
    }
    return redirectTo(loginPath);
  }

  if (invoice.status !== 'PAID' && invoice.subscription.closedAt) return monthlyError(missingInvoice);
  if (invoice.status === 'PENDING' && !invoice.checkoutUrl && !invoice.adminAdjustmentKind && !invoice.subscription.autoRenew && !invoice.subscription.providerEndedAt) {
    try {
      await refreshSubscription(invoice.subscriptionId);
      invoice = await loadInvoice();
    } catch (error) {
      console.warn('[billing] No se pudo preparar el pago en Flow.', { reason: error instanceof Error ? error.name : 'unknown' });
      return monthlyError(paymentUnavailable);
    }
    if (!invoice || invoice.subscription.userId !== user.id) return monthlyError(missingInvoice);
    if (invoice.status !== 'PAID') {
      if (invoice.subscription.closedAt) return monthlyError(missingInvoice);
      if (token && !isCurrentPaymentLink(token, invoice, user.id, environment)) return monthlyError(expiredLink);
    }
  }

  if (invoice.status === 'PAID') return redirectTo(monthlyPath + '?' + new URLSearchParams({ notice: 'Esta mensualidad ya está pagada.' }) + '#historial');
  if (invoice.adminAdjustmentKind && invoice.status === 'PENDING') return monthlyError('Esta mensualidad está en revisión.');
  if (invoice.subscription.autoRenew) return monthlyError('Esta mensualidad tiene un cobro automático programado.');
  if (invoice.status !== 'PENDING' || invoice.subscription.providerEndedAt) return monthlyError('Esta mensualidad no está disponible para pagar.');
  const replacement = invoice.subscription.replacementCheckouts?.[0];
  if (replacement && token) return monthlyError('Tienes otra contratación en curso. Revisa los pagos vigentes en Mis mensualidades.');
  if (replacement) return redirectTo(checkoutResultPath(replacement.id));
  if (!invoice.checkoutUrl) return monthlyError('El cobro todavía está pendiente de preparación.');

  try {
    return NextResponse.redirect(safeFlowCheckout(invoice.checkoutUrl), { status: 303, headers });
  } catch {
    console.warn('[billing] Se rechazó un enlace de pago de Flow inválido.');
    return monthlyError(paymentUnavailable);
  }
}
