import { createHash, randomUUID } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import type { BillingSubscription, Prisma } from '@/generated/prisma';
import {
  BillingError, findFlowItem, flowRequest, getFlowConfiguration, getFlowEnvironment,
  safeFlowCheckout, type FlowCustomer, type FlowPayment, type FlowPlan, type FlowSubscription,
} from '@/lib/flow';
import { flowDate, flowPaymentDate, paymentMatchesInvoice, verifyFlowInvoice } from '@/lib/billing-validation';
import { billingToday, formatBillingDate, formatClp } from '@/lib/billing-format';
import { getTrustedAppOrigin, sendEmail } from '@/lib/email-verification';

type LockedSubscription = BillingSubscription & {
  user: { name: string | null; email: string | null };
};

async function withSubscription<T>(id: string, operation: (subscription: LockedSubscription) => Promise<T>) {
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
    result = await operation(subscription);
  } finally {
    await prisma.billingSubscription.updateMany({
      where: { id, lockToken: token }, data: { lockToken: null, lockedUntil: null },
    });
  }
  await sendPendingReceipts(id);
  return result;
}

export async function readPurchasablePlan(planId: string, expectedAmount: number) {
  const plan = await prisma.plan.findFirst({ where: { id: planId, isActive: true } });
  if (!plan || plan.currency !== 'CLP' || plan.price < 350) {
    throw new BillingError('Selecciona un plan disponible con precio en CLP.');
  }
  if (plan.price !== expectedAmount) {
    throw new BillingError('El precio del plan cambió. Revisa el importe actualizado antes de continuar.');
  }
  return plan;
}

async function ensureFlowPlan(subscription: BillingSubscription, plan: { id: string; name: string; price: number }) {
  const configuration = getFlowConfiguration();
  const version = createHash('sha256').update(plan.id + ':' + plan.price + ':' + configuration.publicUrl).digest('hex').slice(0, 12);
  const planId = 'theia_' + subscription.id + '_' + version;
  let remote = await findFlowItem<FlowPlan>('plans/list', { filter: subscription.id },
    (item) => item.planId === planId);
  if (!remote) {
    remote = await flowRequest<FlowPlan>('plans/create', {
      planId, name: plan.name + ' · ' + subscription.id, amount: plan.price,
      currency: 'CLP', interval: 3, interval_count: 1, trial_period_days: 0,
      days_until_due: 0, charges_retries_number: 0,
      urlCallback: configuration.publicUrl + '/api/payments/flow/' + subscription.id + '/confirm',
    }, 'POST');
  }
  if (remote.planId !== planId || Number(remote.amount) !== plan.price || remote.currency !== 'CLP') {
    throw new BillingError('El plan de Flow no coincide con el importe confirmado.');
  }
  return planId;
}

async function ensureProviderSubscription(subscription: LockedSubscription) {
  if (subscription.flowSubscriptionId) return subscription;
  if (!subscription.user.email) throw new BillingError('Completa el correo de tu cuenta para contratar.');
  let customerId = subscription.flowCustomerId;
  if (!customerId) {
    const existing = await findFlowItem<FlowCustomer>('customer/list', {},
      (item) => item.externalId === subscription.id);
    const customer = existing ?? await flowRequest<FlowCustomer>('customer/create', {
      name: subscription.user.name || 'Atleta THEIA', email: subscription.user.email,
      externalId: subscription.id,
    }, 'POST');
    if (!customer.customerId || customer.externalId !== subscription.id) {
      throw new BillingError('No se pudo vincular tu cuenta con Flow.');
    }
    customerId = customer.customerId;
    await prisma.billingSubscription.update({ where: { id: subscription.id }, data: { flowCustomerId: customerId } });
  }

  const flowPlanId = subscription.flowPlanId ?? await ensureFlowPlan(subscription, {
    id: subscription.planId ?? subscription.id, name: subscription.planName, price: subscription.amount,
  });
  await prisma.billingSubscription.update({ where: { id: subscription.id }, data: { flowPlanId } });
  const existing = await findFlowItem<FlowSubscription>('customer/getSubscriptions', { customerId },
    (item) => item.planId === flowPlanId);
  const remote = existing ?? await flowRequest<FlowSubscription>('subscription/create', {
    customerId, planId: flowPlanId, trial_period_days: 0,
  }, 'POST');
  if (!remote.subscriptionId || remote.customerId !== customerId || remote.planId !== flowPlanId) {
    throw new BillingError('Flow no pudo confirmar la suscripción creada.');
  }
  const updated = await prisma.billingSubscription.update({
    where: { id: subscription.id }, data: { flowSubscriptionId: remote.subscriptionId },
  });
  return { ...updated, user: subscription.user };
}

