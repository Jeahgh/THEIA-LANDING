'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireAdmin, requireBillingManager } from '@/lib/authz';
import { editAdminSubscription, endAdminSubscription, refreshSubscription } from '@/lib/billing';
import { billingAccountAvailable, enrollBillingAthlete, type CommercialSelection } from '@/lib/billing-enrollment';
import { billingToday, canReplaceExpiredSubscription, formatBillingDate, formatClp, isBillingCycle, isBillingOverdue, type BillingCycle } from '@/lib/billing-format';
import { getTrustedAppOrigin, renderOverduePaymentReminderEmail, sendEmail } from '@/lib/email-verification';
import { BillingError, getFlowEnvironment } from '@/lib/flow';
import { prisma } from '@/lib/prisma';
import { consumeRateLimit } from '@/lib/rate-limit';
import { adminPaymentReturn, athleteBillingHref, one, reportDate } from './payment-filters';

type State = { ok: boolean; message: string } | null;
const validId = /^[a-z0-9_-]{1,100}$/i;

function commercialSelection(form: FormData): CommercialSelection {
  const planId = one(form.get('planId'));
  const terms = form.get('terms');
  const amount = one(form.get('amount'));
  if (!validId.test(planId) || (terms !== 'CATALOGUE' && terms !== 'CUSTOM' && terms !== 'SCHOLARSHIP') ||
    (terms !== 'SCHOLARSHIP' && (!/^\d{1,10}$/.test(amount) || Number(amount) < 350 || Number(amount) > 2_147_483_647))) {
    throw new BillingError('Selecciona un plan y revisa el importe.');
  }
  return { planId, terms, amount: terms === 'SCHOLARSHIP' ? 0 : Number(amount) };
}

function checkLimit(actorId: string) {
  if (!consumeRateLimit({ scope: 'billing-admin', identifiers: [actorId], limit: 30, windowMs: 300_000 }).allowed) {
    throw new BillingError('Espera unos minutos antes de volver a intentarlo.');
  }
}

function refreshViews() {
  revalidatePath('/admin/pagos');
  revalidatePath('/perfil/mensualidades');
  revalidatePath('/perfil/solicitudes');
}

async function ownedActiveSubscription(form: FormData) {
  const id = one(form.get('subscriptionId'));
  const userId = one(form.get('athleteId'));
  if (!validId.test(id) || !validId.test(userId)) throw new BillingError('La suscripción no está disponible.');
  const subscription = await prisma.billingSubscription.findFirst({
    where: { id, userId, environment: getFlowEnvironment(), closedAt: null },
  });
  if (!subscription) throw new BillingError('La suscripción no está disponible.');
  return subscription;
}

export async function findRegistrationUsers(search: string) {
  await requireAdmin('/admin/pagos');
  const query = typeof search === 'string' ? search.trim().slice(0, 120) : '';
  if (!query) return [];
  const match = query.replace(/[\\%_]/g, '\\$&');
  const filter = { ...(query.length === 1 ? { startsWith: match } : { contains: match }), mode: 'insensitive' as const };
  const users = await prisma.user.findMany({
    where: { ...billingAccountAvailable(getFlowEnvironment(), new Date(billingToday() + 'T00:00:00Z')),
      OR: [{ name: filter }, { email: filter }],
    }, select: { id: true, name: true, email: true, image: true, createdAt: true },
    take: 20,
    orderBy: [{ name: 'asc' }, { email: 'asc' }, { id: 'asc' }],
  });
  return users.map(({ createdAt, ...user }) => ({ ...user, joinedOn: billingToday(createdAt) }));
}

