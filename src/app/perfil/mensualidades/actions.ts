'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireActiveUser } from '@/lib/authz';
import { billingCountry, billingRegions } from '@/lib/billing-address';
import { additionalCardNotice, billingToday, isBillingCycle, renewalNotice } from '@/lib/billing-format';
import { isAdditionalCardId, recoverAdditionalCard, removeAdditionalCard } from '@/lib/billing-payment-methods';
import { prisma } from '@/lib/prisma';
import { consumeRateLimit } from '@/lib/rate-limit';
import { BillingError, FlowApiError, FlowCallbackUnavailableError, getFlowEnvironment } from '@/lib/flow';
import { beginBillingCheckout, checkoutResultPath, verifyCheckoutWithFlow } from '@/lib/billing-checkout';
import {
  cancelPlanChange, cancelSubscription, confirmPlanChange, preparePlanChange,
  recoverBillingCardRegistration, refreshSubscription, registerBillingCard, removeBillingCard,
} from '@/lib/billing';

const page = '/perfil/mensualidades';
const paymentUnavailable = 'El pago en línea no está disponible en este momento.';
function withMessage(destination: string, key: 'error' | 'notice', message: string) {
  return destination + (destination.includes('?') ? '&' : '?') + key + '=' + encodeURIComponent(message);
}

function checkoutPage(planId: string, cycle: FormDataEntryValue | null) {
  const query = new URLSearchParams({ plan: planId });
  if (isBillingCycle(cycle)) query.set('cycle', cycle);
  return page + '?' + query.toString();
}

async function authorize(destination: string) {
  const user = await requireActiveUser(destination);
  const rate = consumeRateLimit({ scope: 'billing-user', identifiers: [user.id], limit: 20, windowMs: 5 * 60_000 });
  if (!rate.allowed) redirect(withMessage(destination, 'error', 'Espera unos minutos antes de realizar otra operación.'));
  return user;
}

function failure(error: unknown, destination: string) {
  if (!(error instanceof BillingError)) console.error('[billing] No se pudo completar la operación.');
  const message = error instanceof FlowCallbackUnavailableError ? paymentUnavailable :
    'No pudimos completar la operación. Inténtalo nuevamente en unos minutos.';
  redirect(withMessage(destination, 'error', message));
}

async function ownedAction(
  form: FormData,
  operation: (id: string) => Promise<void | string>,
  message: string,
  destinationPage = page,
) {
  const user = await authorize(destinationPage);
  let destination: string | void = undefined;
  try {
    const subscription = await prisma.billingSubscription.findFirst({
      where: { id: String(form.get('subscriptionId') ?? ''), userId: user.id, environment: getFlowEnvironment() },
    });
    if (!subscription) throw new BillingError('La suscripción no está disponible para tu cuenta.');
    destination = await operation(subscription.id);
  } catch (error) {
    failure(error, destinationPage);
  }
  revalidatePath(page);
  revalidatePath('/admin/pagos');
  revalidatePath('/admin/pagos/bajas');
  redirect(destination || withMessage(destinationPage, 'notice', message));
}

async function payableInvoice(subscriptionId: string) {
  return prisma.billingInvoice.findFirst({
    where: {
      subscriptionId, environment: getFlowEnvironment(), status: 'PENDING', isObligation: true,
      adminAdjustmentKind: null, subscription: { autoRenew: false, closedAt: null, providerEndedAt: null },
    },
    orderBy: [{ periodStart: 'asc' }, { id: 'asc' }], select: { id: true },
  });
}