export async function startSubscription(userId: string, planId: string, expectedAmount: number) {
  getFlowConfiguration();
  const plan = await readPurchasablePlan(planId, expectedAmount);
  let current = await prisma.billingSubscription.findFirst({
    where: { userId, environment: getFlowEnvironment(), closedAt: null },
  });
  if (current && current.planId !== plan.id) {
    throw new BillingError('Ya tienes una suscripción. Usa Cambiar plan desde Mis mensualidades.');
  }
  if (current && current.amount !== expectedAmount) {
    throw new BillingError('Ya existe una contratación con otro importe. Retómala o cancélala desde Mis mensualidades.');
  }
  if (!current) {
    const last = await prisma.billingSubscription.findFirst({
      where: { userId, environment: getFlowEnvironment() }, orderBy: { createdAt: 'desc' },
    });
    if (last?.paidUntil && last.paidUntil.toISOString().slice(0, 10) >= billingToday()) {
      throw new BillingError('Tu período actual sigue vigente. Podrás contratar al finalizarlo.');
    }
    try {
      current = await prisma.billingSubscription.create({
        data: { userId, environment: getFlowEnvironment(), planId: plan.id, planName: plan.name, amount: plan.price },
      });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
      throw new BillingError('Tu contratación ya está en curso. Actualiza el estado de la suscripción.');
    }
  }
  return refreshSubscription(current.id);
}