async function notifyPayment(userId: string, subscriptionId: string, invoiceId?: string) {
  const environment = getFlowEnvironment();
  const invoice = await prisma.billingInvoice.findFirst({
    where: { environment, subscriptionId, ...(invoiceId && { id: invoiceId }),
      status: 'PENDING', isObligation: true, adminAdjustmentKind: null, amount: { gt: 0 },
      subscription: { userId, closedAt: null, autoRenew: false } },
    include: { subscription: { include: { user: { select: { name: true, email: true } } } } },
    orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
  });
  const origin = getTrustedAppOrigin();
  if (!invoice?.subscription.user.email || !origin) return false;
  const url = new URL('/perfil/mensualidades/pagar/' + invoice.id, origin).href;
  const text = `Hola ${invoice.subscription.user.name ?? 'atleta'}. Tu mensualidad de ${invoice.planName} es de ${formatClp(invoice.amount)} CLP. Vencimiento ${formatBillingDate(invoice.dueDate)}. Puedes pagar desde tu cuenta THEIA.`;
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return sendEmail({ to: invoice.subscription.user.email, subject: 'THEIA: Pago de mensualidad', text: text + '\n' + url,
    html: `<p>${escape(text)}</p><p><a href="${escape(url)}">Pagar mensualidad</a></p>`,
    logLabel: 'subscription-payment-link', devUrl: url });
}

export async function registerBillingAthlete(_previous: State, form: FormData): Promise<State> {
  const actor = await requireAdmin('/admin/pagos');
  return submitBillingEnrollment(form, actor.id);
}

export async function reactivateBillingAthlete(_previous: State, form: FormData): Promise<State> {
  const actor = await requireBillingManager('/admin/pagos/bajas');
  const id = one(form.get('previousSubscriptionId'));
  const cycle = form.get('billingCycle');
  if (!validId.test(id) || !isBillingCycle(cycle)) {
    return { ok: false, message: 'Revisa la suscripción y el período seleccionados.' };
  }
  return submitBillingEnrollment(form, actor.id, { id, cycle });
}

async function submitBillingEnrollment(form: FormData, actorId: string, previous?: { id: string; cycle: BillingCycle }): Promise<State> {
  const userId = one(form.get('athleteId'));
  const startsOn = reportDate(form.get('startsOn'));
  const backHref = previous ? undefined : adminPaymentReturn(form, 'atletas');
  const success = previous ? 'reactivated' : 'enrolled';
  let outcome: string = success;
  try {
    checkLimit(actorId);
    if (!validId.test(userId) || !startsOn) throw new BillingError('Selecciona la cuenta de usuario y la fecha de inicio.');
    const subscription = await enrollBillingAthlete(userId, actorId, commercialSelection(form), startsOn, previous);
    if (subscription.amount > 0) {
      try {
        await refreshSubscription(subscription.id);
      } catch {
        outcome = 'payment-link-pending';
      }
      if (form.get('sendLink') === 'on') {
        try {
          if (await notifyPayment(userId, subscription.id)) {
            if (outcome === success) outcome += '-email';
          } else if (outcome === success) outcome = 'payment-email-pending';
        } catch {
          if (outcome === success) outcome = 'payment-email-pending';
        }
      }
    }
  } catch (error) {
    return { ok: false, message: error instanceof BillingError ? error.message :
      previous ? 'No se pudo reactivar la suscripción.' : 'No se pudo registrar la suscripción.' };
  }
  refreshViews();
  if (previous) revalidatePath('/admin/pagos/bajas');
  redirect(athleteBillingHref(userId, backHref) + '&saved=' + outcome);
}

export async function saveBillingTerms(_previous: State, form: FormData): Promise<State> {
  const actor = await requireAdmin('/admin/pagos');
  let outcome: string;
  try {
    checkLimit(actor.id);
    const subscription = await ownedActiveSubscription(form);
    outcome = await editAdminSubscription(subscription.id, actor.id, commercialSelection(form), reportDate(form.get('startsOn')));
    refreshViews();
  } catch (error) {
    return { ok: false, message: error instanceof BillingError ? error.message : 'No se pudo actualizar la suscripción.' };
  }
  redirect(adminPaymentReturn(form, 'atletas') + '&saved=' + outcome);
}

