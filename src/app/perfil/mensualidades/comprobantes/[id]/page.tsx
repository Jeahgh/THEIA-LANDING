import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireActiveUser } from '@/lib/authz';
import { prisma } from '@/lib/prisma';
import { getFlowEnvironment } from '@/lib/flow';
import { formatBillingDate, formatClp } from '@/lib/billing-format';
import { PRIVATE_ROBOTS } from '@/lib/seo';
import PrintReceipt from '@/components/profile/PrintReceipt';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Comprobante de mensualidad', robots: PRIVATE_ROBOTS };

export default async function ReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireActiveUser('/perfil/mensualidades');
  const { id } = await params;
  const invoice = await prisma.billingInvoice.findFirst({
    where: { id, environment: getFlowEnvironment(), status: 'PAID',
      ...(user.role === 'ADMIN' ? {} : { subscription: { userId: user.id } }) },
    include: { subscription: { include: { user: { select: { name: true, email: true } } } } },
  });
  if (!invoice) notFound();
  return (
    <section className="min-h-screen bg-bg-warm px-4 pb-20 pt-28 print:bg-white print:pt-4">
      <div className="mx-auto max-w-2xl">
        <Link href={user.role === 'ADMIN' ? '/admin/pagos' : '/perfil/mensualidades'} className="mb-6 inline-block text-sm font-semibold text-brand-blue print:hidden">← Volver</Link>
        <article data-payment-receipt className="rounded-2xl border border-border-subtle bg-white p-6 shadow-sm sm:p-10 print:border-0 print:shadow-none">
          <div className="flex items-start justify-between gap-4 border-b border-border-subtle pb-7">
            <div><p className="text-3xl font-black tracking-[0.2em] text-brand-navy">THEIA</p><p className="mt-2 text-xs uppercase tracking-widest text-text-secondary">Triathlon Performance</p></div>
            <span className="rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700">Pagada</span>
          </div>
          <h1 className="mt-7 text-2xl font-bold text-brand-navy">Comprobante de mensualidad</h1>
          {invoice.environment === 'sandbox' && <p className="mt-3 font-semibold text-amber-800">Operación de prueba · Flow Sandbox</p>}
          <p className="mt-7 text-sm text-text-secondary">Importe confirmado</p>
          <p className="mt-2 text-4xl font-bold text-brand-navy">{formatClp(invoice.amount)} <span className="text-sm font-medium">CLP</span></p>
          <dl className="my-8 space-y-4 text-sm">
            {[
              ['Atleta', invoice.subscription.user.name ?? 'Atleta THEIA'],
              ['Correo', invoice.subscription.user.email ?? ''],
              ['Plan', invoice.planName],
              ['Período', formatBillingDate(invoice.periodStart) + ' al ' + formatBillingDate(invoice.periodEnd)],
              ['Fecha del pago', invoice.paidAt?.toLocaleString('es-CL', { timeZone: 'America/Santiago' }) ?? 'Confirmado por Flow'],
              ['Medio de pago', invoice.paymentMethod ?? 'Flow'],
              ['Referencia Flow', invoice.flowOrder ?? ''],
              ['Mensualidad Flow', String(invoice.flowInvoiceId)],
            ].map(([label, value]) => <div key={label} className="grid gap-1 sm:grid-cols-[150px_1fr]">
              <dt className="text-text-secondary">{label}</dt><dd className="break-words font-semibold text-brand-navy">{value}</dd>
            </div>)}
          </dl>
          <p className="border-t border-border-subtle pt-5 text-xs leading-relaxed text-text-secondary">Registro de pago confirmado por Flow. El documento tributario corresponde al emisor del servicio.</p>
          <div className="mt-7"><PrintReceipt /></div>
        </article>
      </div>
    </section>
  );
}
