import { notFound } from 'next/navigation';
import { NextResponse } from 'next/server';
import { requireActiveUser } from '@/lib/authz';
import { prisma } from '@/lib/prisma';
import { getFlowEnvironment, safeFlowCheckout } from '@/lib/flow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireActiveUser('/perfil/mensualidades');
  const { id } = await context.params;
  const invoice = await prisma.billingInvoice.findFirst({
    where: { id, environment: getFlowEnvironment(), status: 'PENDING', subscription: { userId: user.id } },
    select: { checkoutUrl: true },
  });
  if (!invoice?.checkoutUrl) notFound();
  return NextResponse.redirect(safeFlowCheckout(invoice.checkoutUrl), {
    status: 303, headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
  });
}
