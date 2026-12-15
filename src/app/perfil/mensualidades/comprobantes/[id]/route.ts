import { requireActiveUser } from '@/lib/authz';
import { billingReceiptFile, receiptUserSelect } from '@/lib/billing-receipt';
import { getFlowEnvironment } from '@/lib/flow';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireActiveUser('/perfil/mensualidades/comprobantes/' + encodeURIComponent(id));
  const invoice = await prisma.billingInvoice.findFirst({
    where: { id, environment: getFlowEnvironment(), status: 'PAID',
      ...(user.role === 'ADMIN' ? {} : { subscription: { userId: user.id } }) },
    include: { subscription: { select: { user: { select: receiptUserSelect } } } },
  });
  const headers = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' };
  if (!invoice) return new Response(null, { status: 404, headers });

  const receipt = billingReceiptFile(invoice);
  return new Response(new Uint8Array(await receipt.render()), {
    headers: { ...headers, 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${receipt.filename}"` },
  });
}
