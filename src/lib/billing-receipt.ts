import type { BillingInvoice, Prisma } from '@/generated/prisma';
import { billingPaymentMethod, billingTaxBreakdown, billingToday, billingVatBasisPoints, formatBillingDate, formatBillingVatRate, formatClp } from '@/lib/billing-format';
import { CLUB_INFO } from '@/lib/constants';
import { renderReceiptPdf } from '@/lib/receipt-pdf';

export const receiptUserSelect = {
  name: true, email: true,
  billingProfile: { select: { name: true, address: true, city: true, region: true, country: true } },
} satisfies Prisma.UserSelect;

type ReceiptInvoice = BillingInvoice & {
  subscription: { user: Prisma.UserGetPayload<{ select: typeof receiptUserSelect }> };
};

const paymentTime = new Intl.DateTimeFormat('es-CL', {
  timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function receiptPaymentMethod(method: string | null) {
  const value = method?.trim();
  if (!value || /^flow$/i.test(value)) return null;
  if (/\b(cr[eé]dito|credit)\b/i.test(value)) return 'Tarjeta de crédito';
  if (/\b(d[eé]bito|debit)\b/i.test(value)) return 'Tarjeta de débito';
  if (/webpay/i.test(value)) return 'Webpay';
  return billingPaymentMethod(value).replace(/ vía Flow$/, '');
}

export function billingReceiptFile(invoice: ReceiptInvoice) {
  const transfer = invoice.paymentMethod === 'MANUAL_TRANSFER';
  const direct = transfer || invoice.paymentMethod === 'OUTSIDE_FLOW';
  const paidOn = invoice.paidAt ? formatBillingDate(direct ? invoice.paidAt : billingToday(invoice.paidAt)) : null;
  const paidTime = invoice.paidAt && !direct ? paymentTime.format(invoice.paidAt) : null;
  // El registro manual guarda la referencia delante de la observación interna.
  const manualReference = direct && invoice.adminAdjustmentNote?.match(/^Referencia: (.+?)(?: · |$)/)?.[1].trim();
  const sandbox = invoice.environment === 'sandbox';
  const issuerName = sandbox ? process.env.BILLING_SANDBOX_ISSUER_NAME : process.env.BILLING_ISSUER_NAME;
  const issuerTaxId = sandbox ? process.env.BILLING_SANDBOX_ISSUER_RUT : process.env.BILLING_ISSUER_RUT;
  const vatBps = billingVatBasisPoints(process.env.BILLING_PRICE_VAT_BPS, sandbox);
  const vat = billingTaxBreakdown(invoice.amount, vatBps);
  const { name, email, billingProfile } = invoice.subscription.user;
  const billingAddress = [billingProfile?.address, billingProfile?.city, billingProfile?.region, billingProfile?.country]
    .map((line) => line?.trim()).filter((line): line is string => Boolean(line));
  const period = `${formatBillingDate(invoice.periodStart)} al ${formatBillingDate(invoice.periodEnd)}`;
  const amount = formatClp(invoice.amount);
  const summary = { plan: invoice.planName, amount: `${amount} ${invoice.currency}`, period, paidOn, paidTime };
  return {
    filename: `comprobante-theia-${invoice.periodStart.toISOString().slice(0, 10)}.pdf`,
    summary,
    render: () => renderReceiptPdf({
      number: invoice.id, amount, currency: invoice.currency,
      tax: vat && vatBps !== null ? { net: formatClp(vat.net), amount: formatClp(vat.tax), rate: formatBillingVatRate(vatBps) } : null,
      status: invoice.reviewReason ? (invoice.reviewedAt ? 'Revisión registrada' : 'Pago en revisión') : 'Pago confirmado',
      underReview: Boolean(invoice.reviewReason), sandbox,
      issuer: { name: issuerName?.trim() || CLUB_INFO.name, taxId: issuerTaxId?.trim() || null, email: CLUB_INFO.financeEmail },
      athlete: billingProfile?.name?.trim() || name || 'Atleta THEIA', email, billingAddress,
      plan: invoice.planName, period, paidAt: paidTime ? `${paidOn}, ${paidTime}` : paidOn,
      paymentMethod: receiptPaymentMethod(invoice.paymentMethod),
      reference: manualReference ? { label: transfer ? 'N.º de transferencia' : 'Referencia del pago', value: manualReference } : null,
    }),
  };
}