export async function startMySubscription(form: FormData) {
  const user = await authorize(page);
  const environment = getFlowEnvironment();
  const planId = String(form.get('planId') ?? '');
  const cycle = form.get('billingCycle');
  const subscription = await prisma.billingSubscription.findFirst({
    where: { userId: user.id, environment },
    orderBy: { createdAt: 'desc' },
    select: { id: true, paidUntil: true, billingCycle: true, planId: true, closedAt: true, autoRenew: true, providerEndedAt: true },
  });
  if (subscription?.paidUntil && subscription.paidUntil.toISOString().slice(0, 10) >= billingToday()) {
    if (subscription.planId === planId && subscription.billingCycle === cycle) {
      const paid = await prisma.billingCheckout.findFirst({ where: { userId: user.id, environment, subscriptionId: subscription.id,
        status: 'PAID', planId, billingCycle: subscription.billingCycle }, select: { id: true } });
      if (paid) redirect(checkoutResultPath(paid.id));
    }
    redirect(withMessage(page, 'notice', 'Ya tienes una suscripción activa.'));
  }
  const destination = checkoutPage(planId, cycle);
  if (!isBillingCycle(cycle) || form.get('terms') !== 'on') {
    redirect(withMessage(destination, 'error', 'Elige el período y acepta las condiciones del plan para continuar.'));
  }
  let details;
  try {
    if (!user.email) throw new BillingError('Tu cuenta necesita un correo para continuar con el pago.');
    details = readBillingDetails(form, true);
  } catch (error) {
    redirect(withMessage(destination, 'error', error instanceof BillingError ? error.message : 'Revisa los datos de facturación.'));
  }
  let paymentDestination: string;
  try {
    await saveBillingDetails(user.id, details);
    revalidatePath('/perfil');
    if (subscription?.paidUntil && !subscription.closedAt && !subscription.autoRenew && !subscription.providerEndedAt &&
        subscription.planId === planId && subscription.billingCycle === cycle) {
      await refreshSubscription(subscription.id);
      const invoice = await payableInvoice(subscription.id);
      paymentDestination = invoice ? page + '/pagar/' + invoice.id : withMessage(page, 'notice', 'Tu próxima renovación aún no está disponible.');
    } else {
      paymentDestination = await beginBillingCheckout(user, planId, Number(form.get('amount')), cycle);
    }
  } catch (error) {
    if (error instanceof FlowCallbackUnavailableError) redirect(withMessage(destination, 'error', paymentUnavailable));
    const diagnostic = error instanceof FlowApiError ? { status: error.status, code: error.providerCode }
      : { reason: error instanceof BillingError ? error.message : error instanceof Error ? error.name : 'unknown' };
    console.warn('[billing] No se pudo iniciar el pago.', diagnostic);
    redirect(destination + '&payment=failed');
  }
  revalidatePath(page);
  revalidatePath('/admin/pagos');
  redirect(paymentDestination!);
}

export async function refreshMyCheckout(form: FormData) {
  const user = await authorize(page);
  const id = String(form.get('id') ?? '');
  const checkout = await prisma.billingCheckout.findFirst({ where: { id, userId: user.id, environment: getFlowEnvironment() }, select: { id: true } });
  if (!checkout) redirect(page);
  try {
    await verifyCheckoutWithFlow(checkout.id);
  } catch {
    redirect(withMessage(checkoutResultPath(checkout.id), 'notice', 'La confirmación sigue pendiente. Vuelve a consultar en unos minutos.'));
  }
  redirect(checkoutResultPath(checkout.id));
}

function readBillingDetails(form: FormData, required = false, structured = required) {
  function read(key: string, maxLength: number) {
    const value = form.get(key);
    if (value === null && structured && !required) return null;
    if (typeof value !== 'string' || value.trim().length > maxLength || (required && !value.trim())) {
      throw new BillingError('Completa todos los datos de facturación para continuar.');
    }
    return value.trim() || null;
  }
  const data = {
    name: read('billingName', 120), address: read('billingAddress', 200), city: read('billingCity', 100),
    ...(required || form.has('billingRegion') ? { region: read('billingRegion', 100) } : {}), country: read('billingCountry', 100),
  };
  if (structured && data.country) {
    const country = billingCountry(data.country ?? '');
    if (!country) throw new BillingError('Selecciona un país de la lista.');
    if (country.code === 'CL' && (required || data.region || data.city) &&
        !billingRegions.some(({ name, communes }) => name === data.region && (!data.city || communes.includes(data.city)))) {
      throw new BillingError('Selecciona una comuna que pertenezca a la región indicada.');
    }
    data.country = country.name;
  }
  return data;
}

async function saveBillingDetails(userId: string, data: ReturnType<typeof readBillingDetails>) {
  await prisma.billingProfile.upsert({ where: { userId }, update: data, create: { userId, ...data } });
}

export async function updateBillingDetails(form: FormData) {
  const user = await authorize('/perfil');
  try {
    await saveBillingDetails(user.id, readBillingDetails(form));
  } catch {
    redirect('/perfil?facturacion=error#facturacion');
  }
  revalidatePath('/perfil');
  revalidatePath(page);
  redirect('/perfil?facturacion=guardada#facturacion');
}

export async function updateMonthlyBillingDetails(
  _previous: { ok: boolean } | null, form: FormData,
): Promise<{ ok: boolean }> {
  const user = await authorize(page);
  try {
    await saveBillingDetails(user.id, readBillingDetails(form, false, true));
  } catch {
    return { ok: false };
  }
  revalidatePath('/perfil');
  revalidatePath(page);
  return { ok: true };
}

