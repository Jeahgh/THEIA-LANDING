import Link from 'next/link';
import EmptyState from '@/components/ui/EmptyState';
import BillingSubmit from '@/components/profile/BillingSubmit';
import styles from '@/components/profile/BillingWorkspace.module.css';
import type { Prisma } from '@/generated/prisma';
import { billingToday, formatBillingDate, formatBillingMonth, formatClp, subscriptionLabel } from '@/lib/billing-format';
import { requestAgreementKinds, requestLabels, requestStatusLabels } from '@/lib/billing-requests';
import { prisma } from '@/lib/prisma';
import { reviewBillingRequest } from './actions';
import { athleteBillingHref, paymentsHref } from './payment-filters';
import PaymentFilterForm from './payment-filter-form';
import { actionLink, currentPage, field, filterField, pageSize, PaymentsPagination, PaymentTable } from './payment-ui';

const requestFilters = [
  { id: 'pending', label: 'Pendientes' },
  { id: 'resolved', label: 'Resueltas' },
  { id: 'all', label: 'Todas' },
] as const;

export async function BillingRequestsView({ environment, page, filter, selected }: {
  environment: string; page: number; filter: string; selected: string;
}) {
  const activeFilter = requestFilters.find((option) => option.id === filter)?.id ?? 'pending';
  const where: Prisma.BillingRequestWhereInput = {
    environment, ...(activeFilter === 'pending' ? { status: 'PENDING' } : activeFilter === 'resolved' ? { status: { not: 'PENDING' } } : {}),
  };
  const count = await prisma.billingRequest.count({ where });
  const index = currentPage(page, count);
  const items = await prisma.billingRequest.findMany({
    where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: pageSize, skip: (index - 1) * pageSize,
    include: { user: { select: { name: true, email: true } } },
  });
  const href = (overrides: Record<string, string | number | undefined> = {}) =>
    paymentsHref('solicitudes', { filter: activeFilter, page: index, ...overrides });
  return <section aria-label="Solicitudes" className="space-y-5">
    <PaymentFilterForm key={activeFilter} label="Filtrar solicitudes">
      <input name="vista" type="hidden" value="solicitudes" />
      <label className={filterField}>Estado de la solicitud<select name="filter" defaultValue={activeFilter} className={field}>
        {requestFilters.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <noscript><button type="submit" className={styles.secondaryLink}>Mostrar</button></noscript>
    </PaymentFilterForm>
    {selected && <ReviewRequest environment={environment} id={selected} closeHref={href()} />}
    {items.length ? <PaymentTable columns={['Atleta', 'Solicitud', 'Fecha', 'Estado', 'Acción']}>
      {items.map((item) => <tr key={item.id} role="row">
        <td data-label="Atleta" role="cell"><span className="font-semibold text-brand-navy">{item.user.name ?? item.user.email ?? 'Atleta'}</span></td>
        <td data-label="Solicitud" role="cell"><span>{requestLabels[item.kind]}</span></td>
        <td data-label="Fecha" role="cell"><span>{formatBillingDate(billingToday(item.createdAt))}</span></td>
        <td data-label="Estado" role="cell"><span className={item.status === 'PENDING' ? 'font-semibold text-amber-800' : 'text-text-secondary'}>{item.status === 'PENDING' ? 'Pendiente' : requestStatusLabels[item.status]}</span></td>
        <td data-label="Acción" role="cell"><Link href={href({ request: item.id }) + '#solicitud'} className={actionLink}>{item.status === 'PENDING' ? 'Revisar' : 'Ver'}</Link></td>
      </tr>)}
    </PaymentTable> : <EmptyState tone="admin" className="py-9">{activeFilter === 'pending' ? 'No hay solicitudes pendientes.' : 'No hay solicitudes registradas para este estado.'}</EmptyState>}
    <PaymentsPagination page={index} count={count} href={(next) => href({ page: next })} />
  </section>;
}

async function ReviewRequest({ environment, id, closeHref }: { environment: string; id: string; closeHref: string }) {
  const item = await prisma.billingRequest.findFirst({ where: { id, environment }, include: {
    user: { select: { name: true, email: true } }, reviewer: { select: { name: true, email: true } },
  } });
  if (!item) return <p role="status" className="text-sm text-text-secondary">La solicitud ya no está disponible.</p>;
  const subscription = await prisma.billingSubscription.findFirst({
    where: { userId: item.userId, environment, closedAt: null, OR: [{ paidUntil: { not: null } }, { startedOn: { not: null } }] },
    orderBy: { createdAt: 'desc' }, select: { planName: true, amount: true, billingCycle: true, paidUntil: true, closedAt: true, cancelAtPeriodEnd: true, startedOn: true, commercialTerms: true },
  });
  const detailHref = closeHref + '&request=' + encodeURIComponent(item.id);
  const agreementKind = requestAgreementKinds[item.kind];
  return <section id="solicitud" aria-labelledby="selected-request" className="scroll-mt-24 space-y-4 border-y border-border-subtle py-4 text-sm sm:py-6">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="selected-request" className="text-lg font-bold text-brand-navy">{requestLabels[item.kind]}</h2>
          <p className="mt-1 text-text-secondary">{item.user.name ?? item.user.email ?? 'Atleta'} · {formatBillingDate(billingToday(item.createdAt))}{item.period && ' · ' + formatBillingMonth(item.period)}</p>
        </div>
        <Link href={closeHref} className={actionLink} scroll={false}>Cerrar detalle</Link>
      </header>
      <section><h3 className="font-semibold text-brand-navy">Cambio solicitado</h3><p className="mt-1 whitespace-pre-wrap wrap-anywhere">{item.detail}</p></section>
      <section><h3 className="font-semibold text-brand-navy">Suscripción actual</h3><p className="mt-1 text-text-secondary">{subscription ? `${subscription.planName} · ${formatClp(subscription.amount)} ${subscription.billingCycle === 'ANNUAL' ? 'al año' : 'al mes'} · ${subscriptionLabel(subscription)}` : 'Sin plan vigente'}</p></section>
      <Link href={athleteBillingHref(item.userId, detailHref)} scroll={false} prefetch={false} aria-haspopup="dialog" className={actionLink}>Abrir ficha del atleta</Link>
      {item.status === 'PENDING' ? <form action={reviewBillingRequest} className="max-w-2xl space-y-3 border-t border-border-subtle pt-4">
        <input type="hidden" name="requestId" value={item.id} /><input type="hidden" name="returnTo" value={detailHref} />
        <input type="hidden" name="athleteId" value={item.userId} />
        <label className={styles.label}>Respuesta<textarea name="reply" required minLength={3} maxLength={1200} rows={3} className={field} /></label>
        {agreementKind && <details className="space-y-2">
          <summary className="w-fit cursor-pointer font-semibold text-brand-blue">Aprobar y registrar acuerdo</summary>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className={styles.label}>Desde<input type="date" name="agreementFrom" className={field} /></label>
            <label className={styles.label}>Hasta<input type="date" name="agreementUntil" className={field} /></label>
          </div>
          {(agreementKind === 'SCHOLARSHIP' || agreementKind === 'INSTALLMENT') && <label className={styles.label}>Importe acordado en CLP<input type="number" name="agreementAmount" min="0" max="2147483647" className={field} /></label>}
          <p className="text-xs text-text-secondary">La aprobación registra las condiciones en la ficha. El cobro se gestiona desde la mensualidad correspondiente.</p>
          <BillingSubmit name="status" value="APPROVE_AGREEMENT">Aprobar acuerdo</BillingSubmit>
        </details>}
        <div className="flex flex-wrap gap-2">
            <BillingSubmit name="status" value="REJECTED" secondary>Rechazar</BillingSubmit>
            <BillingSubmit name="status" value="RESOLVED">Marcar atendida</BillingSubmit>
        </div>
      </form> : <section className="border-t border-border-subtle pt-4">
        <h3 className="font-semibold text-brand-navy">{requestStatusLabels[item.status]} · {item.reviewer?.name ?? item.reviewer?.email ?? 'Equipo THEIA'}</h3>
        <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{item.reply}</p>
      </section>}
  </section>;
}