async function syncSubscription(subscription: LockedSubscription, expectedPayment?: FlowPayment) {
  if (!subscription.flowSubscriptionId) throw new BillingError('La contratación todavía está en preparación.');
  const remote = await flowRequest<FlowSubscription>('subscription/get', { subscriptionId: subscription.flowSubscriptionId });
  if (remote.subscriptionId !== subscription.flowSubscriptionId || remote.customerId !== subscription.flowCustomerId ||
      ![0, 1, 2, 4].includes(remote.status) || !Array.isArray(remote.invoices)) {
    throw new BillingError('La respuesta de Flow no corresponde a esta suscripción.');
  }
  if (expectedPayment && !remote.invoices.some((invoice) => paymentMatchesInvoice(expectedPayment, invoice))) {
    throw new BillingError('El pago notificado no corresponde a esta suscripción.');
  }
  const customer = await flowRequest<FlowCustomer>('customer/get', { customerId: subscription.flowCustomerId! });
  if (customer.customerId !== subscription.flowCustomerId) throw new BillingError('Flow devolvió otra cuenta.');
  const cardLast4 = /^\d{4}$/.test(customer.last4CardDigits ?? '') ? customer.last4CardDigits! : null;
  const changedPlan = remote.planId === subscription.nextFlowPlanId;
  if (remote.planId !== subscription.flowPlanId && !changedPlan) {
    throw new BillingError('El plan de Flow cambió. Revisa la suscripción antes de continuar.');
  }

  await prisma.$transaction(async (transaction) => {
    let paidUntil = subscription.paidUntil;
    for (const invoice of remote.invoices) {
      const dates = verifyFlowInvoice(invoice, subscription);
      const key = { environment: subscription.environment, flowInvoiceId: invoice.id };
      const previous = await transaction.billingInvoice.findUnique({ where: { environment_flowInvoiceId: key } });
      if (previous && previous.subscriptionId !== subscription.id) {
        throw new BillingError('El identificador de la mensualidad pertenece a otra cuenta.');
      }
      if (previous?.status === 'PAID') {
        if (Number(invoice.amount) !== previous.amount || dates.periodStart.getTime() !== previous.periodStart.getTime() ||
            dates.periodEnd.getTime() !== previous.periodEnd.getTime()) {
          throw new BillingError('El comprobante de un pago confirmado requiere revisión.');
        }
        if (!paidUntil || previous.periodEnd > paidUntil) paidUntil = previous.periodEnd;
        continue;
      }
      const paid = invoice.status === 1;
      if (paid && (!paidUntil || dates.periodEnd > paidUntil)) paidUntil = dates.periodEnd;
      const payment = invoice.payment;
      const data = {
        ...dates,
        planName: previous?.planName ?? (changedPlan ? subscription.nextPlanName! : subscription.planName),
        amount: Number(invoice.amount), currency: 'CLP',
        status: paid ? 'PAID' as const : invoice.status === 2 ? 'CANCELED' as const : 'PENDING' as const,
        flowOrder: payment?.flowOrder ? String(payment.flowOrder) : null,
        paidAt: paid && payment?.paymentData?.date ? flowPaymentDate(payment.paymentData.date) : null,
        paymentMethod: paid ? payment?.paymentData?.media ?? null : null,
        fee: paid && Number.isFinite(payment?.paymentData?.fee) ? payment!.paymentData!.fee : null,
        net: paid && Number.isFinite(payment?.paymentData?.balance) ? payment!.paymentData!.balance : null,
        checkoutUrl: !paid && invoice.status === 0 && invoice.paymentLink ? safeFlowCheckout(invoice.paymentLink) : null,
      };
      await transaction.billingInvoice.upsert({
        where: { environment_flowInvoiceId: key },
        create: { ...key, ...data, subscriptionId: subscription.id },
        update: data,
      });
    }
    const data: Prisma.BillingSubscriptionUpdateInput = {
      periodStart: remote.period_start ? flowDate(remote.period_start) : null,
      periodEnd: remote.period_end ? flowDate(remote.period_end) : null,
      paidUntil, cancelAtPeriodEnd: Boolean(remote.cancel_at_period_end),
      closedAt: remote.status === 4 ? subscription.closedAt ?? new Date() : null,
      cardLast4, cardBrand: cardLast4 ? customer.creditCardType ?? 'Tarjeta' : null,
      autoRenew: Boolean(cardLast4 && subscription.authorizedAt),
      lastSyncedAt: new Date(),
    };
    if (changedPlan) {
      const nextPlan = subscription.nextPlanId ? await transaction.plan.findUnique({ where: { id: subscription.nextPlanId } }) : null;
      data.plan = nextPlan ? { connect: { id: nextPlan.id } } : { disconnect: true };
      data.planName = subscription.nextPlanName!;
      data.amount = subscription.nextAmount!;
      data.flowPlanId = subscription.nextFlowPlanId;
      Object.assign(data, clearPlanChange);
    }
    if (subscription.nextFlowPlanId && remote.new_plan_scheduled_change_date) {
      data.nextConfirmedAt = subscription.nextConfirmedAt ?? new Date();
    }
    await transaction.billingSubscription.update({ where: { id: subscription.id }, data });
  });
  return remote;
}

export async function refreshSubscription(id: string) {
  return withSubscription(id, async (subscription) => {
    if (subscription.closedAt && !subscription.flowSubscriptionId) return;
    const ready = await ensureProviderSubscription(subscription);
    await syncSubscription(ready);
  });
}

export async function confirmFlowPayment(id: string, token: string) {
  return withSubscription(id, async (subscription) => {
    const payment = await flowRequest<FlowPayment>('payment/getStatus', { token });
    await syncSubscription(subscription, payment);
  });
}

