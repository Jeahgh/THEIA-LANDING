import { randomUUID } from 'node:crypto';
import type { BillingPaymentMethod, Prisma } from '@/generated/prisma';
import { lockBillingAccount } from '@/lib/billing-account-lock';
import { assertFlowCallbacksReachable, BillingError, findFlowItem, flowRequest, getFlowCallbackOrigin, getFlowConfiguration, getFlowEnvironment, safeFlowCheckout, type FlowCustomer } from '@/lib/flow';
import { prisma } from '@/lib/prisma';

export function isAdditionalCardId(id: string) {
  return /^card_[a-f0-9]{32}$/.test(id);
}

async function verifiedCustomer(method: { id: string; flowCustomerId: string }) {
  const customer = await flowRequest<FlowCustomer>('customer/get', { customerId: method.flowCustomerId });
  if (customer.customerId !== method.flowCustomerId || customer.externalId !== method.id) {
    throw new BillingError('Flow devolvió otro medio de pago.');
  }
  return customer;
}

async function syncSavedCard(tx: Prisma.TransactionClient, method: BillingPaymentMethod) {
  if (method.cardLast4 || !method.registerToken || !method.flowCustomerId) return false;
  const status = await flowRequest<{ status: string | number; customerId: string }>('customer/getRegisterStatus', { token: method.registerToken });
  if (Number(status.status) !== 1 || status.customerId !== method.flowCustomerId) return false;
  const customer = await verifiedCustomer({ id: method.id, flowCustomerId: method.flowCustomerId });
  if (customer.pay_mode !== 'auto' || !customer.last4CardDigits || !/^\d{4}$/.test(customer.last4CardDigits)) return false;
  await tx.billingPaymentMethod.update({ where: { id: method.id }, data: {
    cardBrand: customer.creditCardType?.trim().slice(0, 50) || 'Tarjeta',
    cardLast4: customer.last4CardDigits,
    registerToken: null,
  } });
  return true;
}

export async function beginAdditionalCardRegistration(user: { id: string; name: string | null; email: string | null }) {
  if (!user.email) throw new BillingError('Tu cuenta necesita un correo para vincular una tarjeta.');
  const configuration = getFlowConfiguration();
  const environment = configuration.environment;
  const scope = { userId: user.id, environment };
  const email = user.email;
  const callbackOrigin = await getFlowCallbackOrigin(configuration);
  await assertFlowCallbacksReachable(callbackOrigin, 'card');

  const method = await prisma.$transaction(async (tx) => {
    await lockBillingAccount(tx, user.id, environment);
    return await tx.billingPaymentMethod.findFirst({ where: { ...scope, cardLast4: null } }) ??
      await tx.billingPaymentMethod.create({ data: { ...scope, id: 'card_' + randomUUID().replace(/-/g, '') } });
  });
  return prisma.$transaction(async (tx) => {
    await lockBillingAccount(tx, user.id, environment);
    const current = await tx.billingPaymentMethod.findUniqueOrThrow({ where: { id: method.id } });
    if (current.cardLast4 || await syncSavedCard(tx, current)) return;
    const name = user.name || 'Atleta THEIA';
    let customerId = current.flowCustomerId;
    if (!customerId) {
      const customer = await findFlowItem<FlowCustomer>('customer/list', { filter: name },
        (item) => item.externalId === current.id) ??
        await flowRequest<FlowCustomer>('customer/create', { externalId: current.id, name, email }, 'POST');
      if (!customer.customerId || customer.externalId !== current.id) throw new BillingError('Flow devolvió otro cliente.');
      customerId = customer.customerId;
    }
    const result = await flowRequest<{ url: string; token: string }>('customer/register', {
      customerId, url_return: callbackOrigin + '/api/payments/flow/' + current.id + '/card',
    }, 'POST');
    if (!/^[\w-]{10,250}$/.test(result.token)) throw new BillingError('Flow no pudo iniciar el registro.');
    const url = new URL(safeFlowCheckout(result.url));
    url.searchParams.set('token', result.token);
    await tx.billingPaymentMethod.update({ where: { id: current.id }, data: { flowCustomerId: customerId, registerToken: result.token } });
    return url.href;
  }, { timeout: 95_000 });
}

export async function confirmAdditionalCard(id: string, token: string) {
  const environment = getFlowEnvironment();
  const method = await prisma.billingPaymentMethod.findFirst({ where: { id, environment, registerToken: token } });
  if (!method) return false;
  return prisma.$transaction(async (tx) => {
    await lockBillingAccount(tx, method.userId, environment);
    const current = await tx.billingPaymentMethod.findFirst({ where: { id, environment, registerToken: token } });
    return current ? syncSavedCard(tx, current) : false;
  }, { timeout: 35_000 });
}

export async function recoverAdditionalCard(userId: string) {
  const method = await prisma.billingPaymentMethod.findFirst({
    where: { userId, environment: getFlowEnvironment(), cardLast4: null, registerToken: { not: null } },
    select: { id: true, registerToken: true },
  });
  return method?.registerToken ? confirmAdditionalCard(method.id, method.registerToken) : false;
}

export async function removeAdditionalCard(id: string, userId: string) {
  const environment = getFlowEnvironment();
  await prisma.$transaction(async (tx) => {
    await lockBillingAccount(tx, userId, environment);
    const method = await tx.billingPaymentMethod.findFirst({ where: { id, userId, environment, cardLast4: { not: null } } });
    if (!method?.flowCustomerId) throw new BillingError('No encontramos ese método de pago.');
    const reference = { id: method.id, flowCustomerId: method.flowCustomerId };
    const customer = await verifiedCustomer(reference);
    if (customer.last4CardDigits || customer.pay_mode === 'auto') {
      await flowRequest('customer/unRegister', { customerId: reference.flowCustomerId }, 'POST');
      const confirmed = await verifiedCustomer(reference);
      if (confirmed.last4CardDigits || confirmed.pay_mode === 'auto') throw new BillingError('Flow todavía no confirma que se quitó la tarjeta.');
    }
    await tx.billingPaymentMethod.delete({ where: { id } });
  }, { timeout: 50_000 });
}
