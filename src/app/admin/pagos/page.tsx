import type { Metadata } from 'next';
import Link from 'next/link';
import type { Prisma } from '@/generated/prisma';
import { requireAdmin } from '@/lib/authz';
import { prisma } from '@/lib/prisma';
import { getFlowEnvironment, isFlowConfigured } from '@/lib/flow';
import { formatBillingDate, formatClp, invoiceLabel, invoiceTone, subscriptionLabel } from '@/lib/billing-format';
import ProfileAvatar from '@/components/profile/ProfileAvatar';
import BillingSubmit from '@/components/profile/BillingSubmit';
import { cancelAdminSubscription, refreshAdminSubscription } from './actions';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Pagos y mensualidades' };

export default async function AdminPaymentsPage({ searchParams }: {
  searchParams: Promise<{ q?: string; month?: string; status?: string; page?: string; error?: string; updated?: string }>;
}) {
  await requireAdmin('/admin/pagos');
  const params = await searchParams;
  const environment = getFlowEnvironment();
  const configured = isFlowConfigured();
  const currentMonth = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago', year: 'numeric', month: '2-digit',
  }).format(new Date());
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month ?? '') ? params.month! : currentMonth;
  const start = new Date(month + '-01T00:00:00Z');
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
  const period = { gte: start, lt: end };
  const query = String(params.q ?? '').trim().slice(0, 120);
  const status = ['PAID', 'PENDING', 'CANCELED', 'NONE'].includes(params.status ?? '') ? params.status! : '';
  const page = Math.max(1, Math.min(10_000, Number.parseInt(params.page ?? '1') || 1));
  const where: Prisma.UserWhereInput = {};
  if (query) where.OR = [{ name: { contains: query, mode: 'insensitive' } }, { email: { contains: query, mode: 'insensitive' } }];
  if (status === 'NONE') {
    where.billingSubscriptions = { none: { environment } };
  } else if (status) {
    where.billingSubscriptions = { some: { environment, invoices: { some: { periodStart: period, status: status as 'PAID' | 'PENDING' | 'CANCELED' } } } };
  }
  const [users, count, totals, pendingCount] = await Promise.all([
    prisma.user.findMany({
      where, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (page - 1) * 20, take: 20,
      select: {
        id: true, name: true, email: true, image: true,
        billingSubscriptions: {
          where: { environment }, orderBy: { createdAt: 'desc' },
          include: { invoices: { where: { periodStart: period }, orderBy: { periodStart: 'desc' } } },
        },
      },
    }),
    prisma.user.count({ where }),
    prisma.billingInvoice.aggregate({
      where: { environment, periodStart: period, status: 'PAID' },
      _sum: { amount: true, fee: true, net: true }, _count: true,
    }),
    prisma.billingInvoice.count({ where: { environment, periodStart: period, status: 'PENDING' } }),
  ]);
  const pages = Math.max(1, Math.ceil(count / 20));
  function pageUrl(next: number) {
    return '/admin/pagos?' + new URLSearchParams({ month, q: query, status, page: String(next) }).toString();
  }

  return (
    <div className="mx-auto max-w-7xl space-y-7">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-blue">Gestión del club</p>
          <h1 className="mt-2 text-2xl font-bold text-brand-navy sm:text-3xl">Pagos y mensualidades</h1>
          <p className="mt-2 max-w-2xl text-sm text-text-secondary">Suscripciones, pagos confirmados y comprobantes de tus atletas.</p>
        </div>
        <span className={'rounded-full px-3 py-1.5 text-xs font-bold ' + (environment === 'sandbox' ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200' : 'bg-emerald-50 text-emerald-700')}>
          {environment === 'sandbox' ? 'Flow · Pruebas' : 'Flow · Producción'}
        </span>
      </div>

      {!configured && <div className="rounded-xl border border-blue-200 bg-blue-50 p-5 text-sm text-blue-900">
        <p className="font-bold">Conecta tu cuenta de Flow para comenzar las pruebas</p>
        <p className="mt-2 leading-relaxed">Configura FLOW_API_KEY, FLOW_SECRET_KEY y FLOW_PUBLIC_URL en el servidor. La dirección pública debe llegar a este entorno para recibir las confirmaciones.</p>
        <a href="https://sandbox.flow.cl/app/web/misDatos.php" target="_blank" rel="noopener noreferrer" className="mt-3 inline-block font-bold underline">Obtener credenciales de pruebas en Flow ↗</a>
      </div>}
      {params.error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{params.error.slice(0, 400)}</p>}
      {params.updated && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">Estado actualizado con Flow.</p>}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          { label: 'Recibido del mes', value: formatClp(totals._sum.amount ?? 0), caption: totals._count + (totals._count === 1 ? ' mensualidad pagada' : ' mensualidades pagadas') },
          { label: 'Mensualidades pendientes', value: String(pendingCount), caption: 'Períodos por confirmar' },
          { label: 'Comisiones informadas', value: formatClp(Number(totals._sum.fee ?? 0)), caption: 'Datos confirmados por Flow' },
          { label: 'Neto informado', value: formatClp(Number(totals._sum.net ?? 0)), caption: 'Según los pagos de Flow' },
        ].map((stat) => <div key={stat.label} className="rounded-xl border border-border-subtle bg-white p-4 sm:p-5">
          <p className="text-xs font-semibold text-text-secondary">{stat.label}</p>
          <p className="mt-3 text-2xl font-bold text-brand-navy">{stat.value}</p>
          <p className="mt-2 text-xs text-text-muted">{stat.caption}</p>
        </div>)}
      </div>

      <div className="rounded-2xl border border-border-subtle bg-white">
        <form className="grid gap-4 border-b border-border-subtle p-5 sm:grid-cols-2 xl:grid-cols-[1fr_170px_180px_auto] xl:items-end">
          <label className="text-xs font-bold text-text-secondary">Atleta
            <input name="q" defaultValue={query} placeholder="Buscar por nombre o correo" className="mt-2 block w-full rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-normal" />
          </label>
          <label className="text-xs font-bold text-text-secondary">Período
            <input type="month" name="month" defaultValue={month} className="mt-2 block w-full rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-normal" />
          </label>
          <label className="text-xs font-bold text-text-secondary">Estado
            <select name="status" defaultValue={status} className="mt-2 block w-full rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-normal">
              <option value="">Todos los estados</option><option value="PAID">Pagada</option><option value="PENDING">Pendiente o vencida</option><option value="CANCELED">Anulada</option><option value="NONE">Sin suscripción</option>
            </select>
          </label>
          <button className="rounded-lg bg-brand-navy px-5 py-3 text-sm font-bold text-white">Filtrar</button>
        </form>
        <div className="flex items-center justify-between gap-4 px-5 py-4 text-xs text-text-secondary">
          <span>{count} {count === 1 ? 'cuenta' : 'cuentas'} · ciclo iniciado en el mes seleccionado</span><span>Importes en CLP</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wider text-text-secondary">
              <tr><th className="px-5 py-4">Atleta</th><th className="px-4 py-4">Plan / período</th><th className="px-4 py-4">Importe</th><th className="px-4 py-4">Recibido</th><th className="px-4 py-4">Saldo</th><th className="px-4 py-4">Estado</th><th className="px-4 py-4">Detalle</th></tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {users.map((user) => {
                const subscription = user.billingSubscriptions[0];
                const invoices = user.billingSubscriptions.flatMap((item) => item.invoices);
                const total = invoices.filter((invoice) => invoice.status !== 'CANCELED').reduce((sum, invoice) => sum + invoice.amount, 0);
                const paid = invoices.filter((invoice) => invoice.status === 'PAID').reduce((sum, invoice) => sum + invoice.amount, 0);
                const current = invoices.find((invoice) => invoice.status === 'PENDING') ?? invoices[0];
                return <tr key={user.id} className="align-top hover:bg-slate-50/50">
                  <td className="px-5 py-5">
                    <div className="flex items-center gap-3">
                      <div className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-brand-blue-pale font-bold text-brand-blue">
                        <ProfileAvatar image={user.image} name={user.name} sizes="40px" />
                      </div>
                      <div className="min-w-0"><p className="font-semibold text-brand-navy">{user.name || 'Sin nombre'}</p><p className="mt-1 max-w-48 truncate text-xs text-text-secondary">{user.email}</p></div>
                    </div>
                  </td>
                  <td className="px-4 py-5"><p className="font-semibold text-brand-navy">{subscription?.planName ?? 'Sin plan contratado'}</p>
                    <p className="mt-1 text-xs text-text-secondary">{current ? formatBillingDate(current.periodStart) + ' al ' + formatBillingDate(current.periodEnd) : subscriptionLabel(subscription ?? null)}</p>
                    {subscription?.autoRenew && <span className="mt-2 inline-block text-xs text-brand-blue">Renovación automática</span>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-5 font-semibold">{formatClp(total)}</td>
                  <td className="whitespace-nowrap px-4 py-5 text-emerald-700">{formatClp(paid)}</td>
                  <td className="whitespace-nowrap px-4 py-5">{formatClp(total - paid)}</td>
                  <td className="px-4 py-5"><span className={'whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ' + invoiceTone(current?.status ?? 'CANCELED')}>
                    {current ? invoiceLabel(current.status, current.dueDate) : 'Sin mensualidad'}
                  </span></td>
                  <td className="px-4 py-5">
                    {subscription && <details>
                      <summary className="cursor-pointer font-semibold text-brand-blue">Ver detalle</summary>
                      <div className="mt-3 min-w-40 space-y-3 text-xs">
                        <p>{subscriptionLabel(subscription)} · {subscription.autoRenew ? 'Automático' : 'Pago mensual'}</p>
                        {invoices.map((invoice) => <div key={invoice.id}>
                          <p>{formatClp(invoice.amount)} · {invoiceLabel(invoice.status, invoice.dueDate)}</p>
                          {invoice.status === 'PAID' && <Link className="mt-1 inline-block font-semibold text-brand-blue hover:underline" href={'/perfil/mensualidades/comprobantes/' + invoice.id}>Ver comprobante ↗</Link>}
                        </div>)}
                        <form action={refreshAdminSubscription}>
                          <input type="hidden" name="subscriptionId" value={subscription.id} /><BillingSubmit secondary disabled={!configured}>Consultar Flow</BillingSubmit>
                        </form>
                        {!subscription.closedAt && !subscription.cancelAtPeriodEnd && <details>
                          <summary className="cursor-pointer font-semibold text-text-secondary">Cancelar renovación</summary>
                          <p className="my-3 leading-relaxed">Finaliza la suscripción del atleta al término del período vigente.</p>
                          <form action={cancelAdminSubscription}>
                            <input type="hidden" name="subscriptionId" value={subscription.id} /><BillingSubmit secondary disabled={!configured}>Confirmar cancelación</BillingSubmit>
                          </form>
                        </details>}
                      </div>
                    </details>}
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
          {!users.length && <p className="px-6 py-12 text-center text-sm text-text-secondary">No hay cuentas que coincidan con estos filtros.</p>}
        </div>
        <div className="flex items-center justify-between border-t border-border-subtle px-5 py-4 text-sm">
          {page > 1 ? <Link className="font-semibold text-brand-blue" href={pageUrl(page - 1)}>← Anterior</Link> : <span />}
          <span className="text-xs text-text-secondary">Página {page} de {pages}</span>
          {page < pages ? <Link className="font-semibold text-brand-blue" href={pageUrl(page + 1)}>Siguiente →</Link> : <span />}
        </div>
      </div>
    </div>
  );
}
