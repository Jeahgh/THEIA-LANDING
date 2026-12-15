import Link from 'next/link';
import { notFound } from 'next/navigation';
import BillingSubmit from '@/components/profile/BillingSubmit';
import PaymentResult from '@/components/profile/PaymentResult';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { requireActiveUser } from '@/lib/authz';
import { checkoutResultPath } from '@/lib/billing-checkout';
import { formatClp } from '@/lib/billing-format';
import { getFlowEnvironment } from '@/lib/flow';
import { prisma } from '@/lib/prisma';
import { PRIVATE_ROBOTS } from '@/lib/seo';
import { refreshMyCheckout } from '../../actions';

export const metadata = { title: 'Resultado del pago', robots: PRIVATE_ROBOTS };

const messages = {
  OPEN: ['Pago en verificación', 'Estamos esperando la confirmación del medio de pago. Puedes consultar el estado sin iniciar otro cobro.'],
  REVIEW: ['Pago recibido y en revisión', 'Registramos el pago. La administración revisará a qué período corresponde.'],
} as const;

export default async function CheckoutResult({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string }>;
}) {
  const { id } = await params;
  const user = await requireActiveUser(checkoutResultPath(id));
  const [checkout, query] = await Promise.all([
    prisma.billingCheckout.findFirst({ where: { id, userId: user.id, environment: getFlowEnvironment() } }),
    searchParams,
  ]);
  if (!checkout) notFound();
  if (checkout.status === 'PAID') return <PaymentResult outcome="confirmed" />;
  if (checkout.status === 'REJECTED' || checkout.status === 'EXPIRED') {
    const backHref = checkout.planId ? '/perfil/mensualidades?' + new URLSearchParams({ plan: checkout.planId, cycle: checkout.billingCycle }) : '/planes';
    return <PaymentResult outcome="failed" backHref={backHref} />;
  }
  const awaitingOrder = checkout.status === 'OPEN' && !checkout.flowOrder;
  const [title, description] = awaitingOrder
    ? ['Preparando el pago', 'La orden todavía no está disponible. Consulta su estado antes de volver a intentar.']
    : messages[checkout.status];
  return (
    <main className={styles.accountCanvas + ' min-h-screen px-5 pb-16 pt-32'}>
      <section className="mx-auto max-w-lg space-y-5 text-center">
        <h1 className={styles.profileTitle}>{title}</h1>
        <p className="font-bold text-brand-navy">{checkout.planName} · {formatClp(checkout.receivedAmount ?? checkout.amount)} CLP</p>
        <p className="text-text-secondary">{description}</p>
        {query.notice && checkout.status === 'OPEN' && <p role="status" className="text-sm text-text-secondary">La confirmación sigue pendiente.</p>}
        <div className="flex flex-wrap justify-center gap-3">
          {checkout.status === 'OPEN' && <form action={refreshMyCheckout}>
            <input type="hidden" name="id" value={checkout.id} /><BillingSubmit>Consultar estado</BillingSubmit>
          </form>}
          <Link href="/perfil/mensualidades" className={styles.secondaryLink}>Mis mensualidades</Link>
        </div>
      </section>
    </main>
  );
}
