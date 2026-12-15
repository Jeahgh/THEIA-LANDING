import type { BillingCheckout, BillingSubscription, Prisma } from '@/generated/prisma';
import { cancelSubscription, readPurchasablePlan, sendPendingReceipts } from '@/lib/billing';
import { lockBillingAccount } from '@/lib/billing-account-lock';
import { billingServicePeriod, billingToday, canReplaceExpiredSubscription, type BillingCycle } from '@/lib/billing-format';
import { flowPaymentDate, verifyFlowInvoice } from '@/lib/billing-validation';
import { assertFlowCallbacksReachable, BillingError, FlowApiError, flowRequest, getFlowCallbackOrigin, getFlowConfiguration, getFlowEnvironment, safeFlowCheckout, type FlowCustomer, type FlowInvoice, type FlowPayment, type FlowSubscription } from '@/lib/flow';
import { prisma } from '@/lib/prisma';

const orderTimeout = 600;
const paymentGrace = 120_000;
const paymentBase = '/perfil/mensualidades/resultado/';

export function checkoutResultPath(id: string) {
  return paymentBase + id;
}

export function checkoutServicePeriod(startDay: string, cycle: BillingCycle) {
  return billingServicePeriod(startDay, cycle);
}

async function inspectReplacement(tx: Prisma.TransactionClient, subscription: BillingSubscription, serviceDay: string) {
  const scope = { subscriptionId: subscription.id, environment: subscription.environment };
  const unresolved = await tx.billingInvoice.findFirst({ where: {
    ...scope, status: 'PENDING', isObligation: true,
    OR: [{ periodEnd: { lt: new Date(serviceDay + 'T00:00:00Z') } }, { adminAdjustmentKind: { not: null } }],
  }, select: { id: true } });
  if (unresolved) return null;
  if (!subscription.flowSubscriptionId) return subscription.flowCustomerId ? null : { remote: null, unpaid: [] };
  const [remote, customer] = await Promise.all([
    flowRequest<FlowSubscription>('subscription/get', { subscriptionId: subscription.flowSubscriptionId }),
    flowRequest<FlowCustomer>('customer/get', { customerId: subscription.flowCustomerId! }),
  ]);
  if (remote.subscriptionId !== subscription.flowSubscriptionId || remote.customerId !== subscription.flowCustomerId ||
      remote.planId !== subscription.flowPlanId || customer.customerId !== subscription.flowCustomerId ||
      ![0, 1, 2, 4].includes(remote.status) || !Array.isArray(remote.invoices)) {
    throw new BillingError('Flow no confirmó el contrato que se pretende cambiar.');
  }
  if (remote.status !== 4 && (customer.pay_mode !== 'manual' || remote.cancel_at_period_end || remote.new_plan_scheduled_change_date)) return null;
  const finalized = await tx.billingInvoice.findMany({
    where: { ...scope, status: { in: ['PAID', 'WAIVED'] } }, select: { flowInvoiceId: true },
  });
  const known = new Set(finalized.map(({ flowInvoiceId }) => flowInvoiceId));
  const unpaid = await Promise.all(remote.invoices.filter(({ status }) => status === 0).map(async ({ id }) => {
    const invoice = await flowRequest<FlowInvoice>('invoice/get', { invoiceId: id });
    if (invoice.id !== id) throw new BillingError('Flow devolvió un cobro distinto.');
    verifyFlowInvoice(invoice, subscription);
    return invoice;
  }));
  const unappliedPayment = remote.invoices.some(({ id, status }) => status === 1 && !known.has(id));
  if (unappliedPayment || unpaid.some((invoice) => invoice.status === 1 || invoice.payment?.pending_info ||
      (invoice.status === 0 && invoice.period_end.slice(0, 10) < serviceDay))) return null;
  return { remote, unpaid: unpaid.filter(({ status }) => status === 0) };
}

