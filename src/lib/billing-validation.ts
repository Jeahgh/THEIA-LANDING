import { BillingError, type FlowInvoice, type FlowPayment } from '@/lib/flow';

export function flowDate(value: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?: |T|$)/.test(value)) {
    throw new BillingError('Flow devolvió un período inválido.');
  }
  const day = value.slice(0, 10);
  const parsed = new Date(day + 'T00:00:00.000Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) {
    throw new BillingError('Flow devolvió una fecha inválida.');
  }
  return parsed;
}

export function flowPaymentDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!match) return flowDate(value);
  const parts = match.slice(1).map(Number);
  const wallTime = Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3], parts[4], parts[5]);
  let instant = wallTime;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    const local = Object.fromEntries(formatter.formatToParts(instant).map((part) => [part.type, part.value]));
    const represented = Date.UTC(Number(local.year), Number(local.month) - 1, Number(local.day),
      Number(local.hour), Number(local.minute), Number(local.second));
    instant = wallTime - (represented - instant);
  }
  return new Date(instant);
}

export function verifyFlowInvoicePeriod(
  invoice: FlowInvoice,
  subscription: { flowSubscriptionId: string | null; flowCustomerId: string | null },
) {
  if (!Number.isSafeInteger(invoice.id) || invoice.id <= 0 ||
      invoice.subscriptionId !== subscription.flowSubscriptionId ||
      invoice.customerId !== subscription.flowCustomerId ||
      invoice.currency !== 'CLP' || !Number.isSafeInteger(Number(invoice.amount)) || Number(invoice.amount) < 1 ||
      ![0, 1, 2].includes(invoice.status)) {
    throw new BillingError('La mensualidad recibida de Flow no coincide con la suscripción.');
  }
  const periodStart = flowDate(invoice.period_start);
  const periodEnd = flowDate(invoice.period_end);
  if (periodEnd < periodStart) throw new BillingError('El período de Flow no es válido.');
  return { periodStart, periodEnd, dueDate: flowDate(invoice.due_date) };
}

export function verifyFlowInvoice(invoice: FlowInvoice, subscription: Parameters<typeof verifyFlowInvoicePeriod>[1]) {
  const dates = verifyFlowInvoicePeriod(invoice, subscription);
  if (invoice.status === 1) {
    const payment = invoice.payment;
    if (isOutsidePayment(invoice)) {
      flowDate(invoice.outsidePayment.date);
    } else if (!payment || payment.status !== 2 || !Number.isSafeInteger(payment.flowOrder) || payment.flowOrder <= 0 ||
        Number(payment.amount) !== Number(invoice.amount) || payment.currency !== 'CLP' ||
        Number(payment.paymentData?.amount) !== Number(invoice.amount) || payment.paymentData?.currency !== 'CLP') {
      throw new BillingError('Flow todavía no ha confirmado un pago válido para esta mensualidad.');
    }
  }
  return dates;
}

export function isOutsidePayment(invoice: FlowInvoice): invoice is FlowInvoice & { outsidePayment: NonNullable<FlowInvoice['outsidePayment']> } {
  return invoice.status === 1 && invoice.payment?.status !== 2 && Boolean(invoice.outsidePayment?.date);
}

export function paymentMatchesInvoice(payment: FlowPayment, invoice: FlowInvoice) {
  return payment.flowOrder === invoice.payment?.flowOrder &&
    payment.commerceOrder === invoice.payment?.commerceOrder &&
    payment.status === invoice.payment?.status &&
    Number(payment.amount) === Number(invoice.amount) && payment.currency === invoice.currency &&
    (payment.status !== 2 || invoice.status === 1);
}
