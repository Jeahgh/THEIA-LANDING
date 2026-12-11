import Link from 'next/link';
import { Prisma } from '@/generated/prisma';
import ProfileAvatar from '@/components/profile/ProfileAvatar';
import EmptyState from '@/components/ui/EmptyState';
import { billingToday, formatBillingDate, formatClp } from '@/lib/billing-format';
import { catalogueAnnualPrice } from '@/lib/flow';
import { prisma } from '@/lib/prisma';
import { athleteBillingHref, type athleteFilters, paymentsHref } from './payment-filters';
import { AthleteSearch } from './athlete-search';
import { billingEnrollmentFilter } from './billing-enrollment-filter';
import { RegisterBillingAthlete } from './subscription-form';
import { actionLink, currentPage, pageSize, paymentRow, PaymentRowLink, PaymentsPagination, PaymentTable, PaymentTotals } from './payment-ui';

type AthleteRow = {
  id: string; name: string | null; email: string | null; image: string | null;
  planName: string; amount: number; cycle: 'MONTHLY' | 'ANNUAL'; due: string | null; paid: boolean; overdue: boolean;
};

const sortable = {
  name: { label: 'Atleta', expression: Prisma.sql`lower(coalesce(name, email, ''))` },
  amount: { label: 'Mensualidad', expression: Prisma.sql`amount` },
  due: { label: 'Vencimiento', expression: Prisma.sql`due` },
};

export async function AthletePayments({ environment, page, filters, selected, canRegister }: {
  environment: string; page: number; filters: ReturnType<typeof athleteFilters>; selected?: string; canRegister: boolean;
}) {
  const today = billingToday();
  const sort = filters.sort as keyof typeof sortable;
  const direction = filters.direction === 'desc' ? Prisma.sql`DESC` : Prisma.sql`ASC`;
  const order = Prisma.sql`${sortable[sort].expression} ${direction} NULLS LAST, id`;
  const [[result], plans] = await Promise.all([
    prisma.$queryRaw<{ count: number; active: number; overdue: number; rows: AthleteRow[] }[]>`
      WITH current_contract AS (
        SELECT DISTINCT ON (s."userId") s.*
        FROM "BillingSubscription" s
        WHERE s.environment = ${environment} AND s."closedAt" IS NULL
          AND ${billingEnrollmentFilter}
        ORDER BY s."userId", s."createdAt" DESC, s.id DESC
      ), snapshot AS (
        SELECT u.id, u.name, u.email, u.image, s."planName", s.amount, s."billingCycle" AS cycle,
          coalesce(obligation.due, CASE WHEN s.amount > 0 AND NOT s."cancelAtPeriodEnd" THEN s."paidUntil" + 1 END) AS due,
          (obligation.due IS NULL AND (s.amount = 0 OR coalesce(s."paidUntil" >= ${today}::date, false))) AS paid,
          coalesce(obligation.due < ${today}::date, false) OR
            (s.amount > 0 AND coalesce(s."paidUntil" < ${today}::date, false)) AS overdue
        FROM current_contract s JOIN "User" u ON u.id = s."userId"
        LEFT JOIN LATERAL (
          SELECT min(i."dueDate") AS due
          FROM "BillingInvoice" i WHERE i."subscriptionId" = s.id AND i.environment = s.environment
            AND i."isObligation" AND i.status = 'PENDING' AND i.amount > 0
        ) obligation ON true
      ), filtered AS (
        SELECT * FROM snapshot
        WHERE ${filters.q} = '' OR strpos(lower(coalesce(name, '')), lower(${filters.q})) > 0
          OR strpos(lower(coalesce(email, '')), lower(${filters.q})) > 0
      ), paginated AS (
        SELECT * FROM filtered ORDER BY ${order}
        LIMIT ${pageSize} OFFSET (
          SELECT greatest(0, least(${page} - 1, (count(*) - 1) / ${pageSize})) * ${pageSize} FROM filtered
        )
      )
      SELECT (SELECT count(*)::int FROM filtered) AS count, count(*)::int AS active,
        count(*) FILTER (WHERE overdue)::int AS overdue,
        coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY ${order}) FROM paginated p), '[]'::jsonb) AS rows
      FROM snapshot
    `,
    canRegister ? prisma.plan.findMany({ where: { isActive: true, currency: 'CLP' }, orderBy: { name: 'asc' },
      select: { id: true, name: true, price: true, annualPrice: true } }) : [],
  ]);
  const index = currentPage(page, result.count);
  const href = (overrides: Record<string, string | number | undefined> = {}) => paymentsHref('atletas', { ...filters, ...overrides });
  const column = (key: keyof typeof sortable) => ({
    label: sortable[key].label,
    href: href({ sort: key, direction: sort === key && filters.direction === 'asc' ? 'desc' : 'asc' }),
    order: sort === key ? (filters.direction === 'desc' ? 'descending' : 'ascending') as 'ascending' | 'descending' : undefined,
  });

  return <section aria-label="Atletas" className="space-y-5">
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
      <Link href="/admin/pagos/bajas" className={actionLink + ' text-sm'}>Historial de bajas</Link>
      {canRegister && <RegisterBillingAthlete key={selected ?? 'register'} plans={plans.map((plan) => ({ ...plan, annualPrice: catalogueAnnualPrice(plan) }))}
        today={today} backHref={href({ page: index })} />}
    </div>
    <AthleteSearch query={filters.q} destination={href({ q: '' })} />
    <PaymentTotals items={[
      { label: 'Atletas', value: result.active },
      { label: 'Atletas con vencimiento', value: result.overdue },
    ]} />
    {result.rows.length ? <PaymentTable columns={[column('name'), 'Plan', column('amount'), column('due'), 'Estado']}>
      {result.rows.map((athlete) => {
        const name = athlete.name ?? athlete.email ?? 'Atleta';
        return <tr key={athlete.id} role="row" className={paymentRow} data-selected={athlete.id === selected}>
          <td data-label="Atleta" role="cell"><PaymentRowLink href={athleteBillingHref(athlete.id, href({ page: index }))}>
            <span aria-hidden="true" className="relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-brand-blue-pale text-xs"><ProfileAvatar image={athlete.image} name={name} sizes="32px" /></span>
            <span>{name}</span>
          </PaymentRowLink></td>
          <td data-label="Plan" role="cell"><span>{athlete.planName}</span></td>
          <td data-label="Mensualidad" role="cell"><span className="font-semibold tabular-nums">{formatClp(athlete.amount)}{athlete.cycle === 'ANNUAL' && ' al año'}</span></td>
          <td data-label="Vencimiento" role="cell"><span>{athlete.due ? formatBillingDate(athlete.due) : '—'}</span></td>
          <td data-label="Estado" role="cell"><span className={athlete.paid ? 'font-semibold text-emerald-700' : 'font-semibold text-red-700'}>{athlete.paid ? 'Pagada' : athlete.overdue ? 'Vencido' : 'No pagada'}</span></td>
        </tr>;
      })}
    </PaymentTable> : <EmptyState tone="admin" className="py-8">{filters.q ? 'No hay atletas que coincidan con la búsqueda.' : 'Aún no hay atletas inscritos.'}</EmptyState>}
    <PaymentsPagination page={index} count={result.count} href={(next) => href({ page: next })} />
  </section>;
}
