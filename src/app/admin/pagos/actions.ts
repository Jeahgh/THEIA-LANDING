'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireAdmin } from '@/lib/authz';
import { prisma } from '@/lib/prisma';
import { refreshSubscription, removeBillingCard, settleAdminInvoice } from '@/lib/billing';
import { billingToday } from '@/lib/billing-format';
import { requestAgreementKinds } from '@/lib/billing-requests';
import { getTrustedAppOrigin, sendEmail } from '@/lib/email-verification';
import { BillingError, getFlowEnvironment } from '@/lib/flow';
import { consumeRateLimit } from '@/lib/rate-limit';
import { adminPaymentReturn, one, reportDate } from './payment-filters';

export async function refreshAdminSubscription(form: FormData) {
  return runAdminOperation(form, refreshSubscription);
}

export async function disableAdminRenewal(form: FormData) {
  return runAdminOperation(form, removeBillingCard, 'Renovación automática desactivada');
}

export async function reviewBillingRequest(form: FormData) {
  const actor = await requireAdmin('/admin/pagos?vista=solicitudes');
  const id = form.get('requestId');
  const decision = form.get('status');
  const approving = decision === 'APPROVE_AGREEMENT';
  const status = decision === 'REJECTED' ? 'REJECTED' : 'RESOLVED';
  const reply = form.get('reply');
  const athleteId = one(form.get('athleteId'));
  const destination = adminPaymentReturn(form, 'solicitudes');

  if (typeof id !== 'string' || !id || (decision !== 'RESOLVED' && decision !== 'REJECTED' && !approving) ||
    typeof reply !== 'string' || reply.trim().length < 3 || reply.trim().length > 1200) {
    redirect(destination + '&error=request-input');
  }

  const from = reportDate(form.get('agreementFrom'));
  const until = reportDate(form.get('agreementUntil'));
  const rawAmount = one(form.get('agreementAmount')).trim();
  const amount = rawAmount ? Number(rawAmount) : null;
  if (approving && (!from || (form.get('agreementUntil') && (!until || until < from)) ||
      (amount !== null && (!/^\d+$/.test(rawAmount) || amount > 2_147_483_647)))) redirect(destination + '&error=agreement');

  const { allowed } = consumeRateLimit({ scope: 'billing-admin', identifiers: [actor.id], limit: 30, windowMs: 5 * 60_000 });
  if (!allowed) redirect(destination + '&error=try-later');
  const environment = getFlowEnvironment();
  let result: 'reply' | 'agreement' | 'request-closed' | 'request-input' | 'request-save';
  let recipient: string | null = null;
  try {
    result = await prisma.$transaction(async (tx) => {
      const item = await tx.billingRequest.findFirst({ where: { id, environment, ...(athleteId ? { userId: athleteId } : {}) },
        select: { userId: true, kind: true, user: { select: { email: true } } } });
      if (!item) return 'request-closed';
      const kind = requestAgreementKinds[item.kind];
      if (approving && (!kind || !from || (kind === 'SCHOLARSHIP' && amount === null) ||
        (amount !== null && kind !== 'SCHOLARSHIP' && kind !== 'INSTALLMENT'))) return 'request-input';
      const updated = await tx.billingRequest.updateMany({ where: { id, environment, status: 'PENDING' },
        data: { status, reply: reply.trim(), reviewedAt: new Date(), reviewerId: actor.id } });
      if (!updated.count) return 'request-closed';
      if (approving && kind && from) {
        await tx.billingAgreement.create({ data: { environment, userId: item.userId, actorId: actor.id, kind,
          effectiveFrom: from, effectiveUntil: until, amount, note: reply.trim() } });
      }
      await tx.billingEvent.create({ data: { userId: item.userId, environment, actorId: actor.id,
        kind: approving ? 'Solicitud aprobada con acuerdo' : status === 'RESOLVED' ? 'Solicitud atendida' : 'Solicitud rechazada',
        reference: id, detail: { reason: reply.trim(), ...(approving ? { agreement: kind, amount, from: one(form.get('agreementFrom')), until: one(form.get('agreementUntil')) || null } : {}) } } });
      recipient = item.user?.email ?? null;
      return approving ? 'agreement' : 'reply';
    });
  } catch {
    result = 'request-save';
  }
  revalidatePath('/admin/pagos');
  revalidatePath('/perfil/solicitudes');
  if ((result === 'reply' || result === 'agreement') && recipient) {
    try {
      const origin = getTrustedAppOrigin();
      const url = origin ? new URL('/perfil/solicitudes', origin).href : '/perfil/solicitudes';
      await sendEmail({
        to: recipient,
        subject: 'THEIA: Respuesta a tu solicitud',
        text: 'El equipo de THEIA revisó tu solicitud. Consulta la respuesta en ' + url,
        html: '<p>El equipo de THEIA revisó tu solicitud. La respuesta está disponible en Mis solicitudes, en tu perfil.</p>',
        logLabel: 'billing-request-response',
        devUrl: url,
      });
    } catch {
      console.error('[billing-request-response] No se pudo enviar el aviso.');
    }
  }
  redirect(destination + (result === 'reply' || result === 'agreement' ? '&saved=' : '&error=') + result);
}

