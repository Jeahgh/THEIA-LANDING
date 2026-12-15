'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireActiveUser } from '@/lib/authz';
import { billingRequestPlanScope, parseBillingRequest } from '@/lib/billing-requests';
import { getFlowEnvironment } from '@/lib/flow';
import { prisma } from '@/lib/prisma';
import { consumeRateLimit } from '@/lib/rate-limit';

export async function createBillingRequest(form: FormData) {
  const user = await requireActiveUser('/perfil/solicitudes');
  const data = parseBillingRequest(form);
  if (!data) redirect('/perfil/solicitudes?error=datos');
  const environment = getFlowEnvironment();
  const plan = await prisma.billingSubscription.findFirst({
    where: billingRequestPlanScope(user.id, environment),
    select: { id: true },
  });
  if (!plan) redirect('/perfil/solicitudes?error=sin-plan');
  const allowed = consumeRateLimit({ scope: 'billing-request', identifiers: [user.id], limit: 6, windowMs: 10 * 60_000 });
  if (!allowed.allowed) redirect('/perfil/solicitudes?error=limite');

  await prisma.billingRequest.create({ data: { ...data, userId: user.id, environment } });
  revalidatePath('/perfil/solicitudes');
  revalidatePath('/admin/pagos');
  redirect('/perfil/solicitudes?sent=1');
}
