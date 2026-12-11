import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as billingFormat from '../src/lib/billing-format.ts';
import { CLUB_INFO } from '../src/lib/constants.ts';
import { renderReceiptPdf } from '../src/lib/receipt-pdf.ts';

const source = await readFile(new URL('../src/app/perfil/mensualidades/comprobantes/[id]/route.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const receiptSource = await readFile(new URL('../src/lib/billing-receipt.ts', import.meta.url), 'utf8');
const receiptCode = ts.transpileModule(receiptSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function loadRoute(user, owner = 'athlete', { invoice = {}, environment = 'sandbox', env = {}, render = renderReceiptPdf } = {}) {
  const lookups = [];
  const receipt = {};
  const modules = {
    '@/lib/authz': { requireActiveUser: async () => { if (!user) throw new Error('Login required'); return user; } },
    '@/lib/billing-format': billingFormat,
    '@/lib/constants': { CLUB_INFO },
    '@/lib/flow': { getFlowEnvironment: () => environment },
    '@/lib/prisma': { prisma: { billingInvoice: { findFirst: async ({ where }) => {
      lookups.push(where);
      if (where.subscription && where.subscription.userId !== owner) return null;
      const date = new Date('2026-12-07T00:00:00Z');
      return { id: where.id, environment, amount: 120000, currency: 'CLP', planName: 'THEIA PRO', periodStart: date, periodEnd: date, paidAt: date,
        paymentMethod: 'MANUAL_TRANSFER', subscription: { user: { name: 'Andrés Muñoz', email: 'atleta@example.test' } }, ...invoice };
    } } } },
    '@/lib/receipt-pdf': { renderReceiptPdf: render },
    '@/lib/billing-receipt': receipt,
  };
  vm.runInNewContext(receiptCode, { exports: receipt, process: { env }, require: (key) => modules[key] });
  const exports = {};
  vm.runInNewContext(outputText, { exports, Response, process: { env }, require: (key) => modules[key] });
  return { lookups, get: () => exports.GET(new Request('http://localhost/perfil/mensualidades/comprobantes/invoice'), {
    params: Promise.resolve({ id: 'invoice' }),
  }) };
}

test('receipt downloads as a private PDF for the athlete or an administrator', async () => {
  for (const user of [{ id: 'athlete', role: 'USER' }, { id: 'administrator', role: 'ADMIN' }]) {
    const route = loadRoute(user);
    const response = await route.get();
    assert.equal(route.lookups[0].status, 'PAID');
    assert.equal(route.lookups[0].environment, 'sandbox');
    assert.equal(route.lookups[0].subscription?.userId, user.role === 'ADMIN' ? undefined : user.id);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(response.headers.get('Content-Type'), 'application/pdf');
    assert.match(response.headers.get('Content-Disposition'), /^attachment; filename="comprobante-theia-2026-12-07\.pdf"$/);
    assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  }
});

test('receipt lookup rejects a different athlete and requires a session first', async () => {
  assert.equal((await loadRoute({ id: 'different-athlete', role: 'USER' }).get()).status, 404);
  const guest = loadRoute(null);
  await assert.rejects(guest.get(), /Login required/);
  assert.equal(guest.lookups.length, 0);
});

test('receipt shows only available payment details and keeps internal notes private', async () => {
  const user = { id: 'athlete', role: 'USER' };
  const cases = [
    { invoice: { paymentMethod: 'webpay', flowOrder: '123456', paidAt: new Date('2026-12-11T02:15:00Z'), subscription: { user: {
      name: 'Nombre de cuenta', email: 'atleta@example.test',
      billingProfile: { name: 'Nombre de facturación', address: 'Dirección registrada', city: 'Santiago', region: null, country: 'Chile' },
    } } },
      environment: 'sandbox', method: 'Webpay', reference: null, date: '10 dic 2026, 23:15' },
    { invoice: { adminAdjustmentNote: 'Referencia: TR-001 · Observación interna' },
      environment: 'production', method: 'Transferencia directa', reference: { label: 'N.º de transferencia', value: 'TR-001' }, date: '7 dic 2026' },
    { invoice: { paymentMethod: 'Tarjeta de débito', paidAt: null },
      environment: 'production', method: 'Tarjeta de débito', reference: null, date: null },
    { invoice: { paymentMethod: null }, environment: 'sandbox', method: null, reference: null, date: '6 dic 2026, 21:00' },
  ];
  for (const { invoice, environment, method, reference, date } of cases) {
    const route = loadRoute(user, 'athlete', { invoice, environment, render: (receipt) => {
      assert.equal(receipt.sandbox, environment === 'sandbox');
      assert.equal(receipt.paymentMethod, method);
      assert.equal(receipt.number, 'invoice');
      assert.deepEqual(receipt.reference && { ...receipt.reference }, reference);
      assert.equal(receipt.paidAt, date);
      assert.equal(receipt.athlete, invoice.subscription ? 'Nombre de facturación' : 'Andrés Muñoz');
      assert.deepEqual([...receipt.billingAddress], invoice.subscription ? ['Dirección registrada', 'Santiago', 'Chile'] : []);
      assert.doesNotMatch(JSON.stringify(receipt), /Observación interna|123456/);
      return Buffer.from('%PDF-');
    } });
    assert.equal((await route.get()).status, 200);
  }
});

test('receipt uses the issuer for its environment and the same included VAT rules as checkout', async () => {
  const user = { id: 'athlete', role: 'USER' };
  const env = { BILLING_ISSUER_NAME: 'Emisor de producción', BILLING_ISSUER_RUT: '11.111.111-1', BILLING_PRICE_VAT_BPS: '1900' };
  const production = loadRoute(user, 'athlete', { env, environment: 'production', render: (receipt) => {
    assert.equal(receipt.issuer.name, env.BILLING_ISSUER_NAME);
    assert.equal(receipt.issuer.taxId, env.BILLING_ISSUER_RUT);
    assert.deepEqual({ ...receipt.tax }, { net: '$100.840', amount: '$19.160', rate: '19%' });
    assert.equal(receipt.amount, '$120.000');
    return Buffer.from('%PDF-');
  } });
  const sandbox = loadRoute(user, 'athlete', { env: { ...env, BILLING_PRICE_VAT_BPS: '' }, render: (receipt) => {
    assert.equal(receipt.issuer.name, CLUB_INFO.name);
    assert.equal(receipt.issuer.taxId, null);
    assert.deepEqual({ ...receipt.tax }, { net: '$100.840', amount: '$19.160', rate: '19%' });
    return Buffer.from('%PDF-');
  } });
  assert.equal((await production.get()).status, 200);
  assert.equal((await sandbox.get()).status, 200);
});
