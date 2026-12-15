export type BillingCycle = 'MONTHLY' | 'ANNUAL';

export const renewalNotice = {
  enabled: 'Se activó la renovación automática para tu plan.',
  disabled: 'Se desactivó la renovación automática para tu plan.',
} as const;

export function isBillingCycle(value: unknown): value is BillingCycle {
  return value === 'MONTHLY' || value === 'ANNUAL';
}

export function billingServicePeriod(startDay: string, cycle: BillingCycle) {
  const start = new Date(startDay + 'T00:00:00Z');
  const next = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + (cycle === 'ANNUAL' ? 12 : 1), 1));
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(start.getUTCDate(), lastDay));
  const end = new Date(next);
  end.setUTCDate(end.getUTCDate() - 1);
  return { start, end, next };
}

export function billingVatBasisPoints(configured: string | undefined, sandbox: boolean) {
  const basisPoints = Number(configured?.trim() || (sandbox ? 1900 : 0));
  return Number.isInteger(basisPoints) && basisPoints > 0 && basisPoints <= 10_000 ? basisPoints : null;
}

export function billingTaxBreakdown(total: number, basisPoints: number | null) {
  if (basisPoints === null) return null;
  const net = Math.round(total * 10_000 / (10_000 + basisPoints));
  return { net, tax: total - net };
}

export function formatBillingVatRate(basisPoints: number) {
  return new Intl.NumberFormat('es-CL', { style: 'percent', maximumFractionDigits: 2 }).format(basisPoints / 10_000);
}

export function formatClp(amount: number) {
  return new Intl.NumberFormat('es-CL', {
    style: 'currency',
    currency: 'CLP',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatBillingDate(date: Date | string | null) {
  if (!date) return 'Por confirmar';
  return new Intl.DateTimeFormat('es-CL', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(date));
}

export function formatBillingMonth(date: Date) {
  const value = new Intl.DateTimeFormat('es-CL', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
  return value.charAt(0).toLocaleUpperCase('es-CL') + value.slice(1);
}

export function billingPaymentMethod(method: string | null) {
  if (!method?.trim()) return 'Flow';
  if (method === 'MANUAL_TRANSFER') return 'Transferencia directa';
  if (method === 'OUTSIDE_FLOW') return 'Pago directo';
  if (/transfer|khipu|etpay/i.test(method)) return 'Transferencia bancaria';
  if (/webpay|tarjeta|visa|mastercard|oneclick/i.test(method)) return 'Tarjeta vía Flow';
  return method.trim();
}

export function subscriptionLabel(subscription: {
  paidUntil: Date | null;
  closedAt: Date | null;
  cancelAtPeriodEnd: boolean;
  startedOn?: Date | null;
  commercialTerms?: string | null;
} | null, now = new Date()) {
  if (!subscription) return 'Sin suscripción';
  if (!subscription.closedAt && subscription.commercialTerms === 'SCHOLARSHIP' &&
      subscription.startedOn && subscription.startedOn.toISOString().slice(0, 10) <= billingToday(now)) return 'Activa';
  if (subscription.paidUntil && subscription.paidUntil.toISOString().slice(0, 10) >= billingToday(now)) {
    return subscription.cancelAtPeriodEnd || subscription.closedAt ? 'Finaliza al vencer' : 'Activa';
  }
  if (subscription.closedAt) return 'Cancelada';
  return subscription.paidUntil ? 'Pendiente de renovación' : 'Pendiente de pago';
}

export function canReplaceExpiredSubscription(subscription: {
  paidUntil: Date | null;
  closedAt: Date | null;
  cancelAtPeriodEnd: boolean;
  autoRenew: boolean;
  registerToken: string | null;
  nextFlowPlanId: string | null;
  nextCommercialTerms: string | null;
  providerReplacementPending: boolean;
}, day = billingToday()) {
  return Boolean(!subscription.closedAt && subscription.paidUntil &&
    subscription.paidUntil.toISOString().slice(0, 10) < day && !subscription.cancelAtPeriodEnd &&
    !subscription.autoRenew && !subscription.registerToken && !subscription.nextFlowPlanId &&
    !subscription.nextCommercialTerms && !subscription.providerReplacementPending);
}

export const additionalCardNotice = 'Se agregó el método de pago.';

export function isBillingOverdue(subscription: { closedAt: Date | null; paidUntil: Date | null; amount: number },
  pendingDue: Date | null, today: Date) {
  return !subscription.closedAt && Boolean(
    (subscription.amount > 0 && subscription.paidUntil && subscription.paidUntil < today) ||
    (pendingDue && pendingDue < today),
  );
}

export function invoiceLabel(status: string, dueDate: Date, now = new Date()) {
  if (status === 'PAID') return 'Pagada';
  if (status === 'WAIVED') return 'Condonada';
  if (status === 'CANCELED') return 'Anulada';
  return dueDate.toISOString().slice(0, 10) < billingToday(now) ? 'Vencida' : 'Pendiente';
}

export function billingToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

export function invoiceTone(status: string) {
  if (status === 'PAID') return 'bg-emerald-50 text-emerald-700 ring-emerald-200';
  if (status === 'WAIVED') return 'bg-blue-50 text-blue-800 ring-blue-200';
  if (status === 'CANCELED') return 'bg-slate-100 text-slate-600 ring-slate-200';
  return 'bg-amber-50 text-amber-800 ring-amber-200';
}
