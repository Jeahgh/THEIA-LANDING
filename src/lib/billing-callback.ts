import { NextResponse } from 'next/server';
import { readUrlEncodedBodyWithLimit } from '@/lib/http-body';
import { confirmBillingCard, confirmFlowPayment } from '@/lib/billing';
import { getTrustedAppOrigin } from '@/lib/email-verification';
import { consumeRateLimit } from '@/lib/rate-limit';

export async function handleFlowCallback(request: Request, id: string, card = false) {
  const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
  let message: string | null = null;
  try {
    if (!/^[a-zA-Z0-9_-]{10,100}$/.test(id)) throw new Error();
    const parameters = request.method === 'GET' ? new URL(request.url).searchParams :
      await readUrlEncodedBodyWithLimit(request, 2048);
    const tokens = parameters.getAll('token');
    if (tokens.length !== 1 || !/^[a-zA-Z0-9_-]{10,250}$/.test(tokens[0])) {
      return NextResponse.json({ error: 'invalid_token' }, { status: 400, headers });
    }
    const rate = consumeRateLimit({ scope: 'flow-callback', identifiers: [id], limit: 120, windowMs: 60_000 });
    if (!rate.allowed) return NextResponse.json({ error: 'rate_limited' }, { status: 429, headers });
    if (card) await confirmBillingCard(id, tokens[0]);
    else await confirmFlowPayment(id, tokens[0]);
  } catch {
    if (!card) return NextResponse.json({ error: 'confirmation_pending' }, { status: 503, headers });
    message = 'El registro está pendiente de confirmar. Actualiza el estado desde Mis mensualidades.';
  }
  if (card) {
    const origin = getTrustedAppOrigin();
    if (!origin) return NextResponse.json({ error: 'app_url_missing' }, { status: 503, headers });
    const destination = new URL('/perfil/mensualidades', origin);
    destination.searchParams.set(message ? 'error' : 'notice', message ?? 'Registro de tarjeta confirmado con Flow.');
    return NextResponse.redirect(destination, { status: 303, headers });
  }
  return NextResponse.json({ received: true }, { headers });
}
