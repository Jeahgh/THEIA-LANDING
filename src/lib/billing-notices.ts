import type { BillingSubscription, Prisma } from '@/generated/prisma';
import { billingToday, formatBillingDate } from '@/lib/billing-format';
import { billingNoticeTitles, getTrustedAppOrigin, renderBillingNoticeEmail, sendEmail } from '@/lib/email-verification';
import { getFlowEnvironment } from '@/lib/flow';
import { prisma } from '@/lib/prisma';

type NoticeKind = keyof typeof billingNoticeTitles;
type NoticeSubscription = Pick<BillingSubscription, 'id' | 'userId' | 'environment' | 'planName'> & { user: { email: string | null } };
const noticeEventKinds = {
  enabled: 'Aviso de activación de renovación automática',
  disabled: 'Aviso de desactivación de renovación automática',
  ended: 'Aviso de baja del plan',
} satisfies Record<NoticeKind, string>;

export async function recordBillingNotice(tx: Prisma.TransactionClient, subscription: NoticeSubscription, kind: NoticeKind,
  { paidUntil = null, scheduled = false }: { paidUntil?: Date | null; scheduled?: boolean } = {},
) {
  if (!subscription.user.email) return;
  const accessUntil = paidUntil && paidUntil.toISOString().slice(0, 10) >= billingToday() ? formatBillingDate(paidUntil) : null;
  await tx.billingEvent.create({ data: {
    userId: subscription.userId, environment: subscription.environment, reference: subscription.id,
    kind: noticeEventKinds[kind], detail: { plan: subscription.planName, accessUntil, scheduled },
  } });
}

export async function sendPendingBillingNotices(subscriptionId?: string) {
  const origin = getTrustedAppOrigin();
  if (!origin) return;
  const claimable = { OR: [{ notificationClaimedAt: null }, { notificationClaimedAt: { lt: new Date(Date.now() - 5 * 60_000) } }] };
  try {
    const events = await prisma.billingEvent.findMany({
      where: { environment: getFlowEnvironment(), kind: { in: Object.values(noticeEventKinds) },
        reference: subscriptionId, notificationSentAt: null, user: { email: { not: null } }, ...claimable },
      include: { user: { select: { email: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: subscriptionId ? 5 : 20,
    });
    for (const event of events) {
      const { email } = event.user;
      const kind = (Object.keys(noticeEventKinds) as NoticeKind[]).find((key) => noticeEventKinds[key] === event.kind);
      const detail = event.detail;
      if (!email || !kind || !detail || typeof detail !== 'object' || Array.isArray(detail) || typeof detail.plan !== 'string') continue;
      const claimedAt = new Date();
      const claimed = await prisma.billingEvent.updateMany({
        where: { id: event.id, notificationSentAt: null, ...claimable }, data: { notificationClaimedAt: claimedAt },
      });
      if (!claimed.count) continue;
      try {
        const message = renderBillingNoticeEmail({ kind, plan: detail.plan, origin,
          accessUntil: typeof detail.accessUntil === 'string' ? detail.accessUntil : null, scheduled: detail.scheduled === true });
        const sent = await sendEmail({ to: email, ...message, logLabel: 'billing-notice', devUrl: new URL('/perfil/mensualidades', origin).href });
        if (sent) await prisma.billingEvent.updateMany({ where: { id: event.id, notificationClaimedAt: claimedAt },
          data: { notificationSentAt: new Date(), notificationClaimedAt: null } });
      } catch {
        // El aviso queda disponible para el próximo intento de conciliación.
        console.error('[billing-notice] No se pudo enviar el aviso.');
      }
    }
  } catch {
    console.error('[billing-notice] No se pudieron consultar los avisos pendientes.');
  }
}
