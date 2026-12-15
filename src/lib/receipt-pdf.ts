import { join } from 'node:path';
import PDFDocument from 'pdfkit';

type Receipt = {
  number: string;
  amount: string;
  currency: string;
  tax: { net: string; amount: string; rate: string } | null;
  status: string;
  underReview: boolean;
  sandbox: boolean;
  issuer: { name: string; taxId: string | null; email: string };
  athlete: string;
  email: string | null;
  billingAddress: string[];
  plan: string;
  period: string;
  paidAt: string | null;
  paymentMethod: string | null;
  reference: { label: string; value: string } | null;
};

const ink = '#171C24';
const muted = '#4D5765';
const border = '#C1C7CE';
const logo = join(process.cwd(), 'public', 'images', 'logo-theia.png');

type TableColumn = { label: string; value: string; width: number; align?: 'right' | 'center' };

export function renderReceiptPdf(receipt: Receipt) {
  const margin = 30;
  const title = 'Comprobante de pago';
  const document = new PDFDocument({
    size: 'LETTER', margin, lang: 'es-CL',
    info: { Title: title, Author: 'THEIA Triathlon Performance' },
  });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.once('end', () => resolve(Buffer.concat(chunks)));
    document.once('error', reject);
  });

  const right = document.page.width - margin;
  const width = right - margin;
  const partyWidth = 200;
  const payerX = margin + 222;
  const total = `${receipt.amount} ${receipt.currency}`;

  function rule(y: number, start = margin) {
    document.moveTo(start, y).lineTo(right, y).lineWidth(0.55).stroke(border);
  }

  function tableRow(y: number, cells: TableColumn[], field: 'label' | 'value') {
    let x = margin;
    let bottom = y;
    for (const cell of cells) {
      const pad = cell.align === 'right' && x + cell.width === right ? 0 : 8;
      document.text(cell[field], x, y, { width: cell.width - pad, align: cell.align, lineGap: 1 });
      bottom = Math.max(bottom, document.y);
      x += cell.width;
    }
    return bottom;
  }

  document.image(logo, right - 37, margin, { fit: [37, 37] });
  document.font('Helvetica-Bold').fontSize(18).fillColor(ink)
    .text(title, margin, 31, { width: width - 55 });
  if (receipt.sandbox) {
    document.font('Helvetica').fontSize(8.5).fillColor(muted).text('Modo de prueba', margin, 54);
  }

  const metadata: [string, string][] = [['N.º de comprobante', receipt.number]];
  if (receipt.paidAt) metadata.push(['Fecha de pago', receipt.paidAt]);
  if (receipt.underReview) metadata.push(['Estado', receipt.status]);
  let metadataY = 73;
  for (const [key, value] of metadata) {
    document.font('Helvetica-Bold').fontSize(9).fillColor(ink).text(key, margin, metadataY, { width: 92 });
    document.font('Helvetica').text(value, margin + 99, metadataY, { width: width - 99 });
    metadataY = document.y + 3;
  }

  const peopleY = metadataY + 21;
  document.font('Helvetica-Bold').fontSize(9).text(receipt.issuer.name, margin, peopleY, { width: partyWidth, lineGap: 2 });
  const issuerLines = [receipt.issuer.email];
  if (receipt.issuer.taxId) issuerLines.push(`RUT ${receipt.issuer.taxId}`);
  document.font('Helvetica').text(issuerLines.join('\n'), margin, document.y + 3, { width: partyWidth, lineGap: 2 });
  const issuerBottom = document.y;

  document.font('Helvetica-Bold').text('Datos de facturación', payerX, peopleY, { width: partyWidth });
  const payerLines = [receipt.athlete, ...receipt.billingAddress];
  if (receipt.email) payerLines.push(receipt.email);
  document.font('Helvetica').text(payerLines.join('\n'), payerX, document.y + 3, { width: partyWidth, lineGap: 2 });

  const headlineY = Math.max(issuerBottom, document.y) + 26;
  document.font('Helvetica-Bold').fontSize(14)
    .text(`${total} ${receipt.underReview ? 'recibidos' : 'pagados'}`, margin, headlineY, { width });

  const itemsY = document.y + 26;
  const priceWidth = 100;
  const planWidth = width - priceWidth * 2 - 40 - (receipt.tax ? 42 : 0);
  const unitPrice = receipt.tax ? `${receipt.tax.net} ${receipt.currency}` : total;
  const columns: TableColumn[] = [
    { label: 'Descripción', value: `${receipt.plan}\n${receipt.period}`, width: planWidth },
    { label: 'Cant.', value: '1', width: 40, align: 'center' },
    { label: 'Precio unitario', value: unitPrice, width: priceWidth, align: 'right' },
    ...(receipt.tax ? [{ label: 'IVA', value: receipt.tax.rate, width: 42, align: 'right' as const }] : []),
    { label: 'Importe', value: unitPrice, width: priceWidth, align: 'right' },
  ];
  document.font('Helvetica').fontSize(8).fillColor(muted);
  const headerBottom = tableRow(itemsY, columns, 'label');
  rule(headerBottom + 3);
  document.fontSize(9).fillColor(ink);
  const itemBottom = tableRow(headerBottom + 10, columns, 'value');

  const summaryLeft = right - 265;
  let totalY = itemBottom + 16;
  if (receipt.tax) {
    const taxRows = [['Subtotal neto', receipt.tax.net], [`IVA incluido (${receipt.tax.rate})`, receipt.tax.amount]];
    for (const [key, value] of taxRows) {
      document.text(key, summaryLeft, totalY, { width: 158 });
      document.text(`${value} ${receipt.currency}`, right - 100, totalY, { width: 100, align: 'right' });
      totalY = document.y + 4;
    }
  }
  rule(totalY, summaryLeft);
  document.font('Helvetica-Bold').text(receipt.underReview ? 'Importe recibido' : 'Total pagado', summaryLeft, totalY + 7, { width: 158 });
  document.text(total, right - 100, totalY + 7, { width: 100, align: 'right' });

  if (receipt.paymentMethod || receipt.reference) {
    document.font('Helvetica-Bold').fontSize(13).text('Detalle del pago', margin, document.y + 28, { width });
    const paymentY = document.y + 20;
    const payment: TableColumn[] = [{ label: 'Importe', value: total, width: 94, align: 'right' }];
    if (receipt.paidAt) payment.unshift({ label: 'Fecha de pago', value: receipt.paidAt, width: 117, align: 'right' });
    if (receipt.reference) payment.push({ ...receipt.reference, width: 124, align: 'right' });
    const paymentWidth = width - payment.reduce((sum, cell) => sum + cell.width, 0);
    const cells = [{ label: 'Medio de pago', value: receipt.paymentMethod ?? '', width: paymentWidth }, ...payment];
    document.font('Helvetica').fontSize(8).fillColor(muted);
    const header = tableRow(paymentY, cells, 'label');
    rule(header + 3);
    document.fontSize(9).fillColor(ink);
    document.y = tableRow(header + 10, cells, 'value');
  }

  const footerY = Math.max(document.page.height - margin - 18, document.y + 22);
  document.font('Helvetica').fontSize(8).fillColor(muted)
    .text('El documento tributario corresponde al emisor del servicio.', margin, footerY, { width });

  document.end();
  return result;
}
