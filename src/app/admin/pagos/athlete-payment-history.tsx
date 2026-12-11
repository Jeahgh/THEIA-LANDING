import type { Prisma } from '@/generated/prisma';
import BillingSubmit from '@/components/profile/BillingSubmit';
import EmptyState from '@/components/ui/EmptyState';
import styles from '@/components/profile/BillingWorkspace.module.css';
import { billingPaymentMethod, billingToday, formatBillingDate, formatClp } from '@/lib/billing-format';
import { prisma } from '@/lib/prisma';
import { closePaymentReview } from './actions';
import { currentPage, field, pageSize, PaymentsPagination, ReceiptDownload } from './payment-ui';
import modalStyles from './AthleteBillingModal.module.css';

type HistoryProps = { scope: { userId: string; environment: string }; page: number; href: (next: number) => string };
type Movement = {
  id: string; source: 'invoice' | 'checkout'; plan: string; date: Date; paidAt: Date | null;
  amount: number; method: string | null; status: string; reference: string | null; adjustment: string | null;
  reason: string | null; reviewedAt: Date | null;
};
function movementDate(row: Movement) {
  if (row.paidAt && (row.method === 'MANUAL_TRANSFER' || row.method === 'OUTSIDE_FLOW')) return formatBillingDate(row.paidAt);
  return formatBillingDate(billingToday(row.paidAt ?? row.date));
}
const labels: Record<string, string> = {
  PAID: 'Confirmado', WAIVED: 'Exento', CANCELED: 'Anulado',
  OPEN: 'Intento pendiente', REJECTED: 'Rechazado', EXPIRED: 'Expirado', REVIEW: 'En revisión',
};

export async function AthletePaymentHistory({ scope, page, href, returnTo, admin }: HistoryProps & { returnTo: string; admin: boolean }) {
  const { environment, userId } = scope;
  const invoices: Prisma.BillingInvoiceWhereInput = { environment, subscription: scope, status: { in: ['PAID', 'WAIVED', 'CANCELED'] } };
  const checkouts = { ...scope, status: { not: 'PAID' as const } };
  const [invoiceCount, checkoutCount] = await Promise.all([
    prisma.billingInvoice.count({ where: invoices }),
    prisma.billingCheckout.count({ where: checkouts }),
  ]);
  const count = invoiceCount + checkoutCount;
  const index = currentPage(page, count);
  const rows = await prisma.$queryRaw<Movement[]>`
    SELECT * FROM (
      SELECT i.id, 'invoice' AS source, i."planName" AS plan, coalesce(i."paidAt", i."updatedAt") AS date,
        i."paidAt", i.amount, i."paymentMethod" AS method,
        i.status::text, i."flowOrder" AS reference, i."adminAdjustmentNote" AS adjustment,
        i."reviewReason" AS reason, i."reviewedAt"
      FROM "BillingInvoice" i JOIN "BillingSubscription" s ON s.id = i."subscriptionId" AND s.environment = i.environment
      WHERE s."userId" = ${userId} AND i.environment = ${environment} AND i.status IN ('PAID', 'WAIVED', 'CANCELED')
      UNION ALL
      SELECT c.id, 'checkout', c."planName", coalesce(c."paidAt", c."checkedAt", c."createdAt"),
        c."paidAt", coalesce(c."receivedAmount", c.amount), c."paymentMethod",
        c.status::text, c."flowOrder", NULL, c."reviewReason", c."reviewedAt"
      FROM "BillingCheckout" c
      WHERE c."userId" = ${userId} AND c.environment = ${environment} AND c.status <> 'PAID'
    ) movement
    ORDER BY CASE WHEN method IN ('MANUAL_TRANSFER', 'OUTSIDE_FLOW') THEN date::date
      ELSE ((date AT TIME ZONE 'UTC') AT TIME ZONE 'America/Santiago')::date END DESC, date DESC, source, id DESC
    LIMIT ${pageSize} OFFSET ${(index - 1) * pageSize}
  `;
  return <section aria-labelledby="athlete-payment-history">
    <h3 id="athlete-payment-history" className={modalStyles.sectionTitle}>Historial de pagos</h3>
    {rows.length ? <table className={modalStyles.historyTable}>
      <thead><tr>
        <th scope="col">Fecha</th>
        <th scope="col">Medio</th>
        <th scope="col">Importe</th>
        <th scope="col"><span className="sr-only">Comprobante o estado del pago</span></th>
      </tr></thead>
      <tbody>
      {rows.map((row) => {
        const requiresReview = row.reason && !row.reviewedAt;
        const label = requiresReview ? 'En revisión' : row.status === 'REVIEW' ? 'Revisión cerrada' : labels[row.status];
        const hasReceipt = admin && row.source === 'invoice' && row.status === 'PAID' && !requiresReview;
        const date = movementDate(row);
        return <tr key={row.source + row.id}>
          <td>{date}</td>
          <td>{row.status === 'WAIVED' || row.status === 'CANCELED' ? '—' : billingPaymentMethod(row.method)}</td>
          <td>{formatClp(row.status === 'WAIVED' ? 0 : row.amount)}</td>
          <td><div className="space-y-1">
            {hasReceipt ? <ReceiptDownload id={row.id} className={modalStyles.receipt}
              description={row.plan + ' del ' + date} reference={row.reference} /> : <p>{label}</p>}
            {admin && !hasReceipt && row.reference && <p className={modalStyles.muted}>Flow {row.reference}</p>}
            {admin && row.adjustment && <p className={modalStyles.muted}>{row.adjustment}</p>}
            {admin && row.reason && <p className={modalStyles.muted}>{row.reason}</p>}
            {admin && requiresReview && <details>
              <summary className="w-fit cursor-pointer font-semibold text-brand-blue">Registrar resolución</summary>
              <form action={closePaymentReview.bind(null, userId, row.source, row.id)} className="mt-2 space-y-3">
                <input type="hidden" name="returnTo" value={returnTo} />
                <label className={styles.label}>Resultado<textarea name="note" className={field} required minLength={5} maxLength={500} rows={2} /></label>
                <label className="flex items-start gap-2"><input type="checkbox" name="acknowledge" required />Verifiqué el importe y la referencia.</label>
                <BillingSubmit secondary>Cerrar revisión</BillingSubmit>
              </form>
            </details>}
          </div></td>
        </tr>;
      })}
      </tbody>
    </table> : <EmptyState tone="admin" className="py-3">No hay movimientos registrados.</EmptyState>}
    <PaymentsPagination page={index} count={count} href={href} />
  </section>;
}