async function lockReplacement(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM "BillingSubscription" WHERE id = ${id} FOR UPDATE`;
  const subscription = await tx.billingSubscription.findUniqueOrThrow({ where: { id } });
  if (subscription.lockedUntil && subscription.lockedUntil > new Date()) {
    throw new BillingError('El plan anterior se está actualizando. Inténtalo nuevamente en unos segundos.');
  }
  return subscription;
}

export async function beginBillingCheckout(user: { id: string; email: string | null }, planId: string, amount: number, cycle: BillingCycle) {
  if (!user.email) throw new BillingError('Completa el correo de tu cuenta antes de pagar.');
  const config = getFlowConfiguration();
  const plan = await readPurchasablePlan(planId, amount, cycle);
  const scope = { userId: user.id, environment: config.environment };
  const legacy = await prisma.billingSubscription.findFirst({ where: { ...scope, closedAt: null }, select: { id: true, paidUntil: true, startedOn: true } });
  if (legacy && !legacy.paidUntil && !legacy.startedOn) await cancelSubscription(legacy.id, true);
  const open = await prisma.billingCheckout.findFirst({ where: { ...scope, status: 'OPEN' } });
  if (open?.flowOrder) {
    try {
      const checked = await verifyCheckoutWithFlow(open.id);
      if (checked?.status === 'PAID' || checked?.status === 'REVIEW') return checkoutResultPath(open.id);
    } catch {
      return checkoutResultPath(open.id);
    }
  }

  let callbackOrigin: string;
  try {
    callbackOrigin = await getFlowCallbackOrigin(config);
    await assertFlowCallbacksReachable(callbackOrigin, 'checkout');
  } catch (error) {
    if (open) return checkoutResultPath(open.id);
    throw error;
  }
  const reserved = await prisma.$transaction(async (tx) => {
    await lockBillingAccount(tx, user.id, config.environment);
    const active = await tx.billingSubscription.findFirst({ where: { ...scope, OR: [
      { closedAt: null }, { paidUntil: { gte: new Date(billingToday() + 'T00:00:00Z') } },
    ] } });
    const replacement = active && canReplaceExpiredSubscription(active) &&
      (active.planId !== plan.id || active.billingCycle !== cycle || active.providerEndedAt);
    if (active && !replacement) {
      const paid = await tx.billingCheckout.findFirst({ where: {
        ...scope, subscriptionId: active.id, status: 'PAID', planId: plan.id, billingCycle: cycle, amount,
      } });
      if (paid) return { checkout: paid, create: false, reusable: false };
      throw new BillingError('Ya tienes un plan asociado. Revisa Mis mensualidades para gestionarlo.');
    }
    const review = await tx.billingCheckout.findFirst({ where: { ...scope, status: 'REVIEW', reviewedAt: null } });
    if (review) return { checkout: review, create: false, reusable: false };
    const legacyReview = await tx.billingInvoice.findFirst({ where: { environment: config.environment, status: 'PAID', reviewReason: { not: null }, reviewedAt: null, subscription: { userId: user.id } } });
    if (legacyReview) throw new BillingError('Hay un pago en revisión. Consulta con el club antes de volver a pagar.');

    const current = await tx.billingCheckout.findFirst({ where: { ...scope, status: 'OPEN' } });
    const now = new Date();
    if (current) {
      // Nunca se entregó un enlace para una orden sin respuesta registrada.
      if (!current.flowOrder && now.getTime() > current.expiresAt.getTime() + paymentGrace) {
        await tx.billingCheckout.update({ where: { id: current.id }, data: { status: 'EXPIRED' } });
      } else {
        const reusable = current.planId === plan.id && current.billingCycle === cycle && current.amount === amount && current.expiresAt > now &&
          (current.replacesSubscriptionId ?? null) === (replacement ? active.id : null);
        return { checkout: current, create: false, reusable };
      }
    }
    if (replacement) {
      const previous = await lockReplacement(tx, active.id);
      if (!canReplaceExpiredSubscription(previous) || !await inspectReplacement(tx, previous, billingToday())) {
        throw new BillingError('Hay un cobro anterior pendiente de revisar. Consulta Mis mensualidades antes de cambiar de plan.');
      }
    }
    const checkout = await tx.billingCheckout.create({ data: {
      ...scope, planId: plan.id, planName: plan.name, billingCycle: cycle, amount,
      expiresAt: new Date(now.getTime() + orderTimeout * 1000), termsAcceptedAt: now,
      ...(replacement && { replacesSubscriptionId: active.id }),
    } });
    return { checkout, create: true, reusable: true };
  }, { timeout: 35_000 });

  const checkout = reserved.checkout;
  const result = checkoutResultPath(checkout.id);
  if (!reserved.create) return reserved.reusable && checkout.checkoutUrl ? safeFlowCheckout(checkout.checkoutUrl) : result;

  // La reserva ya está confirmada localmente. Otra pestaña nunca creará otra orden mientras esté abierta.
  const providerUrl = `${callbackOrigin}/api/payments/flow/checkout/${checkout.id}`;
  const response = await flowRequest<{ flowOrder: number; url: string; token: string }>('payment/create', {
    commerceOrder: checkout.id, subject: plan.name + (cycle === 'ANNUAL' ? ' · Plan anual' : ' · Plan mensual'),
    currency: 'CLP', amount, email: user.email,
    urlConfirmation: providerUrl + '/confirm', urlReturn: providerUrl + '/return', timeout: orderTimeout, checkout_timeout: 180,
  }, 'POST').catch(async (error: unknown) => {
    // Flow puede rechazar la solicitud antes de emitir una orden. Una respuesta perdida conserva la reserva.
    if (error instanceof FlowApiError && error.status === 400) {
      try {
        await verifyCheckoutWithFlow(checkout.id);
      } catch (lookupError) {
        if (lookupError instanceof FlowApiError && lookupError.providerCode === 1700) {
          await prisma.billingCheckout.updateMany({ where: { id: checkout.id, status: 'OPEN', flowOrder: null },
            data: { status: 'REJECTED', checkedAt: new Date() } });
        }
      }
    }
    return null;
  });
  if (!response || !Number.isSafeInteger(response.flowOrder) || response.flowOrder <= 0 || !/^[\w-]{10,250}$/.test(response.token)) return result;

  const url = new URL(safeFlowCheckout(response.url));
  url.searchParams.set('token', response.token);
  const updated = await prisma.billingCheckout.updateMany({ where: { id: checkout.id, status: 'OPEN' }, data: {
    flowOrder: String(response.flowOrder), checkoutUrl: url.toString(), expiresAt: new Date(Date.now() + orderTimeout * 1000),
  } });
  return updated.count ? url.toString() : result;
}

export async function verifyCheckoutWithFlow(id: string, token?: string) {
  const environment = getFlowEnvironment();
  const checkout = await prisma.billingCheckout.findFirst({ where: { id, environment } });
  if (!checkout) return null;
  if (!token && (checkout.status === 'PAID' || checkout.status === 'REVIEW')) return checkout;
  const payment = await (token ? flowRequest<FlowPayment>('payment/getStatus', { token }) :
    flowRequest<FlowPayment>('payment/getStatusByCommerceId', { commerceId: id })).catch(async (error: unknown) => {
    if (token || checkout.flowOrder || checkout.status !== 'OPEN' ||
        !(error instanceof FlowApiError) || error.providerCode !== 1700 || Date.now() <= checkout.expiresAt.getTime() + paymentGrace) throw error;
    await prisma.billingCheckout.updateMany({ where: { id, status: 'OPEN', flowOrder: null }, data: { status: 'EXPIRED', checkedAt: new Date() } });
    return null;
  });
  if (!payment) return prisma.billingCheckout.findUnique({ where: { id } });
  if (payment.commerceOrder !== id || !Number.isSafeInteger(payment.flowOrder) || payment.flowOrder <= 0 ||
      (checkout.flowOrder && checkout.flowOrder !== String(payment.flowOrder)) || ![1, 2, 3, 4].includes(payment.status)) {
    throw new BillingError('La confirmación no corresponde a este pago.');
  }

  const result = await prisma.$transaction(async (tx) => {
    await lockBillingAccount(tx, checkout.userId, environment);
    const current = await tx.billingCheckout.findUniqueOrThrow({ where: { id } });
    if (current.status === 'PAID' || current.status === 'REVIEW') return current;
    const common = { flowOrder: String(payment.flowOrder), checkedAt: new Date() };
    if (current.flowOrder && current.flowOrder !== common.flowOrder) throw new BillingError('Referencia de pago distinta.');
    if (payment.status !== 2) {
      const expired = payment.status === 4 || (payment.status === 1 && !payment.pending_info &&
        Date.now() > current.expiresAt.getTime() + paymentGrace);
      const status = payment.status === 3 ? 'REJECTED' : expired ? 'EXPIRED' : current.status;
      return tx.billingCheckout.update({ where: { id }, data: { ...common, status, ...(status !== 'OPEN' ? { checkoutUrl: null } : {}) } });
    }
    return acknowledgePaidCheckout(tx, current, payment, common);
  }, { timeout: 55_000 });
  if (result.status === 'PAID' && result.subscriptionId) await sendPendingReceipts(result.subscriptionId);
  return result;
}

async function acknowledgePaidCheckout(tx: Prisma.TransactionClient, checkout: BillingCheckout, payment: FlowPayment,
  common: { flowOrder: string; checkedAt: Date }) {
  const data = payment.paymentData;
  const receivedAmount = Number(data?.amount);
  if (!data?.date || !Number.isSafeInteger(receivedAmount) || receivedAmount <= 0 ||
      Number(payment.amount) !== receivedAmount || payment.currency !== 'CLP' || data.currency !== 'CLP') {
    throw new BillingError('Flow todavía no devolvió información suficiente para conciliar el pago.');
  }
  const paidAt = flowPaymentDate(data.date);
  const funds = { ...common, paidAt, receivedAmount, paymentMethod: data.media ?? null,
    fee: Number.isFinite(Number(data.fee)) && data.fee != null ? Number(data.fee) : null,
    net: Number.isFinite(Number(data.balance)) && data.balance != null ? Number(data.balance) : null,
    checkoutUrl: null };
  const serviceDay = billingToday(paidAt);
  const existing = await tx.billingSubscription.findFirst({ where: {
    userId: checkout.userId, environment: checkout.environment, OR: [
      { closedAt: null }, { paidUntil: { gte: new Date(serviceDay + 'T00:00:00Z') } },
    ],
  }, select: { id: true } });
  let reviewReason = checkout.status !== 'OPEN' ? 'Pago confirmado después de cerrar la orden' :
    receivedAmount !== checkout.amount ? 'El importe recibido difiere del contratado' :
      !checkout.planId ? 'El plan de la orden ya no está en el catálogo' :
        existing && existing.id !== checkout.replacesSubscriptionId ? 'La cuenta ya tiene un plan para este período' : null;
  if (!reviewReason && checkout.replacesSubscriptionId) {
    const previous = await lockReplacement(tx, checkout.replacesSubscriptionId);
    if (previous.userId !== checkout.userId || previous.environment !== checkout.environment ||
        !canReplaceExpiredSubscription(previous, serviceDay)) {
      reviewReason = 'El plan anterior cambió mientras se confirmaba el pago';
    } else if (!await retireReplacedSubscription(tx, previous, serviceDay)) {
      reviewReason = 'El cobro del plan anterior requiere revisión antes de activar el nuevo';
    }
  }
  if (reviewReason) {
    await tx.billingEvent.create({ data: { userId: checkout.userId, environment: checkout.environment, kind: 'Pago derivado a conciliación',
      reference: checkout.id, detail: { reason: reviewReason, amount: receivedAmount, expectedAmount: checkout.amount } } });
    return tx.billingCheckout.update({ where: { id: checkout.id }, data: { ...funds, status: 'REVIEW', reviewReason } });
  }

  const period = checkoutServicePeriod(serviceDay, checkout.billingCycle);
  const subscription = await tx.billingSubscription.create({ data: {
    userId: checkout.userId, environment: checkout.environment, planId: checkout.planId, planName: checkout.planName,
    amount: checkout.amount, billingCycle: checkout.billingCycle, paidUntil: period.end, periodStart: period.start,
    periodEnd: period.end, providerStartDate: period.next,
    invoices: { create: { environment: checkout.environment, planName: checkout.planName, amount: receivedAmount,
      flowOrder: funds.flowOrder, status: 'PAID', periodStart: period.start, periodEnd: period.end, dueDate: period.start,
      paidAt, paymentMethod: funds.paymentMethod, fee: funds.fee, net: funds.net } },
  } });
  await tx.billingEvent.create({ data: { userId: checkout.userId, environment: checkout.environment, kind: 'Pago confirmado', reference: checkout.id,
    detail: { amount: receivedAmount, cycle: checkout.billingCycle, plan: checkout.planName } } });
  return tx.billingCheckout.update({ where: { id: checkout.id }, data: { ...funds, status: 'PAID', subscriptionId: subscription.id } });
}

async function retireReplacedSubscription(tx: Prisma.TransactionClient, subscription: BillingSubscription, serviceDay: string) {
  const replacement = await inspectReplacement(tx, subscription, serviceDay);
  if (!replacement) return false;
  const { remote, unpaid } = replacement;
  for (const invoice of unpaid) {
    const canceled = await flowRequest<FlowInvoice>('invoice/cancel', { invoiceId: invoice.id }, 'POST');
    verifyFlowInvoice(canceled, subscription);
    if (canceled.id !== invoice.id || canceled.status !== 2) return false;
  }
  if (remote && remote.status !== 4) {
    const canceled = await flowRequest<FlowSubscription>('subscription/cancel', { subscriptionId: remote.subscriptionId, at_period_end: 0 }, 'POST');
    if (canceled.subscriptionId !== remote.subscriptionId || canceled.customerId !== remote.customerId || canceled.status !== 4) {
      throw new BillingError('Flow aún no confirma el cierre del contrato anterior.');
    }
  }
  const closedAt = new Date();
  await tx.billingInvoice.updateMany({ where: {
    subscriptionId: subscription.id, environment: subscription.environment, status: 'PENDING', adminAdjustmentKind: null,
    OR: [{ flowInvoiceId: null }, { flowInvoiceId: { in: [...(remote?.invoices ?? []).filter(({ status }) => status === 2), ...unpaid].map(({ id }) => id) } }],
  }, data: { status: 'CANCELED', checkoutUrl: null } });
  await tx.billingSubscription.update({ where: { id: subscription.id }, data: {
    closedAt, providerEndedAt: remote ? subscription.providerEndedAt ?? closedAt : null, authorizedAt: null,
  } });
  return true;
}
