import { handleCheckoutNotification } from '@/lib/billing-checkout-callback';
import { flowCallbackProbe } from '@/lib/flow';

export const runtime = 'nodejs';

export function HEAD() { return flowCallbackProbe(); }

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleCheckoutNotification(request, (await context.params).id, true);
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleCheckoutNotification(request, (await context.params).id, true);
}
