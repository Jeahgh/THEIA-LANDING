import { handleFlowCallback } from '@/lib/billing-callback';

export const runtime = 'nodejs';

export async function POST(request: Request, context: { params: Promise<{ subscriptionId: string }> }) {
  const { subscriptionId } = await context.params;
  return handleFlowCallback(request, subscriptionId, true);
}

export async function GET(request: Request, context: { params: Promise<{ subscriptionId: string }> }) {
  const { subscriptionId } = await context.params;
  return handleFlowCallback(request, subscriptionId, true);
}
