import Link from 'next/link';
import EmptyState from '@/components/ui/EmptyState';
import { requireBillingManager } from '@/lib/authz';
import { billingToday, formatBillingDate } from '@/lib/billing-format';
import { getFlowEnvironment } from '@/lib/flow';
import { prisma } from '@/lib/prisma';
import { AthleteBillingDetail } from '../athlete-billing-panel';
import { AthleteSearch } from '../athlete-search';
import { billingEnrollmentFilter } from '../billing-enrollment-filter';
import { athleteBillingHref, athleteSelection, one, pageIndex, paymentsHref } from '../payment-filters';
import { actionLink, currentPage, pageSize, paymentRow, PaymentRowLink, PaymentsPagination, PaymentTable, paymentWorkspace } from '../payment-ui';

type ClosedAthlete = { id: string; userId: string; name: string | null; email: string | null; planName: string; closedAt: string };

export default async function EndedSubscriptionsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireBillingManager('/admin/pagos/bajas');
  const params = await searchParams;
  const environment = getFlowEnvironment();
  const athlete = athleteSelection(params);
  const query = one(params.q).trim().slice(0, 120);
  const page = pageIndex(params.page);
  const [result] = await prisma.$queryRaw<{ count: number; rows: ClosedAthlete[]; selection: string | null }[]>`
    WITH ended AS (
      SELECT DISTINCT ON (s."userId") s.id, s."userId", u.name, u.email, s."planName", s."closedAt" AT TIME ZONE 'UTC' AS "closedAt"
      FROM "BillingSubscription" s JOIN "User" u ON u.id = s."userId"
      WHERE s.environment = ${environment} AND s."closedAt" IS NOT NULL AND ${billingEnrollmentFilter}
        AND NOT EXISTS (SELECT 1 FROM "BillingSubscription" active
          WHERE active."userId" = s."userId" AND active.environment = s.environment AND active."closedAt" IS NULL)
      ORDER BY s."userId", s."closedAt" DESC, s.id DESC
    ), filtered AS (
      SELECT * FROM ended WHERE ${query} = '' OR strpos(lower(coalesce(name, '')), lower(${query})) > 0
        OR strpos(lower(coalesce(email, '')), lower(${query})) > 0
    ), paginated AS (
      SELECT * FROM filtered ORDER BY "closedAt" DESC, id DESC LIMIT ${pageSize} OFFSET (
        SELECT greatest(0, least(${page} - 1, (count(*) - 1) / ${pageSize})) * ${pageSize} FROM filtered
      )
    )
    SELECT (SELECT count(*)::int FROM filtered) AS count,
      coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p."closedAt" DESC, p.id DESC) FROM paginated p), '[]'::jsonb) AS rows,
      (SELECT id FROM ended WHERE "userId" = ${athlete?.id ?? ''}) AS selection
  `;
  const index = currentPage(page, result.count);
  const href = (page: number) => '/admin/pagos/bajas?' + new URLSearchParams({ ...(query && { q: query }), ...(page > 1 && { page: String(page) }) });
  return <div className={paymentWorkspace}>
    <Link href={paymentsHref('atletas')} className={actionLink + ' text-sm'}>← Volver a atletas</Link>
    <h1 className="text-2xl font-bold text-brand-navy">Historial de bajas</h1>
    <AthleteSearch query={query} destination="/admin/pagos/bajas" />
    {result.rows.length ? <PaymentTable columns={['Atleta', 'Plan', 'Fecha de baja']}>
      {result.rows.map((row) => <tr key={row.userId} role="row" className={paymentRow} data-selected={result.selection === row.id}>
        <td role="cell" data-label="Atleta"><PaymentRowLink href={athleteBillingHref(row.userId, href(index), 1, row.id)}>
          {row.name ?? row.email ?? 'Atleta'}
        </PaymentRowLink></td>
        <td role="cell" data-label="Plan"><span>{row.planName}</span></td>
        <td role="cell" data-label="Fecha de baja"><span>{formatBillingDate(billingToday(new Date(row.closedAt)))}</span></td>
      </tr>)}
    </PaymentTable> : <EmptyState tone="admin" className="py-8">No hay suscripciones finalizadas para mostrar.</EmptyState>}
    <PaymentsPagination page={index} count={result.count} href={href} />
    {athlete && result.selection && <AthleteBillingDetail key={athlete.id + ':' + result.selection} {...athlete} contract={result.selection} environment={environment}
      admin={user.role === 'ADMIN'} backHref={href(index)} />}
  </div>;
}
