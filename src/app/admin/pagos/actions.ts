'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireAdmin } from '@/lib/authz';
import { prisma } from '@/lib/prisma';
import { cancelSubscription, refreshSubscription } from '@/lib/billing';
import { BillingError, getFlowEnvironment } from '@/lib/flow';
import { consumeRateLimit } from '@/lib/rate-limit';

export async function refreshAdminSubscription(form: FormData) {
  return runAdminOperation(form, refreshSubscription);
}

export async function cancelAdminSubscription(form: FormData) {
  return runAdminOperation(form, cancelSubscription);
}

async function runAdminOperation(form: FormData, operation: (id: string) => Promise<void>) {
  const actor = await requireAdmin('/admin/pagos');
  let message: string | null = null;
  try {
    const allowed = consumeRateLimit({ scope: 'billing-admin', identifiers: [actor.id], limit: 30, windowMs: 5 * 60_000 });
    if (!allowed.allowed) throw new BillingError('Espera antes de volver a consultar Flow.');
    const subscription = await prisma.billingSubscription.findFirst({
      where: { id: String(form.get('subscriptionId') ?? ''), environment: getFlowEnvironment() },
    });
    if (!subscription) throw new BillingError('La suscripción no está disponible.');
    await operation(subscription.id);
  } catch (error) {
    message = error instanceof BillingError ? error.message : 'No se pudo actualizar la suscripción.';
  }
  revalidatePath('/admin/pagos');
  revalidatePath('/perfil/mensualidades');
  redirect('/admin/pagos?' + (message ? 'error=' + encodeURIComponent(message) : 'updated=1'));
}