export async function registerManualPayment(_previous: { ok: boolean; message: string } | null, form: FormData) {
  const actor = await requireAdmin('/admin/pagos');
  const id = one(form.get('invoiceId'));
  const kind = form.get('kind');
  const retry = kind === 'RETRY';
  const waiver = kind === 'WAIVER';
  const reference = one(form.get('reference')).trim();
  const note = [reference ? 'Referencia: ' + reference : '', one(form.get('note')).trim()].filter(Boolean).join(' · ');
  const day = one(form.get('paymentDate'));
  const date = new Date(day + 'T00:00:00Z');
  const amount = Number(form.get('amount'));
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === day && day <= billingToday();
  if (!id || id.length > 100 || (!retry && (
    (kind !== 'TRANSFER' && kind !== 'OTHER_PAYMENT' && kind !== 'WAIVER') ||
    !Number.isSafeInteger(amount) || amount < 1 || reference.length > 100 || note.length > 500 ||
    (waiver ? note.length < 3 : !validDate || reference.length < 3 || form.get('acknowledge') !== 'on')
  ))) return { ok: false, message: 'Revisa los datos de la mensualidad y vuelve a intentarlo.' };

  const { allowed } = consumeRateLimit({ scope: 'billing-admin', identifiers: [actor.id], limit: 30, windowMs: 5 * 60_000 });
  if (!allowed) return { ok: false, message: 'Espera unos minutos antes de volver a intentarlo.' };
  let message = '';
  try {
    const athleteId = one(form.get('athleteId'));
    if (!athleteId || !await prisma.billingInvoice.findFirst({
      where: { id, environment: getFlowEnvironment(), subscription: { userId: athleteId } }, select: { id: true },
    })) return { ok: false, message: 'La mensualidad no está disponible para este atleta.' };
    const saved = await settleAdminInvoice(id, actor.id, kind === 'TRANSFER' || kind === 'OTHER_PAYMENT' || kind === 'WAIVER'
      ? { kind, note, date: waiver ? null : date, amount }
      : null);
    if (!saved) message = 'La mensualidad cambió o ya fue resuelta. Revisa su estado.';
  } catch {
    message = 'No se pudo confirmar el ajuste. Revisa la mensualidad y vuelve a intentarlo.';
  }
  revalidatePath('/admin/pagos');
  revalidatePath('/perfil/mensualidades');
  return { ok: !message, message: message || (waiver ? 'Mensualidad condonada.' : retry ? 'Ajuste confirmado.' : 'Pago registrado.') };
}

async function runAdminOperation(form: FormData, operation: (id: string) => Promise<void>, event?: string) {
  const actor = await requireAdmin('/admin/pagos');
  const athleteId = one(form.get('athleteId'));
  const destination = adminPaymentReturn(form, 'atletas');
  const note = one(form.get('note')).trim();
  if (event && (note.length < 3 || note.length > 500 || form.get('acknowledge') !== 'on')) redirect(destination + '&error=request-input');
  const { allowed } = consumeRateLimit({ scope: 'billing-admin', identifiers: [actor.id], limit: 30, windowMs: 5 * 60_000 });
  if (!allowed) redirect(destination + '&error=try-later');
  let result = 'saved=subscription';
  const environment = getFlowEnvironment();
  try {
    const subscription = await prisma.billingSubscription.findFirst({
      where: { id: one(form.get('subscriptionId')), environment, userId: athleteId, closedAt: null },
    });
    if (!athleteId || !subscription) throw new BillingError('La suscripción no está disponible.');
    if (event) await prisma.billingEvent.create({ data: { environment, userId: subscription.userId, actorId: actor.id, kind: event + ' · solicitud',
      reference: subscription.id, detail: { reason: note, autoRenew: subscription.autoRenew, cancelAtPeriodEnd: subscription.cancelAtPeriodEnd } } });
    await operation(subscription.id);
    if (event) await prisma.billingEvent.create({ data: { environment, userId: subscription.userId, actorId: actor.id, kind: event, reference: subscription.id } });
  } catch {
    result = 'error=subscription';
  }
  revalidatePath('/admin/pagos');
  revalidatePath('/perfil/mensualidades');
  redirect(destination + '&' + result);
}

export async function closePaymentReview(athleteId: string, source: 'checkout' | 'invoice', id: string, form: FormData) {
  const actor = await requireAdmin('/admin/pagos');
  const note = one(form.get('note')).trim();
  const destination = adminPaymentReturn(form, 'atletas');
  if (note.length < 5 || note.length > 500 || form.get('acknowledge') !== 'on') redirect(destination + '&error=request-input');
  const environment = getFlowEnvironment();
  const reviewedAt = new Date();
  const saved = await prisma.$transaction(async (tx) => {
    const where = { id, environment, reviewedAt: null, reviewReason: { not: null } };
    const result = source === 'checkout'
      ? await tx.billingCheckout.updateMany({ where: { ...where, userId: athleteId, status: 'REVIEW' }, data: { reviewedAt } })
      : await tx.billingInvoice.updateMany({ where: { ...where, status: 'PAID', subscription: { userId: athleteId } }, data: { reviewedAt } });
    if (result.count) await tx.billingEvent.create({ data: { environment, userId: athleteId, actorId: actor.id,
      kind: 'Revisión de pago cerrada', reference: id, detail: { reason: note, source } } });
    return Boolean(result.count);
  });
  revalidatePath('/admin/pagos');
  revalidatePath('/admin/pagos/bajas');
  redirect(destination + (saved ? '&saved=review' : '&error=review'));
}
