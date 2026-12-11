import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { requireBillingManager } from '@/lib/authz';
import { getFlowEnvironment } from '@/lib/flow';
import { prisma } from '@/lib/prisma';
import { AthleteBillingDetail } from './athlete-billing-panel';
import { AthletePayments } from './athlete-payments';
import { athleteFilters, athleteSelection, one, pageIndex, paymentsHref } from './payment-filters';
import { PaymentFeedback } from './payment-feedback';
import { PaymentHeader } from './payment-header';
import { paymentWorkspace } from './payment-ui';
import { BillingRequestsView } from './payment-views';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Pagos y mensualidades' };

export default async function AdminPaymentsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireBillingManager('/admin/pagos');
  const admin = user.role === 'ADMIN';
  const params = await searchParams;
  const environment = getFlowEnvironment();
  const legacy = one(params.vista);
  if (legacy === 'conciliacion' || legacy === 'ingresos') redirect(paymentsHref('atletas'));
  if (legacy === 'registro') redirect(paymentsHref(params.registro === 'ajustes' ? 'atletas' : 'solicitudes'));
  if (legacy === 'mensualidades' || legacy === 'suscripciones') {
    redirect(paymentsHref('atletas', { q: one(params.q) }));
  }
  const view = params.vista === 'solicitudes' ? 'solicitudes' : 'atletas';
  if (view === 'solicitudes' && !admin) redirect(paymentsHref('atletas'));
  const filters = athleteFilters(params);
  const requestFilter = one(params.filter);
  const request = one(params.request).slice(0, 100);
  const page = pageIndex(params.page);
  const athlete = athleteSelection(params);
  const listFilters = view === 'atletas' ? filters : { filter: requestFilter, request };
  const pendingRequests = admin ? await prisma.billingRequest.count({ where: { environment, status: 'PENDING' } }) : 0;

  return <div className={paymentWorkspace}>
    <PaymentHeader view={view} pendingRequests={pendingRequests} showRequests={admin} />
    {!athlete && <PaymentFeedback error={one(params.error)} saved={one(params.saved)} />}
    {view === 'atletas' && <AthletePayments {...{ environment, page, filters }} selected={athlete?.id} canRegister={admin} />}
    {view === 'solicitudes' && <BillingRequestsView {...{ environment, page }} selected={request} filter={requestFilter} />}
    {athlete && <AthleteBillingDetail key={athlete.id} {...athlete} contract="" environment={environment} admin={admin}
      backHref={paymentsHref(view, { ...listFilters, page })} />}
  </div>;
}
