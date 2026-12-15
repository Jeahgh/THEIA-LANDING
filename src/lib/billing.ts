import { createHash, randomUUID } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import type { BillingAdjustmentKind, BillingCommercialTerms, BillingSubscription, Prisma } from '@/generated/prisma';
import {
  assertFlowCallbacksReachable, BillingError, canEnrollAutoRenew, catalogueAnnualPrice, findFlowItem, flowRequest, getFlowCallbackOrigin, getFlowConfiguration, getFlowEnvironment,
  safeFlowCheckout, type FlowCustomer, type FlowInvoice, type FlowPayment, type FlowPlan, type FlowSubscription,
} from '@/lib/flow';
import { flowDate, flowPaymentDate, isOutsidePayment, paymentMatchesInvoice, verifyFlowInvoice, verifyFlowInvoicePeriod } from '@/lib/billing-validation';
import { billingToday, formatBillingDate, isBillingCycle, type BillingCycle } from '@/lib/billing-format';
import { getTrustedAppOrigin, renderPaymentReceiptEmail, sendEmail } from '@/lib/email-verification';
import { lockBillingAccount } from '@/lib/billing-account-lock';
import { beginAdditionalCardRegistration } from '@/lib/billing-payment-methods';
import { initialObligation, readCommercialPlan, type CommercialSelection } from '@/lib/billing-enrollment';
import { recordBillingNotice, sendPendingBillingNotices } from '@/lib/billing-notices';
import { billingReceiptFile, receiptUserSelect } from '@/lib/billing-receipt';

type LockedSubscription = BillingSubscription & {
  user: { name: string | null; email: string | null };
};