export async function cancelBillingAthlete(_previous: State, form: FormData): Promise<State> {
  const actor = await requireBillingManager('/admin/pagos');
  let destination: string;
  try {
    checkLimit(actor.id);
    if (form.get('acknowledge') !== 'on') throw new BillingError('Confirma la baja para continuar.');
    const subscription = await ownedActiveSubscription(form);
    await endAdminSubscription(subscription.id, actor.id);
    destination = athleteBillingHref(subscription.userId, '/admin/pagos/bajas', 1, subscription.id);
    refreshViews();
    revalidatePath('/admin/pagos/bajas');
  } catch (error) {
    return { ok: false, message: error instanceof BillingError ? error.message : 'No se pudo confirmar la baja. Actualiza la ficha y vuelve a comprobarla.' };
  }
  redirect(destination + '&saved=ended');
}

export async function emailBillingObligation(_previous: State, form: FormData): Promise<State> {
  const actor = await requireAdmin('/admin/pagos');
  try {
    checkLimit(actor.id);
    const subscription = await ownedActiveSubscription(form);
    const id = one(form.get('invoiceId'));
    if (validId.test(id) && await notifyPayment(subscription.userId, subscription.id, id)) {
      return { ok: true, message: 'Enlace de pago enviado.' };
    }
  } catch {
    console.error('[subscription-payment-link] No se pudo enviar el enlace.');
  }
  return { ok: false, message: 'No se pudo enviar el enlace de pago.' };
}

export async function sendOverduePaymentReminder(_previous: State, form: FormData): Promise<State> {
  const actor = await requireBillingManager('/admin/pagos');
  const id = one(form.get('subscriptionId'));
  const userId = one(form.get('athleteId'));
  const environment = getFlowEnvironment();
  try {
    checkLimit(actor.id);
    if (!validId.test(id) || !validId.test(userId)) throw new BillingError('La suscripción no está disponible.');
    const subscription = await prisma.billingSubscription.findFirst({
      where: { id, userId, environment, closedAt: null, user: { isActive: true } },
      include: {
        user: { select: { name: true, email: true } },
        plan: { select: { slug: true, isActive: true, currency: true, price: true } },
        invoices: {
          where: { environment, status: 'PENDING', isObligation: true, amount: { gt: 0 } },
          select: { id: true, amount: true, dueDate: true, adminAdjustmentKind: true },
          orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], take: 1,
        },
      },
    });
    const [invoice] = subscription?.invoices ?? [];
    const day = billingToday();
    const today = new Date(day + 'T00:00:00Z');
    if (!subscription || !isBillingOverdue(subscription, invoice?.dueDate ?? null, today)) {
      throw new BillingError('El recordatorio solo está disponible para suscripciones vencidas.');
    }
    const recipient = subscription.user.email;
    if (!recipient) throw new BillingError('El atleta no tiene un correo registrado.');
    const origin = getTrustedAppOrigin();
    if (!origin) throw new BillingError('La dirección de THEIA no está configurada.');

    const { plan } = subscription;
    const canPayInvoice = invoice && !invoice.adminAdjustmentKind && !subscription.autoRenew && !subscription.providerEndedAt;
    const canCheckout = !invoice && subscription.providerEndedAt && canReplaceExpiredSubscription(subscription, day) &&
      plan?.isActive && plan.currency === 'CLP' && plan.price >= 350;
    const url = new URL('/perfil/mensualidades', origin);
    if (canPayInvoice) url.pathname += '/pagar/' + invoice.id;
    else if (canCheckout) url.search = new URLSearchParams({ plan: plan.slug, cycle: subscription.billingCycle }).toString();

    const due = invoice && invoice.dueDate < today ? invoice.dueDate : subscription.paidUntil;
    const message = renderOverduePaymentReminderEmail({
      name: subscription.user.name, plan: subscription.planName, amount: invoice ? formatClp(invoice.amount) + ' CLP' : null,
      dueOn: due ? formatBillingDate(due) : null, url: url.href, canPay: Boolean(canPayInvoice || canCheckout),
    });
    if (await sendEmail({ ...message, to: recipient, logLabel: 'overdue-payment-reminder', devUrl: url.href })) {
      return { ok: true, message: 'Recordatorio enviado.' };
    }
  } catch (error) {
    if (error instanceof BillingError) return { ok: false, message: error.message };
    console.error('[overdue-payment-reminder] No se pudo enviar el recordatorio.');
  }
  return { ok: false, message: 'No se pudo enviar el recordatorio.' };
}
