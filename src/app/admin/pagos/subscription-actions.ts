'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireAdmin, requireBillingManager } from '@/lib/authz';
import { editAdminSubscription, endAdminSubscription, refreshSubscription } from '@/lib/billing';
import { billingAccountAvailable, enrollBillingAthlete, type CommercialSelection } from '@/lib/billing-enrollment';
import { issuePaymentLink } from '@/lib/billing-payment-link';
import { billingToday, canReplaceExpiredSubscription, formatBillingDate, formatClp, isBillingCycle, isBillingOverdue, type BillingCycle } from '@/lib/billing-format';
import { getTrustedAppOrigin, renderOverduePaymentReminderEmail, renderPaymentLinkEmail, sendEmail } from '@/lib/email-verification';
import { BillingError, FlowApiError, getFlowEnvironment, safeFlowCheckout } from '@/lib/flow';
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

async function notifyPayment(userId: string, subscriptionId: string, invoiceId?: string, corrected = false) {
  const environment = getFlowEnvironment();
  const invoice = await prisma.billingInvoice.findFirst({
    where: { environment, subscriptionId, ...(invoiceId && { id: invoiceId }),
      status: 'PENDING', isObligation: true, adminAdjustmentKind: null, amount: { gt: 0 },
      subscription: { userId, closedAt: null, autoRenew: false, providerEndedAt: null, user: { isActive: true },
        replacementCheckouts: { none: { environment, status: 'OPEN' } } } },
    include: { subscription: { include: { user: { select: { name: true, email: true } } } } },
    orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
  });
  const origin = getTrustedAppOrigin();
  const user = invoice?.subscription.user;
  if (!invoice || !user?.email || !origin) return 'failed';
  if (!invoice.checkoutUrl) return 'pending';
  try {
    safeFlowCheckout(invoice.checkoutUrl);
  } catch {
    console.warn('[subscription-payment-link] Se rechazó un enlace de Flow inválido.');
    return 'pending';
  }
  const url = issuePaymentLink(origin, invoice, userId, environment);
  if (!url) {
    console.error('[subscription-payment-link] Falta el secreto para emitir enlaces de pago.');
    return 'failed';
  }
  const message = renderPaymentLinkEmail({
    name: user.name, plan: invoice.planName, amount: formatClp(invoice.amount) + ' CLP',
    dueOn: formatBillingDate(invoice.dueDate), url, corrected,
  });
  try {
    return await sendEmail({ ...message, to: user.email, logLabel: 'subscription-payment-link', devUrl: url }) ? 'sent' : 'failed';
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : null;
    const responseCode = error instanceof Error && 'responseCode' in error ? error.responseCode : null;
    console.error('[subscription-payment-link] Falló el proveedor de correo.', {
      code: typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,31}$/.test(code) ? code : null,
      responseCode: typeof responseCode === 'number' && responseCode >= 400 && responseCode < 600 ? responseCode : null,
    });
    return 'failed';
  }
}

async function prepareBillingPayment(userId: string, subscriptionId: string, success: string, sendLink: boolean,
  invoiceId?: string, corrected = false) {
  let flowPending = false;
  try {
    await refreshSubscription(subscriptionId);
  } catch (error) {
    flowPending = true;
    console.warn('[subscription-payment-link] Flow dejó el cobro pendiente.',
      error instanceof FlowApiError ? { status: error.status, providerCode: error.providerCode } :
        error instanceof BillingError ? error.message : 'Error inesperado.');
  }
  if (!sendLink) return flowPending ? 'payment-link-pending' : success;

  let email: Awaited<ReturnType<typeof notifyPayment>> = 'failed';
  try {
    email = await notifyPayment(userId, subscriptionId, invoiceId, corrected);
  } catch {
    console.error('[subscription-payment-link] No se pudo preparar el correo.');
  }
  if (email === 'sent') return success + '-email';
  return flowPending || email === 'pending' ? 'payment-link-and-email-pending' : 'payment-email-pending';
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
      outcome = await prepareBillingPayment(userId, subscription.id, success, form.get('sendLink') === 'on');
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
    const changed = await editAdminSubscription(subscription.id, actor.id, commercialSelection(form), reportDate(form.get('startsOn')));
    outcome = typeof changed === 'string' ? changed : await prepareBillingPayment(subscription.userId, changed.subscriptionId,
      changed.corrected ? 'payment-corrected' : 'payment-added', true, changed.invoiceId, changed.corrected);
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
    if (!validId.test(id)) return { ok: false, message: 'El cobro no está disponible.' };
    let email = await notifyPayment(subscription.userId, subscription.id, id);
    if (email === 'pending') {
      try {
        await refreshSubscription(subscription.id);
        refreshViews();
        email = await notifyPayment(subscription.userId, subscription.id, id);
      } catch (error) {
        console.warn('[subscription-payment-link] No se pudo preparar el cobro antes de enviarlo.',
          error instanceof FlowApiError ? { status: error.status, providerCode: error.providerCode } : 'Flow no está disponible.');
      }
    }
    if (email === 'pending') return { ok: false, message: 'El cobro todavía está pendiente en Flow. Puedes reintentar el envío desde esta ficha.' };
    if (email === 'sent') {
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