async function withSubscription<T>(id: string, operation: (subscription: LockedSubscription) => Promise<T>,
  { recoverProviderRenewal = true } = {},
) {
  const token = randomUUID();
  const now = new Date();
  const claim = await prisma.billingSubscription.updateMany({
    where: { id, environment: getFlowEnvironment(), OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
    data: { lockToken: token, lockedUntil: new Date(now.getTime() + 10 * 60_000) },
  });
  if (!claim.count) throw new BillingError('Hay otra operación en curso. Espera y vuelve a actualizar el estado.');
  let result: T;
  try {
    const subscription = await prisma.billingSubscription.findUniqueOrThrow({
      where: { id }, include: { user: { select: { name: true, email: true } } },
    });
    const ready = recoverProviderRenewal && subscription.providerReplacementPending
      ? await finishProviderRenewalReplacement(subscription) : subscription;
    result = await operation(ready);
  } finally {
    await prisma.billingSubscription.updateMany({
      where: { id, lockToken: token }, data: { lockToken: null, lockedUntil: null },
    });
  }
  await Promise.all([sendPendingReceipts(id), sendPendingBillingNotices(id)]);
  return result;
}

export async function readPurchasablePlan(planId: string, expectedAmount: number, cycle: BillingCycle = 'MONTHLY') {
  const plan = await prisma.plan.findFirst({ where: { id: planId, isActive: true } });
  if (!plan || plan.currency !== 'CLP' || plan.price < 350) {
    throw new BillingError('Selecciona un plan disponible con precio en CLP.');
  }
  if (!isBillingCycle(cycle)) {
    throw new BillingError('Esa frecuencia de pago no está disponible.');
  }
  const amount = cycle === 'ANNUAL' ? catalogueAnnualPrice(plan) : plan.price;
  if (!amount || amount !== expectedAmount) {
    throw new BillingError('El precio del plan cambió. Revisa el importe actualizado antes de continuar.');
  }
  return { ...plan, amount, cycle };
}

async function ensureFlowPlan(subscription: BillingSubscription, plan: { id: string; name: string; amount: number; cycle: BillingCycle }) {
  const callbackOrigin = await getFlowCallbackOrigin(getFlowConfiguration());
  const interval = plan.cycle === 'ANNUAL' ? 4 : 3;
  const version = createHash('sha256').update(plan.id + ':' + plan.amount + ':' + callbackOrigin + (interval === 4 ? ':annual' : '')).digest('hex').slice(0, 12);
  const planId = 'theia_' + subscription.id + '_' + version;
  let remote = await findFlowItem<FlowPlan>('plans/list', { filter: subscription.id },
    (item) => item.planId === planId);
  if (!remote) {
    await assertFlowCallbacksReachable(callbackOrigin, 'renewal');
    remote = await flowRequest<FlowPlan>('plans/create', {
      planId, name: plan.name + ' · ' + subscription.id, amount: plan.amount,
      currency: 'CLP', interval, interval_count: 1, trial_period_days: 0,
      days_until_due: 0, charges_retries_number: 0,
      urlCallback: callbackOrigin + '/api/payments/flow/' + subscription.id + '/confirm',
    }, 'POST');
  }
  if (remote.planId !== planId || Number(remote.amount) !== plan.amount || remote.currency !== 'CLP' ||
      Number(remote.interval) !== interval || Number(remote.interval_count) !== 1) {
    throw new BillingError('El plan de Flow no coincide con el importe o el período confirmado.');
  }
  return planId;
}

async function findOrCreateFlowCustomer(subscription: LockedSubscription, externalId: string) {
  if (!subscription.user.email) throw new BillingError('Completa el correo de tu cuenta para contratar.');
  const existing = await findFlowItem<FlowCustomer>('customer/list', {}, (item) => item.externalId === externalId);
  const customer = existing ?? await flowRequest<FlowCustomer>('customer/create', {
    name: subscription.user.name || 'Atleta THEIA', email: subscription.user.email, externalId,
  }, 'POST');
  if (!customer.customerId || customer.externalId !== externalId) {
    throw new BillingError('No se pudo vincular tu cuenta con Flow.');
  }
  return customer;
}

async function ensureProviderSubscription(subscription: LockedSubscription) {
  if (subscription.flowSubscriptionId) return subscription;
  if (subscription.amount === 0) throw new BillingError('Esta suscripción está becada.');
  if (!subscription.user.email) throw new BillingError('Completa el correo de tu cuenta para contratar.');
  let customerId = subscription.flowCustomerId;
  if (!customerId) {
    customerId = (await findOrCreateFlowCustomer(subscription, subscription.id)).customerId;
    await prisma.billingSubscription.update({ where: { id: subscription.id }, data: { flowCustomerId: customerId } });
  }

  const flowPlanId = subscription.flowPlanId ?? await ensureFlowPlan(subscription, {
    id: subscription.planId ?? subscription.id, name: subscription.planName, amount: subscription.amount, cycle: subscription.billingCycle,
  });
  await prisma.billingSubscription.update({ where: { id: subscription.id }, data: { flowPlanId } });
  const startDate = subscription.providerStartDate?.toISOString().slice(0, 10);
  const remote = await findOrCreateProviderSubscription(customerId, flowPlanId, subscription.id, startDate);
  const updated = await prisma.billingSubscription.update({
    where: { id: subscription.id }, data: { flowSubscriptionId: remote.subscriptionId },
  });
  return { ...updated, user: subscription.user };
}

async function findOrCreateProviderSubscription(customerId: string, flowPlanId: string, externalId: string, startDate?: string) {
  const existing = await findFlowItem<FlowSubscription>('customer/getSubscriptions', { customerId },
    (item) => item.planId === flowPlanId && Number(item.status) !== 4 &&
      (!item.external_subscription_id || item.external_subscription_id === externalId));
  const remote = existing ?? await flowRequest<FlowSubscription>('subscription/create', {
    customerId, planId: flowPlanId, trial_period_days: 0,
    external_subscription_id: externalId,
    ...(startDate ? { subscription_start: startDate < billingToday() ? billingToday() : startDate } : {}),
  }, 'POST');
  if (!remote.subscriptionId || remote.customerId !== customerId || remote.planId !== flowPlanId || Number(remote.status) === 4 ||
      (remote.external_subscription_id && remote.external_subscription_id !== externalId)) {
    throw new BillingError('Flow no pudo confirmar la suscripción creada.');
  }
  return remote;
}

function outsidePaymentReference(invoiceId: string) {
  return 'THEIA ' + invoiceId;
}

async function syncInvoice(transaction: Prisma.TransactionClient, subscription: LockedSubscription, invoice: FlowInvoice, changedPlan = false) {
  const key = { environment: subscription.environment, flowInvoiceId: invoice.id };
  const previous = await transaction.billingInvoice.findUnique({ where: { environment_flowInvoiceId: key } });
  if (previous && previous.subscriptionId !== subscription.id) {
    throw new BillingError('El identificador de la mensualidad pertenece a otra cuenta.');
  }
  if (previous?.status === 'PAID' || previous?.status === 'WAIVED') {
    const dates = verifyFlowInvoicePeriod(invoice, subscription);
    if (Number(invoice.amount) !== previous.amount || dates.periodStart.getTime() !== previous.periodStart.getTime() ||
        dates.periodEnd.getTime() !== previous.periodEnd.getTime()) {
      throw new BillingError('La mensualidad confirmada requiere revisión.');
    }
    return previous.isObligation === false ? null : previous.periodEnd;
  }

  const dates = verifyFlowInvoice(invoice, subscription);
  const paid = invoice.status === 1;
  const canceled = invoice.status === 2;
  const outside = isOutsidePayment(invoice);
  const kind = previous?.adminAdjustmentKind;
  const waived = canceled && kind === 'WAIVER';
  const registered = outside && previous && (kind === 'TRANSFER' || kind === 'OTHER_PAYMENT') &&
    invoice.outsidePayment.comment === outsidePaymentReference(previous.id);
  const onlinePayment = paid && !outside ? invoice.payment : null;
  const amount = Number(invoice.amount);
  const beforeRenewal = Boolean(subscription.providerStartDate && dates.periodStart < subscription.providerStartDate);
  const isObligation = !beforeRenewal && Boolean(previous?.isObligation || subscription.paidUntil);
  const latePayment = paid && (beforeRenewal || Boolean(subscription.closedAt) || (subscription.cancelAtPeriodEnd && Boolean(subscription.periodEnd && dates.periodStart > subscription.periodEnd)));
  const initial = !previous && subscription.startedOn && !beforeRenewal && !subscription.closedAt
    ? await transaction.billingInvoice.findFirst({
      where: { subscriptionId: subscription.id, environment: subscription.environment, flowInvoiceId: null, status: 'PENDING',
        isObligation: true, periodStart: { lte: dates.periodStart } }, orderBy: { periodStart: 'asc' },
    }) : null;
  if (initial && initial.amount !== amount) throw new BillingError('El primer cobro de Flow no coincide con la tarifa acordada.');
  const data = {
    ...dates,
    planName: previous?.planName ?? (changedPlan ? subscription.nextPlanName! : subscription.planName),
    amount, currency: 'CLP',
    isObligation: !latePayment && (isObligation || Boolean(initial) || (Boolean(subscription.startedOn) && !beforeRenewal && !subscription.closedAt) || paid || waived),
    reviewReason: latePayment ? beforeRenewal ? 'Pago recibido antes de la primera renovación' : 'Pago recibido después de cerrar el contrato' : null,
    status: waived ? 'WAIVED' as const : paid ? 'PAID' as const : canceled ? 'CANCELED' as const : 'PENDING' as const,
    flowOrder: onlinePayment?.flowOrder ? String(onlinePayment.flowOrder) : null,
    paidAt: outside ? flowDate(invoice.outsidePayment.date) : onlinePayment?.paymentData?.date ? flowPaymentDate(onlinePayment.paymentData.date) : null,
    paymentMethod: outside ? (registered && kind === 'TRANSFER' ? 'MANUAL_TRANSFER' : 'OUTSIDE_FLOW') : onlinePayment?.paymentData?.media ?? null,
    fee: outside ? 0 : Number.isFinite(onlinePayment?.paymentData?.fee) ? onlinePayment!.paymentData!.fee : null,
    net: outside ? amount : Number.isFinite(onlinePayment?.paymentData?.balance) ? onlinePayment!.paymentData!.balance : null,
    checkoutUrl: invoice.status === 0 && invoice.paymentLink ? safeFlowCheckout(invoice.paymentLink) : null,
  };
  const adjustment = waived || registered ? { adminAdjustedAt: new Date() } : kind && (paid || canceled) ? {
    adminAdjustmentKind: null, adminAdjustmentNote: null, adminPaymentDate: null, adminAdjustedById: null,
  } : {};
  if (initial) {
    await transaction.billingInvoice.update({ where: { id: initial.id }, data: { ...data, flowInvoiceId: invoice.id } });
  } else {
    await transaction.billingInvoice.upsert({
      where: { environment_flowInvoiceId: key },
      create: { ...key, ...data, subscriptionId: subscription.id },
      update: { ...data, ...adjustment },
    });
  }
  if ((waived || registered) && previous && !previous.adminAdjustedAt) {
    await transaction.billingEvent.create({ data: { environment: subscription.environment, userId: subscription.userId,
      actorId: previous.adminAdjustedById, kind: waived ? 'Mensualidad condonada' : 'Pago externo registrado', reference: previous.id,
      detail: { amount: waived ? 0 : amount, originalAmount: amount, reason: previous.adminAdjustmentNote } } });
  }
  return (!latePayment && (paid || waived)) ? dates.periodEnd : null;
}

export async function settleAdminInvoice(id: string, actorId: string, input: {
  kind: BillingAdjustmentKind; note: string; date: Date | null; amount: number;
} | null) {
  const environment = getFlowEnvironment();
  const record = await prisma.billingInvoice.findFirst({ where: { id, environment }, select: { subscriptionId: true } });
  if (!record) return false;

  return withSubscription(record.subscriptionId, async (subscription) => {
    const local = await prisma.billingInvoice.findUniqueOrThrow({ where: { id } });
    const sameAdjustment = !input || (local.adminAdjustmentKind === input.kind && local.amount === input.amount &&
      (local.adminAdjustmentNote ?? '') === input.note && local.adminPaymentDate?.getTime() === input.date?.getTime());
    if (local.adminAdjustedAt) return sameAdjustment;
    if (local.status !== 'PENDING' || local.flowInvoiceId === null || local.isObligation === false || subscription.closedAt) return false;
    if (local.adminAdjustmentKind && !sameAdjustment) return false;

    const parameters = { invoiceId: local.flowInvoiceId };
    let remote = await flowRequest<FlowInvoice>('invoice/get', parameters);
    function verifyInvoice(invoice: FlowInvoice) {
      const dates = verifyFlowInvoice(invoice, subscription);
      if (invoice.id !== local.flowInvoiceId || Number(invoice.amount) !== local.amount ||
          dates.periodStart.getTime() !== local.periodStart.getTime() || dates.periodEnd.getTime() !== local.periodEnd.getTime()) {
        throw new BillingError('La mensualidad cambió. Actualiza su estado antes de continuar.');
      }
    }
    verifyInvoice(remote);

    if (remote.status === 0) {
      if (remote.payment?.pending_info) throw new BillingError('Flow todavía está verificando un pago de esta mensualidad.');
      if (!local.adminAdjustmentKind && (!input || input.amount !== local.amount)) return false;
      const adjustment = local.adminAdjustmentKind ? local : await prisma.billingInvoice.update({
        where: { id }, data: {
          adminAdjustmentKind: input!.kind, adminAdjustmentNote: input!.note || null,
          adminPaymentDate: input!.date, adminAdjustedById: actorId,
        },
      });
      if (adjustment.adminAdjustmentKind === 'WAIVER') {
        remote = await flowRequest<FlowInvoice>('invoice/cancel', parameters, 'POST');
      } else {
        remote = await flowRequest<FlowInvoice>('invoice/outsidePayment', {
          ...parameters, date: adjustment.adminPaymentDate!.toISOString().slice(0, 10), comment: outsidePaymentReference(id),
        }, 'POST');
      }
      verifyInvoice(remote);
      if (remote.status === 0) throw new BillingError('La operación sigue pendiente de confirmación.');
    }

    return prisma.$transaction(async (transaction) => {
      const coveredUntil = await syncInvoice(transaction, subscription, remote);
      if (coveredUntil && (!subscription.paidUntil || coveredUntil > subscription.paidUntil)) {
        await transaction.billingSubscription.update({ where: { id: subscription.id }, data: { paidUntil: coveredUntil } });
      }
      const updated = await transaction.billingInvoice.findUniqueOrThrow({ where: { id } });
      return Boolean(updated.adminAdjustedAt) && (!input || updated.adminAdjustmentKind === input.kind);
    });
  });
}

async function syncSubscription(subscription: LockedSubscription, { expectedPayment, endingActorId, registeredCard, explicitCancellation = false }: {
  expectedPayment?: FlowPayment; endingActorId?: string;
  registeredCard?: { customer: FlowCustomer; authorizedAt: Date };
  explicitCancellation?: boolean;
} = {}) {
  if (!subscription.flowSubscriptionId) throw new BillingError('La contratación todavía está en preparación.');
  const remote = await flowRequest<FlowSubscription>('subscription/get', { subscriptionId: subscription.flowSubscriptionId });
  if (remote.subscriptionId !== subscription.flowSubscriptionId || remote.customerId !== subscription.flowCustomerId ||
      ![0, 1, 2, 4].includes(remote.status) || !Array.isArray(remote.invoices)) {
    throw new BillingError('La respuesta de Flow no corresponde a esta suscripción.');
  }
  const changedPlan = remote.planId === subscription.nextFlowPlanId;
  if (remote.planId !== subscription.flowPlanId && !changedPlan) {
    throw new BillingError('El plan de Flow cambió. Revisa la suscripción antes de continuar.');
  }
  const [customer, finalized] = await Promise.all([
    registeredCard?.customer ?? flowRequest<FlowCustomer>('customer/get', { customerId: subscription.flowCustomerId! }),
    prisma.billingInvoice.findMany({
      where: { subscriptionId: subscription.id, environment: subscription.environment, status: { in: ['PAID', 'WAIVED'] } },
      select: { flowInvoiceId: true, flowOrder: true, amount: true, currency: true, status: true },
    }),
  ]);
  if (customer.customerId !== subscription.flowCustomerId) throw new BillingError('Flow devolvió otra cuenta.');
  const pendingRegistration = Boolean(subscription.registerToken && !registeredCard);
  const cardLast4 = pendingRegistration ? subscription.cardLast4 :
    /^\d{4}$/.test(customer.last4CardDigits ?? '') ? customer.last4CardDigits! : null;
  const authorizedAt = registeredCard?.authorizedAt ?? subscription.authorizedAt;
  const hasAutoPay = registeredCard ? customer.pay_mode === 'auto' : customer.pay_mode !== 'manual';
  const cardReady = pendingRegistration ? subscription.autoRenew : Boolean(cardLast4 && authorizedAt && hasAutoPay);
  if (registeredCard) {
    if (!cardReady || remote.status === 4 || remote.cancel_at_period_end || subscription.closedAt || subscription.cancelAtPeriodEnd) {
      throw new BillingError('Flow todavía no confirma la renovación con la tarjeta registrada.');
    }
    if (subscription.providerStartDate && remote.invoices.some((invoice) => invoice.status === 0 &&
        flowDate(invoice.period_start) < subscription.providerStartDate!)) {
      throw new BillingError('La primera renovación requiere revisión antes de activar el cobro automático.');
    }
  }
  const finalizedIds = new Set(finalized.map((invoice) => invoice.flowInvoiceId));
  const invoices: FlowInvoice[] = [];
  for (const summary of remote.invoices) {
    verifyFlowInvoicePeriod(summary, subscription);
    // subscription/get puede omitir el enlace y los datos del pago en su resumen.
    const needsDetail = !finalizedIds.has(summary.id) && (
      (summary.status === 0 && (!summary.paymentLink || Boolean(expectedPayment))) ||
      summary.status === 1
    );
    if (!needsDetail) {
      invoices.push(summary);
      continue;
    }
    const invoice = await flowRequest<FlowInvoice>('invoice/get', { invoiceId: summary.id });
    if (invoice.id !== summary.id) throw new BillingError('Flow devolvió otra mensualidad.');
    verifyFlowInvoice(invoice, subscription);
    invoices.push(invoice);
  }
  if (expectedPayment) {
    const alreadyConfirmed = expectedPayment.status === 2 && finalized.some((invoice) =>
      invoice.status === 'PAID' && invoice.flowOrder === String(expectedPayment.flowOrder) &&
      invoice.amount === Number(expectedPayment.amount) && invoice.currency === expectedPayment.currency,
    );
    if (!alreadyConfirmed && !invoices.some((invoice) => paymentMatchesInvoice(expectedPayment, invoice))) {
      throw new BillingError('El pago notificado no corresponde a esta suscripción.');
    }
  }

  await prisma.$transaction(async (transaction) => {
    await lockBillingAccount(transaction, subscription.userId, subscription.environment);
    const providerEndedAt = remote.status === 4 ? subscription.providerEndedAt ?? new Date() : null;
    const scheduledScholarship = subscription.nextCommercialTerms === 'SCHOLARSHIP' && subscription.nextConfirmedAt;
    const closedAt = subscription.closedAt ??
      (endingActorId || explicitCancellation || subscription.cancelAtPeriodEnd || scheduledScholarship ? providerEndedAt : null);
    let paidUntil = subscription.paidUntil;
    for (const invoice of subscription.startedOn ? invoices.sort((a, b) => a.period_start.localeCompare(b.period_start)) : invoices) {
      const canceled = closedAt ? { ...subscription, closedAt } : subscription;
      const coveredUntil = await syncInvoice(transaction, canceled, invoice, changedPlan);
      if (coveredUntil && (!paidUntil || coveredUntil > paidUntil)) paidUntil = coveredUntil;
    }
    const data: Prisma.BillingSubscriptionUpdateInput = {
      periodStart: remote.period_start ? flowDate(remote.period_start) : null,
      periodEnd: remote.period_end ? flowDate(remote.period_end) : null,
      paidUntil, cancelAtPeriodEnd: !closedAt && !providerEndedAt && Boolean(remote.cancel_at_period_end),
      closedAt, providerEndedAt,
      cardLast4, cardBrand: pendingRegistration ? subscription.cardBrand : cardLast4 ? customer.creditCardType ?? 'Tarjeta' : null,
      autoRenew: !closedAt && !providerEndedAt && !remote.cancel_at_period_end && cardReady,
      lastSyncedAt: new Date(),
    };
    if (registeredCard) Object.assign(data, { authorizedAt, registerToken: null });
    if (providerEndedAt) Object.assign(data, { authorizedAt: null, registerToken: null });
    if (changedPlan) {
      const nextPlan = subscription.nextPlanId ? await transaction.plan.findUnique({ where: { id: subscription.nextPlanId } }) : null;
      data.plan = nextPlan ? { connect: { id: nextPlan.id } } : { disconnect: true };
      data.planName = subscription.nextPlanName!;
      data.amount = subscription.nextAmount!;
      data.billingCycle = subscription.nextBillingCycle ?? 'MONTHLY';
      data.flowPlanId = subscription.nextFlowPlanId;
      data.commercialTerms = subscription.nextCommercialTerms ?? 'CATALOGUE';
      Object.assign(data, clearPlanChange);
    } else if (subscription.nextFlowPlanId && remote.new_plan_scheduled_change_date) {
      data.nextConfirmedAt = subscription.nextConfirmedAt ?? new Date();
    }
    const futureScholarship = !subscription.closedAt && subscription.nextCommercialTerms === 'SCHOLARSHIP' && subscription.nextChangeDate &&
      subscription.nextPlanName && subscription.nextPlanId;
    if (endingActorId && remote.status === 4) {
      Object.assign(data, clearPlanChange, { authorizedAt: null, registerToken: null });
      await transaction.billingEvent.create({ data: {
        userId: subscription.userId, environment: subscription.environment, actorId: endingActorId,
        reference: subscription.id, kind: 'Baja administrativa', detail: { plan: subscription.planName },
      } });
    }
    if (futureScholarship && closedAt) Object.assign(data, clearPlanChange);
    else if (futureScholarship && remote.cancel_at_period_end) data.nextConfirmedAt = subscription.nextConfirmedAt ?? new Date();
    const scheduled = data.cancelAtPeriodEnd === true;
    const ended = Boolean(closedAt || scheduled);
    const autoRenew = data.autoRenew === true;
    if (subscription.user.email && (subscription.startedOn || paidUntil) &&
        ((ended && (!futureScholarship || endingActorId) && !subscription.closedAt) || (!ended && autoRenew !== subscription.autoRenew))) {
      const previous = await transaction.billingSubscription.findUniqueOrThrow({ where: { id: subscription.id },
        select: { closedAt: true, cancelAtPeriodEnd: true, autoRenew: true } });
      if (ended && !previous.closedAt && (!previous.cancelAtPeriodEnd || (closedAt && endingActorId))) {
        await recordBillingNotice(transaction, subscription, 'ended', { paidUntil, scheduled });
      } else if (!ended && autoRenew !== previous.autoRenew) {
        await recordBillingNotice(transaction, subscription, autoRenew ? 'enabled' : 'disabled');
      }
    }
    await transaction.billingSubscription.update({ where: { id: subscription.id }, data });
    if (futureScholarship && closedAt) {
      await transaction.billingSubscription.create({ data: {
        userId: subscription.userId, environment: subscription.environment, planId: subscription.nextPlanId,
        planName: subscription.nextPlanName!, startedOn: subscription.nextChangeDate,
        amount: 0, billingCycle: subscription.billingCycle, commercialTerms: 'SCHOLARSHIP',
      } });
    }
  });
  return remote;
}

export async function refreshSubscription(id: string) {
  return withSubscription(id, async (subscription) => {
    if (!subscription.flowSubscriptionId && (subscription.closedAt || subscription.amount === 0)) return;
    const ready = await ensureProviderSubscription(subscription);
    const recovered = await syncApprovedCardRegistration(ready).catch(() => false);
    if (!recovered) await syncSubscription(ready);
  });
}

export async function confirmFlowPayment(id: string, token: string) {
  return withSubscription(id, async (subscription) => {
    const payment = await flowRequest<FlowPayment>('payment/getStatus', { token });
    await syncSubscription(subscription, { expectedPayment: payment });
  });
}

export async function registerBillingCard(id: string, expectedAmount: number, expectedCycle: BillingCycle,
  useRegisteredCard = false, { addWhenLinked = false } = {},
) {
  if (!canEnrollAutoRenew()) throw new BillingError('La renovación automática no está disponible para nuevas tarjetas.');
  return withSubscription(id, async (subscription) => {
    if (subscription.amount === 0 || subscription.closedAt || subscription.cancelAtPeriodEnd || subscription.providerEndedAt || subscription.nextCommercialTerms === 'SCHOLARSHIP' ||
        (!subscription.flowSubscriptionId && !subscription.providerStartDate)) {
      throw new BillingError('Primero contrata un plan y actualiza su estado.');
    }
    const authorizedAmount = subscription.nextConfirmedAt ? subscription.nextAmount : subscription.amount;
    const authorizedCycle = subscription.nextConfirmedAt ? subscription.nextBillingCycle ?? 'MONTHLY' : subscription.billingCycle;
    if (!subscription.paidUntil || subscription.paidUntil.toISOString().slice(0, 10) < billingToday()) {
      throw new BillingError('Paga tu primera mensualidad antes de activar la renovación automática.');
    }
    if (expectedAmount !== authorizedAmount || expectedCycle !== authorizedCycle) {
      throw new BillingError('El importe o el período cambió. Revisa la autorización antes de continuar.');
    }
    const cardOwner = { id: subscription.userId, ...subscription.user };
    if (addWhenLinked && subscription.cardLast4) return beginAdditionalCardRegistration(cardOwner);
    subscription = await ensureProviderSubscription(subscription);
    if (!subscription.flowCustomerId) throw new BillingError('No se pudo preparar el registro de tarjeta.');
    if (addWhenLinked) {
      if (await syncApprovedCardRegistration(subscription)) return;
      const customer = await flowRequest<FlowCustomer>('customer/get', { customerId: subscription.flowCustomerId });
      if (customer.customerId !== subscription.flowCustomerId) throw new BillingError('Flow devolvió otra cuenta.');
      if (customer.last4CardDigits || customer.pay_mode === 'auto') {
        await syncSubscription(subscription);
        return beginAdditionalCardRegistration(cardOwner);
      }
    }
    if (useRegisteredCard && subscription.cardLast4) {
      const customer = await flowRequest<FlowCustomer>('customer/get', { customerId: subscription.flowCustomerId });
      if (customer.customerId !== subscription.flowCustomerId) throw new BillingError('Flow devolvió otra cuenta.');
      if (customer.pay_mode === 'auto' && customer.last4CardDigits === subscription.cardLast4) {
        await syncSubscription(subscription, { registeredCard: { customer, authorizedAt: new Date() } });
        return;
      }
    }
    if (!addWhenLinked && await syncApprovedCardRegistration(subscription)) return;
    const callbackOrigin = await getFlowCallbackOrigin(getFlowConfiguration());
    await assertFlowCallbacksReachable(callbackOrigin, 'card');
    if (subscription.providerStartDate) {
      const remote = await syncSubscription(subscription);
      if (remote.invoices.some((invoice) => invoice.status === 0 && flowDate(invoice.period_start) < subscription.providerStartDate!)) {
        throw new BillingError('La primera renovación requiere revisión antes de agregar una tarjeta.');
      }
    }
    const result = await flowRequest<{ url: string; token: string }>('customer/register', {
      customerId: subscription.flowCustomerId,
      url_return: callbackOrigin + '/api/payments/flow/' + id + '/card',
    }, 'POST');
    if (!result.token || result.token.length > 250) throw new BillingError('Flow no pudo iniciar el registro.');
    const url = new URL(safeFlowCheckout(result.url));
    url.searchParams.set('token', result.token);
    await prisma.billingSubscription.update({
      where: { id }, data: { registerToken: result.token, authorizedAt: new Date() },
    });
    return url.toString();
  });
}

async function syncApprovedCardRegistration(subscription: LockedSubscription) {
  const { authorizedAt, registerToken, flowCustomerId } = subscription;
  if (!authorizedAt || !registerToken || !flowCustomerId || subscription.closedAt || subscription.cancelAtPeriodEnd) return false;
  const result = await flowRequest<{ status: string | number; customerId: string }>(
    'customer/getRegisterStatus', { token: registerToken },
  );
  if (result.customerId !== flowCustomerId || Number(result.status) !== 1) return false;
  const customer = await flowRequest<FlowCustomer>('customer/get', { customerId: flowCustomerId });
  await syncSubscription(subscription, { registeredCard: { customer, authorizedAt } });
  return true;
}

export async function recoverBillingCardRegistration(id: string) {
  return withSubscription(id, syncApprovedCardRegistration, { recoverProviderRenewal: false });
}

export async function confirmBillingCard(id: string, token: string) {
  return withSubscription(id, async (subscription) => {
    if (subscription.registerToken !== token) throw new BillingError('El registro de tarjeta no corresponde a esta solicitud.');
    if (!await syncApprovedCardRegistration(subscription)) throw new BillingError('El registro de la tarjeta no fue aprobado.');
  }, { recoverProviderRenewal: false });
}

export async function removeBillingCard(id: string) {
  return withSubscription(id, async (subscription) => {
    const customerId = subscription.flowCustomerId;
    if (customerId) {
      const customer = await flowRequest<FlowCustomer>('customer/get', { customerId });
      if (customer.customerId !== customerId) throw new BillingError('Flow devolvió otra cuenta.');
      if (customer.last4CardDigits || customer.pay_mode === 'auto') {
        await flowRequest('customer/unRegister', { customerId }, 'POST');
        const updated = await flowRequest<FlowCustomer>('customer/get', { customerId });
        if (updated.customerId !== customerId || updated.last4CardDigits || updated.pay_mode === 'auto') {
          throw new BillingError('Flow todavía no confirma que se quitó la tarjeta.');
        }
      }
    }
    await prisma.$transaction(async (tx) => {
      await lockBillingAccount(tx, subscription.userId, subscription.environment);
      await tx.billingSubscription.update({ where: { id }, data: {
        cardLast4: null, cardBrand: null, autoRenew: false, authorizedAt: null, registerToken: null,
      } });
      if (subscription.autoRenew && !subscription.closedAt && !subscription.cancelAtPeriodEnd) {
        await recordBillingNotice(tx, subscription, 'disabled');
      }
    });
  }, { recoverProviderRenewal: false });
}

export async function cancelSubscription(id: string, unpaidOnly = false) {
  return withSubscription(id, async (subscription) => {
    if (subscription.closedAt) return;
    if (unpaidOnly && (subscription.paidUntil || subscription.startedOn || await prisma.billingInvoice.count({
      where: { subscriptionId: id, environment: subscription.environment, OR: [
        { status: { in: ['PAID', 'WAIVED'] } },
        { status: 'PENDING', isObligation: true },
        { status: 'PENDING', adminAdjustmentKind: { not: null } },
      ] },
    }))) {
      throw new BillingError('Esta contratación ya está asociada al atleta o tiene un pago registrado o en revisión.');
    }
    if (!subscription.flowSubscriptionId) {
      const recovered = subscription.flowCustomerId ? await findFlowItem<FlowSubscription>(
        'customer/getSubscriptions', { customerId: subscription.flowCustomerId },
        (item) => item.planId === subscription.flowPlanId,
      ) : null;
      if (!recovered) {
        await prisma.$transaction(async (tx) => {
          await lockBillingAccount(tx, subscription.userId, subscription.environment);
          await tx.billingSubscription.update({ where: { id }, data: { closedAt: new Date() } });
          if (!unpaidOnly) await recordBillingNotice(tx, subscription, 'ended', { paidUntil: subscription.paidUntil });
        });
        return;
      }
      await prisma.billingSubscription.update({ where: { id }, data: { flowSubscriptionId: recovered.subscriptionId } });
      subscription = { ...subscription, flowSubscriptionId: recovered.subscriptionId };
    }
    const remote = await syncSubscription(subscription);
    if (unpaidOnly && remote.invoices.some((invoice) => invoice.status === 1)) {
      throw new BillingError('Esta contratación tiene un pago registrado o en revisión.');
    }
    if (unpaidOnly) {
      for (const pending of remote.invoices.filter((invoice) => invoice.status === 0)) {
        const params = { invoiceId: pending.id };
        const invoice = await flowRequest<FlowInvoice>('invoice/get', params);
        verifyFlowInvoice(invoice, subscription);
        if (invoice.id !== pending.id || invoice.status === 1 || invoice.payment?.pending_info) {
          throw new BillingError('Estamos verificando un pago. Espera antes de volver a pagar.');
        }
        if (invoice.status === 0) await flowRequest('invoice/cancel', params, 'POST');
        const result = await flowRequest<FlowInvoice>('invoice/get', params);
        verifyFlowInvoice(result, subscription);
        if (result.id !== pending.id || result.status !== 2) {
          throw new BillingError('Estamos verificando un pago. Espera antes de volver a pagar.');
        }
      }
    }
    if (remote.status === 4) {
      await syncSubscription(subscription, { explicitCancellation: true });
    } else if (unpaidOnly || !remote.cancel_at_period_end) {
      await flowRequest('subscription/cancel', {
        subscriptionId: subscription.flowSubscriptionId!, at_period_end: unpaidOnly ? 0 : 1,
      }, 'POST');
      const updated = await syncSubscription(subscription, { explicitCancellation: true });
      if (updated.status !== 4 && (unpaidOnly || !updated.cancel_at_period_end)) {
        throw new BillingError('Flow todavía no confirma la cancelación.');
      }
    }
  });
}

const clearPlanChange = {
  nextPlanId: null, nextPlanName: null, nextAmount: null, nextBillingCycle: null, nextFlowPlanId: null,
  nextChangeDate: null, nextBalance: null, nextConfirmedAt: null,
  nextCommercialTerms: null,
  providerReplacementPending: false,
};

async function finishProviderRenewalReplacement(subscription: LockedSubscription) {
  const { flowSubscriptionId, flowCustomerId, flowPlanId, nextPlanId, nextPlanName, nextAmount, nextFlowPlanId,
    providerStartDate, nextCommercialTerms } = subscription;
  if (subscription.closedAt || !flowSubscriptionId || !flowCustomerId || !nextPlanId || !nextPlanName || !nextAmount ||
      !nextFlowPlanId || !providerStartDate || !nextCommercialTerms) {
    throw new BillingError('No se pudo recuperar la actualización del próximo cobro.');
  }
  const params = { subscriptionId: flowSubscriptionId };
  const startDate = providerStartDate.toISOString().slice(0, 10);
  const [previous, customer] = await Promise.all([
    flowRequest<FlowSubscription>('subscription/get', params),
    flowRequest<FlowCustomer>('customer/get', { customerId: flowCustomerId }),
  ]);
  if (previous.subscriptionId !== flowSubscriptionId || previous.customerId !== flowCustomerId || previous.planId !== flowPlanId ||
      !Array.isArray(previous.invoices) || customer.customerId !== flowCustomerId) {
    throw new BillingError('Revisa en Flow el estado de la renovación y su medio de pago.');
  }
  if (previous.status !== 4 && (customer.pay_mode === 'auto' || customer.last4CardDigits)) {
    await prisma.billingSubscription.update({ where: { id: subscription.id }, data: clearPlanChange });
    throw new BillingError('El atleta ya tiene una tarjeta registrada. El próximo importe requiere revisar su autorización de cobro.');
  }
  if (previous.invoices.length > 0 || (previous.status !== 4 && (previous.status !== 0 ||
      previous.cancel_at_period_end || previous.new_plan_scheduled_change_date || startDate <= billingToday() ||
      !previous.subscription_start || flowDate(previous.subscription_start).getTime() !== providerStartDate.getTime()))) {
    if (previous.status !== 4) await prisma.billingSubscription.update({ where: { id: subscription.id }, data: clearPlanChange });
    throw new BillingError('Flow ya inició el ciclo o emitió un cobro. Revisa ese período antes de cambiar la tarifa.');
  }
  // Una inscripción de tarjeta iniciada puede completarse en Flow después de salir de THEIA.
  // Su enlace pertenece al cliente anterior y no puede activar cobros con la nueva tarifa.
  const version = createHash('sha256').update(flowSubscriptionId).digest('hex').slice(0, 16);
  const reference = `${subscription.id}_r_${version}`;
  const unfinishedRegistration = Boolean(subscription.registerToken || subscription.authorizedAt);
  const renewalCustomer = unfinishedRegistration ? await findOrCreateFlowCustomer(subscription, reference) : customer;
  if (unfinishedRegistration && (renewalCustomer.customerId === flowCustomerId || renewalCustomer.pay_mode === 'auto' || renewalCustomer.last4CardDigits)) {
    throw new BillingError('Flow aún no confirma un medio de pago manual para la nueva tarifa.');
  }

  if (previous.status !== 4) {
    await flowRequest('subscription/cancel', { ...params, at_period_end: 0 }, 'POST');
    const canceled = await flowRequest<FlowSubscription>('subscription/get', params);
    if (canceled.subscriptionId !== flowSubscriptionId || canceled.status !== 4 ||
        !Array.isArray(canceled.invoices) || canceled.invoices.length > 0) {
      throw new BillingError('Flow aún no confirma el cierre de la renovación anterior.');
    }
  }

  const remote = await findOrCreateProviderSubscription(renewalCustomer.customerId, nextFlowPlanId, reference, startDate);
  const plan = await prisma.plan.findUnique({ where: { id: nextPlanId }, select: { id: true } });
  const updated = await prisma.billingSubscription.update({ where: { id: subscription.id }, data: {
    planId: plan?.id ?? null, planName: nextPlanName, amount: nextAmount, commercialTerms: nextCommercialTerms,
    flowPlanId: nextFlowPlanId, flowSubscriptionId: remote.subscriptionId, flowCustomerId: renewalCustomer.customerId,
    registerToken: null, authorizedAt: null, cardLast4: null, cardBrand: null, autoRenew: false, ...clearPlanChange,
  } });
  return { ...updated, user: subscription.user };
}

type FlowPlanChange = {
  start_date_of_new_plan: string;
  new_amount: string | number;
  new_plan_id: string;
  balance: string | number;
};

async function previewProviderPlanChange(parameters: { subscriptionId: string; newPlanId: string; startDateOfNewPlan: string },
  amount: number, cycle: BillingCycle) {
  const preview = await flowRequest<FlowPlanChange | {
    balance: { amount: number | string }; new_plan: { amount: number | string; currency: string; interval: number; interval_count: number };
  }>('subscription/changePlanPreview', parameters, 'POST');
  if ('new_plan' in preview) {
    if (preview.new_plan?.currency === 'CLP' && Number(preview.new_plan.amount) === amount &&
        Number(preview.new_plan.interval) === (cycle === 'ANNUAL' ? 4 : 3) && Number(preview.new_plan.interval_count) === 1 &&
        preview.balance?.amount != null && Number.isFinite(Number(preview.balance.amount))) {
      return { date: flowDate(parameters.startDateOfNewPlan), balance: Number(preview.balance.amount) };
    }
  } else if (preview.new_plan_id === parameters.newPlanId && Number(preview.new_amount) === amount &&
      preview.balance != null && Number.isFinite(Number(preview.balance))) {
    return { date: flowDate(preview.start_date_of_new_plan), balance: Number(preview.balance) };
  }
  throw new BillingError('Flow no pudo calcular el cambio de plan solicitado.');
}

async function prepareProviderPlanChange(subscription: LockedSubscription, plan: { id: string; name: string; amount: number; cycle: BillingCycle },
  terms?: CommercialSelection['terms']) {
  const nextFlowPlanId = await ensureFlowPlan(subscription, plan);
  const date = subscription.periodEnd!.toISOString().slice(0, 10);
  const preview = await previewProviderPlanChange({
    subscriptionId: subscription.flowSubscriptionId!, newPlanId: nextFlowPlanId, startDateOfNewPlan: date,
  }, plan.amount, plan.cycle);
  if (terms && preview.balance !== 0) {
    throw new BillingError('El cambio tiene un ajuste de saldo en Flow y requiere revisión antes de programarlo.');
  }
  const data = {
    nextPlanId: plan.id, nextPlanName: plan.name, nextAmount: plan.amount, nextBillingCycle: plan.cycle, nextFlowPlanId,
    nextChangeDate: preview.date, nextBalance: preview.balance,
    nextCommercialTerms: terms ?? null,
  };
  const updated = await prisma.billingSubscription.update({ where: { id: subscription.id }, data });
  return { ...updated, user: subscription.user };
}

export async function preparePlanChange(id: string, planId: string, expectedAmount: number, cycle: BillingCycle = 'MONTHLY') {
  return withSubscription(id, async (subscription) => {
    if (!subscription.flowSubscriptionId && subscription.providerStartDate && !subscription.closedAt) {
      subscription = await ensureProviderSubscription(subscription);
    }
    await syncSubscription(subscription);
    subscription = { ...await prisma.billingSubscription.findUniqueOrThrow({ where: { id } }), user: subscription.user };
    if (!subscription.flowSubscriptionId || !subscription.periodEnd || subscription.closedAt ||
        subscription.cancelAtPeriodEnd || subscription.nextConfirmedAt || subscription.nextCommercialTerms === 'SCHOLARSHIP') {
      throw new BillingError('Revisa el estado de la suscripción antes de cambiar de plan.');
    }
    const plan = await readPurchasablePlan(planId, expectedAmount, cycle);
    if (subscription.planId === plan.id && subscription.billingCycle === cycle && subscription.amount === plan.amount) {
      throw new BillingError('Ya tienes este plan con el mismo período y precio.');
    }
    await prepareProviderPlanChange(subscription, plan);
  });
}

async function applyProviderPlanChange(subscription: LockedSubscription) {
    const { id, nextPlanId, nextAmount, nextBillingCycle, nextCommercialTerms } = subscription;
    if (!subscription.nextFlowPlanId || !subscription.nextChangeDate || !nextPlanId || nextAmount === null ||
        subscription.closedAt || subscription.cancelAtPeriodEnd) throw new BillingError('Vuelve a preparar el cambio de plan.');
    if (nextCommercialTerms === 'CUSTOM') {
      await readCommercialPlan(prisma, { planId: nextPlanId, terms: 'CUSTOM', amount: nextAmount }, nextBillingCycle ?? 'MONTHLY');
    } else {
      await readPurchasablePlan(nextPlanId, nextAmount, nextBillingCycle ?? 'MONTHLY');
    }
    const parameters = {
      subscriptionId: subscription.flowSubscriptionId!, newPlanId: subscription.nextFlowPlanId,
      startDateOfNewPlan: subscription.nextChangeDate.toISOString().slice(0, 10),
    };
    const preview = await previewProviderPlanChange(parameters, nextAmount, nextBillingCycle ?? 'MONTHLY');
    if (preview.balance !== 0) {
      throw new BillingError('Este cambio requiere revisar el ajuste con el club antes de confirmarlo.');
    }
    if (preview.balance !== Number(subscription.nextBalance) || preview.date.toISOString().slice(0, 10) !== parameters.startDateOfNewPlan) {
      throw new BillingError('El cálculo de Flow cambió. Revisa una nueva propuesta antes de confirmar.');
    }
    const result = await flowRequest<FlowPlanChange>('subscription/changePlan', parameters, 'POST');
    if (result.new_plan_id !== subscription.nextFlowPlanId || Number(result.new_amount) !== subscription.nextAmount) {
      throw new BillingError('Actualiza el estado para comprobar el cambio enviado a Flow.');
    }
    const confirmedAt = new Date();
    await prisma.billingSubscription.update({ where: { id }, data: { nextConfirmedAt: confirmedAt } });
    await syncSubscription({ ...subscription, nextConfirmedAt: confirmedAt });
}

export async function confirmPlanChange(id: string) {
  return withSubscription(id, async (subscription) => {
    await syncSubscription(subscription);
    subscription = { ...await prisma.billingSubscription.findUniqueOrThrow({ where: { id } }), user: subscription.user };
    if (!subscription.nextConfirmedAt) await applyProviderPlanChange(subscription);
  });
}

export async function cancelPlanChange(id: string) {
  return withSubscription(id, async (subscription) => {
    const remote = await syncSubscription(subscription);
    subscription = { ...await prisma.billingSubscription.findUniqueOrThrow({ where: { id } }), user: subscription.user };
    if (!subscription.nextFlowPlanId) return;
    if (subscription.flowSubscriptionId && subscription.nextConfirmedAt && remote.new_plan_scheduled_change_date) {
      await flowRequest('subscription/changePlanCancel', { subscriptionId: subscription.flowSubscriptionId }, 'POST');
    }
    await prisma.billingSubscription.update({ where: { id }, data: clearPlanChange });
    await syncSubscription({ ...subscription, ...clearPlanChange });
  });
}

type AdminPaymentChange = { subscriptionId: string; invoiceId: string; corrected: boolean };
type AdminTermsOutcome = 'terms-update' | 'terms-renewal-updated' | 'terms-scheduled' | 'terms-approval' |
  'terms-provider-pending' | 'payment-link-pending' | AdminPaymentChange;

async function cancelOriginalFirstCharge(subscription: LockedSubscription, flowInvoiceId: number | null) {
  let providerId = subscription.flowSubscriptionId;
  if (!providerId && subscription.flowCustomerId && subscription.flowPlanId) {
    const recovered = await findFlowItem<FlowSubscription>('customer/getSubscriptions', { customerId: subscription.flowCustomerId },
      (item) => item.planId === subscription.flowPlanId &&
        (!item.external_subscription_id || item.external_subscription_id === subscription.id));
    providerId = recovered?.subscriptionId ?? null;
  }
  if (!providerId) {
    if (flowInvoiceId !== null) throw new BillingError('Revisa en Flow el cobro anterior antes de corregirlo.');
    return null;
  }

  const scope = { ...subscription, flowSubscriptionId: providerId };
  const parameters = { subscriptionId: providerId };
  function verifyOriginal(remote: FlowSubscription) {
    if (remote.subscriptionId !== providerId || remote.customerId !== subscription.flowCustomerId ||
        remote.planId !== subscription.flowPlanId || ![0, 1, 2, 4].includes(remote.status) ||
        !Array.isArray(remote.invoices) || remote.invoices.length > 1 ||
        remote.new_plan_scheduled_change_date || remote.cancel_at_period_end) {
      throw new BillingError('El contrato en Flow requiere revisión antes de corregir el primer cobro.');
    }
  }

  const remote = await flowRequest<FlowSubscription>('subscription/get', parameters);
  verifyOriginal(remote);
  const customer = await flowRequest<FlowCustomer>('customer/get', { customerId: remote.customerId });
  if (customer.customerId !== remote.customerId || customer.pay_mode === 'auto' || customer.last4CardDigits) {
    throw new BillingError('El atleta tiene un medio de cobro registrado. Revisa el cobro en Flow antes de corregirlo.');
  }
  if (remote.status !== 4 || remote.invoices.some((invoice) => invoice.status === 0)) {
    await assertFlowCallbacksReachable(await getFlowCallbackOrigin(getFlowConfiguration()), 'renewal');
  }

  const [invoice] = remote.invoices;
  if (flowInvoiceId !== null && invoice?.id !== flowInvoiceId) {
    throw new BillingError('La mensualidad de Flow cambió. Revisa el cobro antes de corregirlo.');
  }
  if (invoice) {
    const invoiceParameters = { invoiceId: invoice.id };
    const before = await flowRequest<FlowInvoice>('invoice/get', invoiceParameters);
    verifyFlowInvoice(before, scope);
    if (before.id !== invoice.id || Number(before.amount) !== subscription.amount || before.status === 1 ||
        before.payment?.status === 2 || before.payment?.pending_info) {
      throw new BillingError('El primer cobro cambió o tiene un pago en verificación. Revisa el estado antes de corregirlo.');
    }
    if (before.status === 0) {
      await flowRequest('invoice/cancel', invoiceParameters, 'POST');
      const canceled = await flowRequest<FlowInvoice>('invoice/get', invoiceParameters);
      verifyFlowInvoice(canceled, scope);
      if (canceled.id !== invoice.id || canceled.status !== 2 || canceled.payment?.status === 2 || canceled.payment?.pending_info) {
        throw new BillingError('Flow todavía no confirma la anulación del cobro anterior. Reintenta la corrección.');
      }
    }
  }

  if (remote.status !== 4) await flowRequest('subscription/cancel', { ...parameters, at_period_end: 0 }, 'POST');
  const closed = await flowRequest<FlowSubscription>('subscription/get', parameters);
  verifyOriginal(closed);
  if (closed.status !== 4 || closed.invoices.some((item) => item.id !== invoice?.id || item.status !== 2 ||
      item.payment?.status === 2 || item.payment?.pending_info)) {
    throw new BillingError('Flow todavía no confirma el cierre del cobro anterior. Reintenta la corrección.');
  }
  return { id: providerId, invoiceId: invoice?.id ?? null };
}

async function replaceFirstAdminCharge(subscription: LockedSubscription, actorId: string,
  plan: Awaited<ReturnType<typeof readCommercialPlan>>, terms: BillingCommercialTerms) {
  if (!subscription.startedOn || !subscription.providerStartDate || !subscription.user.email ||
      subscription.paidUntil || subscription.autoRenew || subscription.cardLast4 || subscription.authorizedAt || subscription.registerToken ||
      subscription.cancelAtPeriodEnd || subscription.nextFlowPlanId || subscription.nextCommercialTerms || subscription.providerReplacementPending) {
    throw new BillingError('Solo se puede corregir directamente el primer cobro manual sin pagos ni cambios en curso.');
  }

  const { id, userId, environment, startedOn, providerStartDate } = subscription;
  const [invoices, linkedCheckouts] = await Promise.all([
    prisma.billingInvoice.findMany({ where: { subscriptionId: id, environment } }),
    prisma.billingCheckout.count({ where: { environment, OR: [{ subscriptionId: id }, { replacesSubscriptionId: id }] } }),
  ]);
  const [invoice] = invoices;
  if (invoices.length !== 1 || !invoice.isObligation || !['PENDING', 'CANCELED'].includes(invoice.status) ||
      invoice.amount !== subscription.amount || invoice.adminAdjustmentKind || invoice.paidAt || invoice.flowOrder || invoice.reviewReason || linkedCheckouts) {
    throw new BillingError('El cobro anterior tiene movimientos o ajustes. Revísalo antes de corregir el importe.');
  }

  getFlowConfiguration();
  const previous = await cancelOriginalFirstCharge(subscription, invoice.flowInvoiceId);
  if (!previous && invoice.checkoutUrl) throw new BillingError('Revisa el enlace anterior en Flow antes de corregir el cobro.');
  return prisma.$transaction(async (tx): Promise<AdminPaymentChange> => {
    await lockBillingAccount(tx, userId, environment);
    const closedAt = new Date();
    await tx.billingInvoice.update({ where: { id: invoice.id }, data: {
      status: 'CANCELED', checkoutUrl: null, flowInvoiceId: previous?.invoiceId ?? invoice.flowInvoiceId,
    } });
    await tx.billingSubscription.update({ where: { id }, data: {
      closedAt, cancelAtPeriodEnd: false, ...(previous && { flowSubscriptionId: previous.id, providerEndedAt: closedAt }),
    } });
    const replacement = await tx.billingSubscription.create({ data: {
      userId, environment, planId: plan.id, planName: plan.name, amount: plan.amount, commercialTerms: terms,
      startedOn, providerStartDate, billingCycle: plan.cycle,
      invoices: { create: initialObligation(environment, plan, providerStartDate) },
    }, select: { id: true, invoices: { select: { id: true } } } });
    const [replacementInvoice] = replacement.invoices;
    await tx.billingEvent.create({ data: {
      userId, environment, actorId, reference: replacementInvoice.id, kind: 'Primer cobro corregido',
      detail: { previousSubscriptionId: id, previousInvoiceId: invoice.id, before: invoice.amount, amount: plan.amount },
    } });
    return { subscriptionId: replacement.id, invoiceId: replacementInvoice.id, corrected: true };
  });
}

export async function editAdminSubscription(id: string, actorId: string, selection: CommercialSelection, startsOn: Date | null) {
  return withSubscription(id, async (subscription): Promise<AdminTermsOutcome> => {
    if (subscription.closedAt) throw new BillingError('La suscripción ya finalizó.');
    const plan = await readCommercialPlan(prisma, selection, subscription.billingCycle);
    if (subscription.startedOn && !subscription.paidUntil && subscription.amount > 0 && plan.amount > 0 &&
        (subscription.planId !== plan.id || subscription.amount !== plan.amount)) {
      return replaceFirstAdminCharge(subscription, actorId, plan, selection.terms);
    }
    const event = {
      userId: subscription.userId, environment: subscription.environment, actorId, reference: id,
      detail: { plan: plan.name, previousPlan: subscription.planName, before: subscription.amount, amount: plan.amount, terms: selection.terms },
    };
    const today = new Date(billingToday() + 'T00:00:00Z');
    const local = !subscription.flowSubscriptionId && !subscription.flowCustomerId && (subscription.amount === 0 || !subscription.paidUntil);
    if (local) {
      const firstCharge = subscription.amount === 0 ? startsOn : subscription.providerStartDate;
      if (plan.amount > 0) {
        if (!subscription.user.email || !firstCharge || (subscription.amount === 0 && firstCharge < today)) {
          throw new BillingError('El atleta necesita un correo y una fecha válida para el primer cobro.');
        }
        getFlowConfiguration();
      }
      const updated = await prisma.$transaction(async (tx) => {
        await lockBillingAccount(tx, subscription.userId, subscription.environment);
        const draft = await tx.billingInvoice.findFirst({ where: { subscriptionId: id, environment: subscription.environment,
          status: 'PENDING', flowInvoiceId: null, isObligation: true } });
        let newInvoiceId: string | null = null;
        if (plan.amount > 0 && firstCharge) {
          const data = initialObligation(subscription.environment, plan, firstCharge);
          if (draft) await tx.billingInvoice.update({ where: { id: draft.id }, data });
          else {
            const created = await tx.billingInvoice.create({ data: { ...data, subscriptionId: id }, select: { id: true } });
            newInvoiceId = created.id;
          }
        } else if (draft) {
          await tx.billingInvoice.update({ where: { id: draft.id }, data: { status: 'CANCELED' } });
        }
        await tx.billingEvent.create({ data: { ...event, kind: 'Condiciones actualizadas' } });
        const updatedSubscription = await tx.billingSubscription.update({ where: { id }, data: {
          planId: plan.id, planName: plan.name, amount: plan.amount, commercialTerms: selection.terms,
          providerStartDate: plan.amount > 0 ? firstCharge : null,
        } });
        return { subscription: updatedSubscription, newInvoiceId };
      });
      if (updated.newInvoiceId) return { subscriptionId: id, invoiceId: updated.newInvoiceId, corrected: false };
      if (plan.amount > 0) {
        try {
          await syncSubscription(await ensureProviderSubscription({ ...updated.subscription, user: subscription.user }));
        } catch {
          return 'payment-link-pending';
        }
      }
      return 'terms-update';
    }

    subscription = await ensureProviderSubscription(subscription);
    const remote = await syncSubscription(subscription);
    subscription = { ...await prisma.billingSubscription.findUniqueOrThrow({ where: { id } }), user: subscription.user };
    if (subscription.closedAt) throw new BillingError('Flow confirmó que la suscripción ya finalizó.');
    if (subscription.cancelAtPeriodEnd) throw new BillingError('La suscripción tiene una baja programada al vencer.');
    if (subscription.nextConfirmedAt) {
      const date = subscription.nextChangeDate ? ` para el ${formatBillingDate(subscription.nextChangeDate)}` : '';
      throw new BillingError(`Ya hay un cambio de tarifa confirmado en Flow${date}.`);
    }
    if (subscription.planId === plan.id && subscription.amount === plan.amount) {
      await prisma.$transaction([
        prisma.billingSubscription.update({ where: { id }, data: { commercialTerms: selection.terms } }),
        prisma.billingEvent.create({ data: { ...event, kind: 'Condiciones actualizadas' } }),
      ]);
      return 'terms-update';
    }
    if (!subscription.periodEnd) {
      if (subscription.autoRenew || subscription.cardLast4) {
        throw new BillingError('El atleta tiene una tarjeta registrada. El próximo importe requiere revisar su autorización de cobro.');
      }
      if (subscription.nextFlowPlanId || subscription.nextCommercialTerms || remote.new_plan_scheduled_change_date) {
        throw new BillingError('Ya hay un cambio pendiente para la próxima renovación.');
      }
      if (remote.invoices.length || await prisma.billingInvoice.count({ where: { subscriptionId: id, status: 'PENDING', isObligation: true } })) {
        throw new BillingError('La renovación ya tiene un cobro emitido. Ese cobro conserva el importe original.');
      }
      if (plan.amount <= 0 || remote.status !== 0 || !subscription.paidUntil || subscription.paidUntil < today ||
          !subscription.providerStartDate || subscription.providerStartDate <= today) {
        throw new BillingError('Flow aún no confirma una renovación futura a la que aplicar la nueva tarifa.');
      }
      const nextFlowPlanId = await ensureFlowPlan(subscription, plan);
      const pending = await prisma.$transaction(async (tx) => {
        await tx.billingEvent.create({ data: { ...event, kind: 'Cambio de tarifa solicitado para la próxima renovación' } });
        return tx.billingSubscription.update({ where: { id }, data: {
          nextPlanId: plan.id, nextPlanName: plan.name, nextAmount: plan.amount, nextBillingCycle: plan.cycle, nextFlowPlanId,
          nextChangeDate: subscription.providerStartDate, nextCommercialTerms: selection.terms, providerReplacementPending: true,
          lastSyncedAt: null, // Si Flow no responde, la conciliación vuelve a intentar primero esta renovación.
        } });
      });
      try {
        await finishProviderRenewalReplacement({ ...pending, user: subscription.user });
        return 'terms-renewal-updated';
      } catch (error) {
        const saved = await prisma.billingSubscription.findUniqueOrThrow({ where: { id }, select: { providerReplacementPending: true } });
        if (!saved.providerReplacementPending) throw error;
        return 'terms-provider-pending';
      }
    }
    if (selection.terms === 'SCHOLARSHIP') {
      if (subscription.nextFlowPlanId || !subscription.paidUntil || subscription.paidUntil < today ||
          await prisma.billingInvoice.count({ where: { subscriptionId: id, status: 'PENDING', isObligation: true } })) {
        throw new BillingError('Para programar la beca, la suscripción debe estar al día y sin otros cambios pendientes.');
      }
      const nextChangeDate = new Date(subscription.paidUntil.getTime() + 86_400_000);
      const data = { ...clearPlanChange, nextPlanId: plan.id, nextPlanName: plan.name, nextAmount: 0,
        nextChangeDate, nextCommercialTerms: 'SCHOLARSHIP' as const };
      await prisma.$transaction([
        prisma.billingSubscription.update({ where: { id }, data }),
        prisma.billingEvent.create({ data: { ...event, kind: 'Beca solicitada', detail: { ...event.detail, start: nextChangeDate.toISOString().slice(0, 10) } } }),
      ]);
      await flowRequest('subscription/cancel', { subscriptionId: subscription.flowSubscriptionId!, at_period_end: 1 }, 'POST');
      const remote = await syncSubscription({ ...subscription, ...data }, { explicitCancellation: true });
      if (!remote.cancel_at_period_end && remote.status !== 4) throw new BillingError('Flow todavía no confirma el cambio a beca.');
      return 'terms-scheduled';
    }
    if (subscription.nextCommercialTerms === 'SCHOLARSHIP') throw new BillingError('Primero verifica el cambio a beca pendiente con Flow.');
    const prepared = await prepareProviderPlanChange(subscription, plan, selection.terms);
    await prisma.billingEvent.create({ data: { ...event, kind: 'Cambio comercial propuesto' } });
    if (subscription.autoRenew) return 'terms-approval';
    await applyProviderPlanChange(prepared);
    return 'terms-scheduled';
  });
}

export async function endAdminSubscription(id: string, actorId: string) {
  return withSubscription(id, async (subscription) => {
    if (subscription.closedAt) return;
    if (!subscription.flowSubscriptionId && subscription.flowCustomerId && subscription.flowPlanId) {
      const remote = await findFlowItem<FlowSubscription>('customer/getSubscriptions', { customerId: subscription.flowCustomerId },
        (item) => item.planId === subscription.flowPlanId);
      if (remote?.subscriptionId) {
        await prisma.billingSubscription.update({ where: { id }, data: { flowSubscriptionId: remote.subscriptionId } });
        subscription = { ...subscription, flowSubscriptionId: remote.subscriptionId };
      }
    }
    if (subscription.flowSubscriptionId) {
      subscription = { ...subscription, ...(subscription.nextCommercialTerms === 'SCHOLARSHIP' && clearPlanChange) };
      const remote = await syncSubscription(subscription, { endingActorId: actorId });
      if (remote.status !== 4) {
        await flowRequest('subscription/cancel', { subscriptionId: subscription.flowSubscriptionId!, at_period_end: 0 }, 'POST');
        const confirmed = await syncSubscription(subscription, { endingActorId: actorId });
        if (confirmed.status !== 4) throw new BillingError('Flow todavía no confirma la baja.');
      }
      return;
    }
    const closedAt = new Date();
    await prisma.$transaction(async (tx) => {
      await lockBillingAccount(tx, subscription.userId, subscription.environment);
      await tx.billingSubscription.update({ where: { id }, data: {
        closedAt, autoRenew: false, authorizedAt: null, registerToken: null, ...clearPlanChange,
      } });
      await tx.billingEvent.create({ data: {
        userId: subscription.userId, environment: subscription.environment, actorId, reference: id, kind: 'Baja administrativa',
        detail: { plan: subscription.planName, date: closedAt.toISOString() },
      } });
      await recordBillingNotice(tx, subscription, 'ended', { paidUntil: subscription.paidUntil });
    });
  });
}

export async function sendPendingReceipts(subscriptionId?: string) {
  const claimable = { OR: [{ notificationClaimedAt: null }, { notificationClaimedAt: { lt: new Date(Date.now() - 5 * 60_000) } }] };
  const invoices = await prisma.billingInvoice.findMany({
    where: { subscriptionId, environment: getFlowEnvironment(), isObligation: true, status: 'PAID', notificationSentAt: null,
      subscription: { user: { email: { not: null } } }, ...claimable },
    include: { subscription: { select: { user: { select: receiptUserSelect } } } },
    orderBy: [{ paidAt: 'asc' }, { id: 'asc' }], take: subscriptionId ? 5 : 20,
  }).catch(() => {
    console.error('[payment-confirmed] No se pudieron consultar los comprobantes pendientes.');
    return [];
  });
  for (const invoice of invoices) {
    const email = invoice.subscription.user.email;
    if (!email) continue;
    try {
      const origin = getTrustedAppOrigin();
      if (!origin) return;
      const now = new Date();
      const claimed = await prisma.billingInvoice.updateMany({
        where: { id: invoice.id, notificationSentAt: null, ...claimable },
        data: { notificationClaimedAt: now },
      });
      if (!claimed.count) continue;
      const url = new URL('/perfil/mensualidades/comprobantes/' + encodeURIComponent(invoice.id), origin).href;
      const receipt = billingReceiptFile(invoice);
      const message = renderPaymentReceiptEmail({ ...receipt.summary, url });
      const sent = await sendEmail({ to: email, ...message, logLabel: 'payment-confirmed', devUrl: url,
        attachments: [{ filename: receipt.filename, content: await receipt.render(), contentType: 'application/pdf' }] });
      if (sent) await prisma.billingInvoice.updateMany({ where: { id: invoice.id, notificationClaimedAt: now },
        data: { notificationSentAt: new Date(), notificationClaimedAt: null } });
    } catch {
      console.error('[payment-confirmed] No se pudo enviar la confirmación de pago.');
    }
  }
}
