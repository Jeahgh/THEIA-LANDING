import { createHmac, timingSafeEqual } from 'node:crypto';

const paymentLinkLifetime = 24 * 60 * 60 * 1000;
const tokenPattern = /^(\d{13})\.([A-Za-z0-9_-]{43})$/;

type PaymentLinkInvoice = { id: string; amount: number; currency: string };

function paymentLinkSignature(invoice: PaymentLinkInvoice, userId: string, environment: string, expiresAt: number) {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!secret) return null;
  return createHmac('sha256', secret)
    .update(JSON.stringify(['theia-invoice-email', environment, userId, invoice.id, invoice.amount, invoice.currency, expiresAt]))
    .digest('base64url');
}

export function issuePaymentLink(origin: string, invoice: PaymentLinkInvoice, userId: string, environment: string, now = Date.now()) {
  const expiresAt = now + paymentLinkLifetime;
  const signature = paymentLinkSignature(invoice, userId, environment, expiresAt);
  if (!signature) return null;

  const url = new URL('/perfil/mensualidades/pagar/' + encodeURIComponent(invoice.id), origin);
  url.searchParams.set('enlace', `${expiresAt}.${signature}`);
  return url.href;
}

export function isPaymentLinkToken(value: string) {
  return tokenPattern.test(value);
}

export function isCurrentPaymentLink(token: string, invoice: PaymentLinkInvoice, userId: string, environment: string, now = Date.now()) {
  const match = tokenPattern.exec(token);
  if (!match) return false;
  const expiresAt = Number(match[1]);
  if (expiresAt <= now || expiresAt > now + paymentLinkLifetime) return false;

  const signature = paymentLinkSignature(invoice, userId, environment, expiresAt);
  return Boolean(signature && timingSafeEqual(Buffer.from(match[2]), Buffer.from(signature)));
}
