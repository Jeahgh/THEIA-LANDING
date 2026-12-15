import { NextResponse } from 'next/server';
import { readUrlEncodedBodyWithLimit } from '@/lib/http-body';
import { confirmBillingCard, confirmFlowPayment } from '@/lib/billing';
import { additionalCardNotice, renewalNotice } from '@/lib/billing-format';
import { confirmAdditionalCard, isAdditionalCardId } from '@/lib/billing-payment-methods';
import { getTrustedAppOrigin } from '@/lib/email-verification';
import { consumeRateLimit } from '@/lib/rate-limit';

export async function handleFlowCallback(request: Request, id: string, card = false) {
  const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
  let notice: string | undefined;
  try {
    if (!/^[a-zA-Z0-9_-]{10,100}$/.test(id)) throw new Error();
    const parameters = request.method === 'GET' ? new URL(request.url).searchParams :
      await readUrlEncodedBodyWithLimit(request, 2048);
    const tokens = parameters.getAll('token');
    if (tokens.length !== 1 || !/^[a-zA-Z0-9_-]{10,250}$/.test(tokens[0])) {
      if (!card) return NextResponse.json({ error: 'invalid_token' }, { status: 400, headers });
    } else {
      const rate = consumeRateLimit({ scope: 'flow-callback', identifiers: [id], limit: 120, windowMs: 60_000 });
      if (!rate.allowed) return NextResponse.json({ error: 'rate_limited' }, { status: 429, headers });
      if (card) {
        if (isAdditionalCardId(id)) {
          if (await confirmAdditionalCard(id, tokens[0])) notice = additionalCardNotice;
        } else {
          await confirmBillingCard(id, tokens[0]);
          notice = renewalNotice.enabled;
        }
      } else await confirmFlowPayment(id, tokens[0]);
    }
  } catch {
    if (!card) return NextResponse.json({ error: 'confirmation_pending' }, { status: 503, headers });
  }
  if (card) {
    const origin = getTrustedAppOrigin();
    if (!origin) return NextResponse.json({ error: 'app_url_missing' }, { status: 503, headers });
    const destination = new URL('/perfil/mensualidades', origin);
    if (notice) destination.searchParams.set('notice', notice);
    destination.hash = 'medios-de-pago';
    return NextResponse.redirect(destination, { status: 303, headers });
  }
  return NextResponse.json({ received: true }, { headers });
}
