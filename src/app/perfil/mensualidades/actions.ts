'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireActiveUser } from '@/lib/authz';
import { prisma } from '@/lib/prisma';
import { consumeRateLimit } from '@/lib/rate-limit';
import { BillingError, getFlowEnvironment } from '@/lib/flow';
import {
  cancelPlanChange, cancelSubscription, confirmPlanChange, preparePlanChange,
  refreshSubscription, registerBillingCard, removeBillingCard, startSubscription,
} from '@/lib/billing';

const page = '/perfil/mensualidades';

async function authorize() {
  const user = await requireActiveUser(page);
  const rate = consumeRateLimit({ scope: 'billing-user', identifiers: [user.id], limit: 20, windowMs: 5 * 60_000 });
  if (!rate.allowed) redirect(page + '?error=' + encodeURIComponent('Espera unos minutos antes de realizar otra operación.'));
  return user;
}

function failure(error: unknown) {
  if (!(error instanceof BillingError)) console.error('[billing] No se pudo completar la operación.');
  const message = error instanceof BillingError ? error.message : 'No pudimos completar la operación. Actualiza el estado e inténtalo nuevamente.';
  redirect(page + '?error=' + encodeURIComponent(message));
}

async function ownedAction(
  form: FormData,
  operation: (id: string) => Promise<void | string>,
  message: string,
) {
  const user = await authorize();
  let destination: string | void = undefined;
  try {
    const subscription = await prisma.billingSubscription.findFirst({
      where: { id: String(form.get('subscriptionId') ?? ''), userId: user.id, environment: getFlowEnvironment() },
    });
    if (!subscription) throw new BillingError('La suscripción no está disponible para tu cuenta.');
    destination = await operation(subscription.id);
  } catch (error) {
    failure(error);
  }
  revalidatePath(page);
  revalidatePath('/admin/pagos');
  redirect(destination || page + '?notice=' + encodeURIComponent(message));
}

export async function startMySubscription(form: FormData) {
  const user = await authorize();
  try {
    await startSubscription(user.id, String(form.get('planId') ?? ''), Number(form.get('amount')));
  } catch (error) {
    failure(error);
  }
  revalidatePath(page);
  revalidatePath('/admin/pagos');
  redirect(page + '?notice=' + encodeURIComponent('Contratación preparada. Revisa y paga tu primera mensualidad.'));
}

export async function refreshMySubscription(form: FormData) {
  return ownedAction(form, refreshSubscription, 'Estado actualizado con Flow.');
}

export async function enableAutoRenew(form: FormData) {
  if (form.get('consent') !== 'on') {
    await requireActiveUser(page);
    redirect(page + '?error=' + encodeURIComponent('Confirma la autorización para el cobro mensual.'));
  }
  return ownedAction(form, (id) => registerBillingCard(id, Number(form.get('amount'))), 'Tarjeta registrada.');
}

export async function disableAutoRenew(form: FormData) {
  return ownedAction(form, removeBillingCard, 'Renovación automática desactivada. Puedes pagar cada período desde Flow.');
}

export async function cancelMySubscription(form: FormData) {
  return ownedAction(form, cancelSubscription, 'Cancelación enviada a Flow. Tu período pagado sigue disponible hasta su vencimiento.');
}

export async function previewMyPlanChange(form: FormData) {
  return ownedAction(form,
    (id) => preparePlanChange(id, String(form.get('planId') ?? ''), Number(form.get('amount'))),
    'Revisa el cambio calculado por Flow antes de confirmarlo.');
}

export async function confirmMyPlanChange(form: FormData) {
  return ownedAction(form, confirmPlanChange, 'Cambio de plan enviado a Flow.');
}

export async function cancelMyPlanChange(form: FormData) {
  return ownedAction(form, cancelPlanChange, 'Cambio de plan cancelado.');
}