export async function registerBillingCard(id: string, expectedAmount: number) {
  return withSubscription(id, async (subscription) => {
    if (!subscription.flowCustomerId || !subscription.flowSubscriptionId || subscription.closedAt || subscription.cancelAtPeriodEnd) {
      throw new BillingError('Primero contrata un plan y actualiza su estado.');
    }
    const authorizedAmount = subscription.nextConfirmedAt ? subscription.nextAmount : subscription.amount;
    if (!subscription.paidUntil || subscription.paidUntil.toISOString().slice(0, 10) < billingToday()) {
      throw new BillingError('Paga tu primera mensualidad antes de activar la renovación automática.');
    }
    if (expectedAmount !== authorizedAmount) throw new BillingError('El importe cambió. Revisa la autorización antes de continuar.');
    const configuration = getFlowConfiguration();
    const result = await flowRequest<{ url: string; token: string }>('customer/register', {
      customerId: subscription.flowCustomerId,
      url_return: configuration.publicUrl + '/api/payments/flow/' + id + '/card',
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

export async function confirmBillingCard(id: string, token: string) {
  return withSubscription(id, async (subscription) => {
    if (subscription.registerToken !== token || !subscription.authorizedAt) {
      throw new BillingError('El registro de tarjeta no corresponde a esta solicitud.');
    }
    const result = await flowRequest<{ status: string | number; customerId: string }>('customer/getRegisterStatus', { token });
    if (result.customerId !== subscription.flowCustomerId || Number(result.status) !== 1) {
      throw new BillingError('El registro de la tarjeta no fue aprobado.');
    }
    await syncSubscription(subscription);
  });
}

export async function removeBillingCard(id: string) {
  return withSubscription(id, async (subscription) => {
    if (!subscription.flowCustomerId) throw new BillingError('Actualiza el estado antes de continuar.');
    const customer = await flowRequest<FlowCustomer>('customer/get', { customerId: subscription.flowCustomerId });
    if (customer.customerId !== subscription.flowCustomerId) throw new BillingError('Flow devolvió otra cuenta.');
    if (customer.last4CardDigits) {
      await flowRequest('customer/unRegister', { customerId: subscription.flowCustomerId }, 'POST');
    }
    await syncSubscription(subscription);
    await prisma.billingSubscription.update({ where: { id }, data: { authorizedAt: null, registerToken: null } });
  });
}

export async function cancelSubscription(id: string) {
  return withSubscription(id, async (subscription) => {
    if (!subscription.flowSubscriptionId) {
      const recovered = subscription.flowCustomerId ? await findFlowItem<FlowSubscription>(
        'customer/getSubscriptions', { customerId: subscription.flowCustomerId },
        (item) => item.planId === subscription.flowPlanId,
      ) : null;
      if (!recovered) {
        await prisma.billingSubscription.update({ where: { id }, data: { closedAt: new Date() } });
        return;
      }
      await prisma.billingSubscription.update({ where: { id }, data: { flowSubscriptionId: recovered.subscriptionId } });
      subscription = { ...subscription, flowSubscriptionId: recovered.subscriptionId };
    }
    const remote = await syncSubscription(subscription);
    if (!remote.cancel_at_period_end && remote.status !== 4) {
      await flowRequest('subscription/cancel', {
        subscriptionId: subscription.flowSubscriptionId!, at_period_end: 1,
      }, 'POST');
      await syncSubscription(subscription);
    }
  });
}

const clearPlanChange = {
  nextPlanId: null, nextPlanName: null, nextAmount: null, nextFlowPlanId: null,
  nextChangeDate: null, nextBalance: null, nextConfirmedAt: null,
};

type FlowPlanChange = {
  start_date_of_new_plan: string;
  new_amount: string | number;
  new_plan_id: string;
  balance: string | number;
};

export async function preparePlanChange(id: string, planId: string, expectedAmount: number) {
  return withSubscription(id, async (subscription) => {
    await syncSubscription(subscription);
    subscription = { ...await prisma.billingSubscription.findUniqueOrThrow({ where: { id } }), user: subscription.user };
    if (!subscription.flowSubscriptionId || !subscription.periodEnd || subscription.closedAt ||
        subscription.cancelAtPeriodEnd || subscription.nextConfirmedAt) {
      throw new BillingError('Revisa el estado de la suscripción antes de cambiar de plan.');
    }
    const plan = await readPurchasablePlan(planId, expectedAmount);
    const nextFlowPlanId = await ensureFlowPlan(subscription, { id: plan.id, name: plan.name, price: plan.price });
    const date = subscription.periodEnd.toISOString().slice(0, 10);
    const preview = await flowRequest<FlowPlanChange>('subscription/changePlanPreview', {
      subscriptionId: subscription.flowSubscriptionId, newPlanId: nextFlowPlanId, startDateOfNewPlan: date,
    }, 'POST');
    if (preview.new_plan_id !== nextFlowPlanId || Number(preview.new_amount) !== plan.price ||
        !Number.isFinite(Number(preview.balance))) {
      throw new BillingError('Flow no pudo calcular el cambio de plan solicitado.');
    }
    await prisma.billingSubscription.update({
      where: { id }, data: {
        nextPlanId: plan.id, nextPlanName: plan.name, nextAmount: plan.price, nextFlowPlanId,
        nextChangeDate: flowDate(preview.start_date_of_new_plan), nextBalance: Number(preview.balance),
      },
    });
  });
}

export async function confirmPlanChange(id: string) {
  return withSubscription(id, async (subscription) => {
    await syncSubscription(subscription);
    subscription = { ...await prisma.billingSubscription.findUniqueOrThrow({ where: { id } }), user: subscription.user };
    if (subscription.nextConfirmedAt) return;
    if (!subscription.nextFlowPlanId || !subscription.nextChangeDate || !subscription.nextPlanId ||
        subscription.closedAt || subscription.cancelAtPeriodEnd) {
      throw new BillingError('Vuelve a preparar el cambio de plan.');
    }
    await readPurchasablePlan(subscription.nextPlanId, subscription.nextAmount!);
    const parameters = {
      subscriptionId: subscription.flowSubscriptionId!, newPlanId: subscription.nextFlowPlanId,
      startDateOfNewPlan: subscription.nextChangeDate.toISOString().slice(0, 10),
    };
    const preview = await flowRequest<FlowPlanChange>('subscription/changePlanPreview', parameters, 'POST');
    if (Number(preview.balance) !== Number(subscription.nextBalance) ||
        Number(preview.new_amount) !== subscription.nextAmount ||
        preview.start_date_of_new_plan.slice(0, 10) !== parameters.startDateOfNewPlan) {
      throw new BillingError('El cálculo de Flow cambió. Revisa una nueva propuesta antes de confirmar.');
    }
    const result = await flowRequest<FlowPlanChange>('subscription/changePlan', parameters, 'POST');
    if (result.new_plan_id !== subscription.nextFlowPlanId || Number(result.new_amount) !== subscription.nextAmount) {
      throw new BillingError('Actualiza el estado para comprobar el cambio enviado a Flow.');
    }
    await prisma.billingSubscription.update({ where: { id }, data: { nextConfirmedAt: new Date() } });
    await syncSubscription({ ...subscription, nextConfirmedAt: new Date() });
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

async function sendPendingReceipts(subscriptionId: string) {
  const invoices = await prisma.billingInvoice.findMany({
    where: { subscriptionId, status: 'PAID', notificationSentAt: null },
    include: { subscription: { include: { user: { select: { email: true } } } } },
    take: 20,
  });
  for (const invoice of invoices) {
    const email = invoice.subscription.user.email;
    if (!email) continue;
    const now = new Date();
    const claimed = await prisma.billingInvoice.updateMany({
      where: { id: invoice.id, notificationSentAt: null, OR: [
        { notificationClaimedAt: null }, { notificationClaimedAt: { lt: new Date(now.getTime() - 5 * 60_000) } },
      ] },
      data: { notificationClaimedAt: now },
    });
    if (!claimed.count) continue;
    try {
      const url = new URL('/perfil/mensualidades/comprobantes/' + invoice.id, getTrustedAppOrigin()!);
      const text = 'Tu mensualidad de THEIA está pagada. Importe ' + formatClp(invoice.amount) +
        ' CLP. Período ' + formatBillingDate(invoice.periodStart) + ' al ' + formatBillingDate(invoice.periodEnd) +
        '. Referencia de Flow ' + invoice.flowOrder + '. Comprobante ' + url.toString();
      const sent = await sendEmail({
        to: email, subject: 'THEIA · Mensualidad pagada',
        text, html: '<p>' + text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>',
        logLabel: 'payment-confirmed', devUrl: url.toString(),
      });
      await prisma.billingInvoice.update({
        where: { id: invoice.id },
        data: { notificationSentAt: sent ? now : null, notificationClaimedAt: null },
      });
    } catch {
      await prisma.billingInvoice.update({ where: { id: invoice.id }, data: { notificationClaimedAt: null } });
      console.error('[payment-confirmed] No se pudo enviar la confirmación de pago.');
    }
  }
}
