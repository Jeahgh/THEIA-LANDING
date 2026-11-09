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

export function subscriptionLabel(subscription: {
  paidUntil: Date | null;
  closedAt: Date | null;
  cancelAtPeriodEnd: boolean;
} | null, now = new Date()) {
  if (!subscription) return 'Sin suscripción';
  if (subscription.paidUntil && subscription.paidUntil.toISOString().slice(0, 10) >= billingToday(now)) {
    return subscription.cancelAtPeriodEnd || subscription.closedAt ? 'Finaliza al vencer' : 'Activa';
  }
  if (subscription.closedAt) return 'Cancelada';
  return subscription.paidUntil ? 'Pendiente de renovación' : 'Pendiente de pago';
}

export function invoiceLabel(status: string, dueDate: Date, now = new Date()) {
  if (status === 'PAID') return 'Pagada';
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
  if (status === 'CANCELED') return 'bg-slate-100 text-slate-600 ring-slate-200';
  return 'bg-amber-50 text-amber-800 ring-amber-200';
}