export async function refreshMySubscription(form: FormData) {
  return ownedAction(form, refreshSubscription, 'Estado de la suscripción actualizado.');
}

export async function payMyOverduePlan(form: FormData) {
  return ownedAction(form, async (id) => {
    await refreshSubscription(id);
    const invoice = await payableInvoice(id);
    return invoice ? page + '/pagar/' + invoice.id : undefined;
  }, 'Tu próxima renovación aún no está disponible.');
}

export async function recoverMyBillingCard() {
  const user = await requireActiveUser(page);
  const rate = consumeRateLimit({ scope: 'billing-card-recovery', identifiers: [user.id], limit: 10, windowMs: 60_000 });
  if (!rate.allowed) return false;
  const subscription = await prisma.billingSubscription.findFirst({
    where: { userId: user.id, environment: getFlowEnvironment(), closedAt: null, cancelAtPeriodEnd: false, registerToken: { not: null } },
    select: { id: true },
  });
  if (!subscription) return false;
  let recovered: boolean;
  try {
    recovered = await recoverBillingCardRegistration(subscription.id);
  } catch {
    return false;
  }
  if (recovered) {
    revalidatePath(page);
    revalidatePath('/admin/pagos');
  }
  return recovered;
}

export async function recoverMyAdditionalCard() {
  const user = await requireActiveUser(page);
  const rate = consumeRateLimit({ scope: 'billing-additional-card-recovery', identifiers: [user.id], limit: 10, windowMs: 60_000 });
  if (!rate.allowed) return false;
  const recovered = await recoverAdditionalCard(user.id).catch(() => false);
  if (recovered) revalidatePath(page);
  return recovered;
}

export async function enableAutoRenew(form: FormData) {
  const cycle = form.get('billingCycle');
  if (form.get('consent') !== 'on' || !isBillingCycle(cycle)) {
    await requireActiveUser(page);
    redirect(withMessage(page, 'error', 'No pudimos iniciar el registro de la tarjeta.'));
  }
  const useRegisteredCard = form.get('card') === 'linked';
  const addWhenLinked = form.get('card') === 'add';
  return ownedAction(form, (id) => registerBillingCard(id, Number(form.get('amount')), cycle, useRegisteredCard, { addWhenLinked }),
    addWhenLinked ? additionalCardNotice : renewalNotice.enabled);
}

export async function disableAutoRenew(form: FormData) {
  return ownedAction(form, removeBillingCard, renewalNotice.disabled);
}

export async function removeMyBillingCard(form: FormData) {
  const id = String(form.get('subscriptionId') ?? '');
  if (isAdditionalCardId(id)) {
    const user = await authorize(page);
    try {
      await removeAdditionalCard(id, user.id);
    } catch (error) {
      failure(error, page);
    }
    revalidatePath(page);
    redirect(withMessage(page, 'notice', 'Se eliminó el medio de pago.') + '#medios-de-pago');
  }
  return ownedAction(form, removeBillingCard, 'Se eliminó el medio de pago.');
}

export async function cancelMySubscription(form: FormData) {
  return ownedAction(form, cancelSubscription, 'Cancelación solicitada.');
}

export async function previewMyPlanChange(form: FormData) {
  const cycle = form.get('billingCycle');
  const selected = String(form.get('planId') ?? '');
  if (!isBillingCycle(cycle) || !selected || selected.length > 120) {
    await requireActiveUser(page);
    redirect(withMessage(page, 'error', 'Elige un plan y su período de facturación.'));
  }
  return ownedAction(form,
    async (id) => {
      const plan = await prisma.plan.findFirst({ where: { OR: [{ slug: selected }, { id: selected }] }, select: { id: true } });
      if (!plan) throw new BillingError('El plan no está disponible.');
      await preparePlanChange(id, plan.id, Number(form.get('amount')), cycle);
      return withMessage(page, 'notice', 'Revisa el cambio antes de confirmarlo.');
    }, '');
}

export async function confirmMyPlanChange(form: FormData) {
  if (form.get('terms') !== 'on') {
    await requireActiveUser(page);
    redirect(withMessage(page, 'error', 'Acepta los términos y el nuevo importe para confirmar el cambio.'));
  }
  return ownedAction(form, confirmPlanChange, 'Cambio de plan solicitado.');
}

export async function cancelMyPlanChange(form: FormData) {
  return ownedAction(form, cancelPlanChange, 'Cambio de plan cancelado.');
}
