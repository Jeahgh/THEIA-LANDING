import { NextResponse } from 'next/server';
import { checkoutResultPath, verifyCheckoutWithFlow } from '@/lib/billing-checkout';
import { getTrustedAppOrigin } from '@/lib/email-verification';
import { readUrlEncodedBodyWithLimit } from '@/lib/http-body';
import { consumeRateLimit } from '@/lib/rate-limit';

export async function handleCheckoutNotification(request: Request, id: string, returning: boolean) {
  const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
  if (!/^[a-z0-9]{10,64}$/.test(id)) return new NextResponse(null, { status: 404, headers });
  const origin = getTrustedAppOrigin();
  const destination = returning && origin ? new URL(checkoutResultPath(id), origin) : null;
  const rate = consumeRateLimit({ scope: 'flow-checkout', identifiers: [id], limit: 24, windowMs: 60_000 });
  if (!rate.allowed) return destination ? NextResponse.redirect(destination, { status: 303, headers }) : new NextResponse(null, { status: 429, headers });
  try {
    const params = request.method === 'GET' ? new URL(request.url).searchParams : await readUrlEncodedBodyWithLimit(request, 2048);
    const tokens = params.getAll('token');
    if (tokens.length !== 1 || !/^[\w-]{10,250}$/.test(tokens[0])) {
      if (destination) return NextResponse.redirect(destination, { status: 303, headers });
      return new NextResponse(null, { status: 400, headers });
    }
    const checkout = await verifyCheckoutWithFlow(id, tokens[0]);
    if (!checkout) return new NextResponse(null, { status: 404, headers });
    if (destination) return NextResponse.redirect(destination, { status: 303, headers });
    return NextResponse.json({ received: true }, { headers });
  } catch {
    // La conciliación y los reintentos de Flow vuelven a comprobar la misma orden.
    if (destination) return NextResponse.redirect(destination, { status: 303, headers });
    return new NextResponse(null, { status: 503, headers });
  }
}
