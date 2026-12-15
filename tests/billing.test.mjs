import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as flow from '../src/lib/flow.ts';
import * as billingFormat from '../src/lib/billing-format.ts';
import * as billingPaymentLink from '../src/lib/billing-payment-link.ts';
import * as paymentNavigation from '../src/app/admin/pagos/payment-navigation.ts';
import { billingToday, invoiceLabel, subscriptionLabel } from '../src/lib/billing-format.ts';
import { readUrlEncodedBodyWithLimit, RequestBodyTooLargeError } from '../src/lib/http-body.ts';
import * as httpBody from '../src/lib/http-body.ts';
import { NextResponse } from 'next/server.js';
import { CLUB_INFO } from '../src/lib/constants.ts';
import { renderReceiptPdf } from '../src/lib/receipt-pdf.ts';

async function loadModule(relative, modules, additions = {}) {
  const source = await readFile(new URL(relative, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, URL, URLSearchParams, Date, console, ...additions,
    require: (name) => {
      if (name === '@/lib/billing-account-lock' && !(name in modules)) return { lockBillingAccount: async () => {} };
      if (name === '@/lib/billing-checkout' && !(name in modules)) return {};
      if (name === '@/lib/billing-enrollment' && !(name in modules)) return {};
      if (name === '@/lib/billing-notices' && !(name in modules)) return { recordBillingNotice: async () => {}, sendPendingBillingNotices: async () => {} };
      if (name === '@/lib/billing-receipt' && !(name in modules)) return {};
      if (name === '@/lib/billing-address' && !(name in modules)) return billingAddress;
      if (name === '@/lib/billing-payment-methods' && !(name in modules)) return { isAdditionalCardId: () => false };
      assert.ok(name in modules, 'Unexpected module ' + name);
      if (name === '@/lib/flow' && modules[name].assertFlowCallbacksReachable === flow.assertFlowCallbacksReachable) {
        return { ...modules[name], assertFlowCallbacksReachable: async () => {} };
      }
      return modules[name];
    },
  });
  return exports;
}
const billingAddress = await loadModule('../src/lib/billing-address.ts', {
  './chile-regions.json': { default: JSON.parse(await readFile(new URL('../src/lib/chile-regions.json', import.meta.url), 'utf8')) },
});
const validation = await loadModule('../src/lib/billing-validation.ts', { '@/lib/flow': flow });
const billingRequests = await loadModule('../src/lib/billing-requests.ts', {});
const paymentFilters = await loadModule('../src/app/admin/pagos/payment-filters.ts', {
  '@/lib/billing-format': billingFormat, '@/lib/billing-validation': validation, './payment-navigation': paymentNavigation,
});
const baseInvoice = {
  id: 123, subscriptionId: 'sus_owned', customerId: 'cus_owned', subject: 'Plan mensual',
  amount: 40000, currency: 'CLP', period_start: '2026-11-09 00:00:00',
  period_end: '2026-12-08 00:00:00', due_date: '2026-11-09 00:00:00', status: 1,
  payment: {
    flowOrder: 456, commerceOrder: 'sus_owned_123', status: 2, amount: 40000, currency: 'CLP',
    paymentData: { date: '2026-11-09 12:00:00', amount: 40000, currency: 'CLP', fee: 1376, balance: 38624 },
  },
};
const subscription = { flowSubscriptionId: 'sus_owned', flowCustomerId: 'cus_owned' };

test('abandoning an old checkout cannot close an enrolled account with an unpaid obligation', async () => {
  const claims = [];
  const { cancelSubscription } = await loadModule('../src/lib/billing.ts', {
    'node:crypto': { randomUUID: () => 'claim' },
    '@/lib/billing-format': billingFormat,
    '@/lib/billing-validation': validation,
    '@/lib/email-verification': {},
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', flowRequest: () => assert.fail('No Flow request expected') },
    '@/lib/prisma': { prisma: {
      billingSubscription: {
        updateMany: async ({ data }) => { claims.push(data.lockToken); return { count: 1 }; },
        findUniqueOrThrow: async () => ({ id: 'legacy', environment: 'sandbox', closedAt: null, startedOn: null, paidUntil: null }),
      },
      billingInvoice: { count: async ({ where }) => {
        assert.equal(where.subscriptionId, 'legacy');
        assert.ok(where.OR.some((candidate) => candidate.isObligation && candidate.status === 'PENDING'));
        return 1;
      } },
    } },
  });
  await assert.rejects(cancelSubscription('legacy', true), /ya está asociada/);
  assert.deepEqual(claims, ['claim', null]);
});

test('Flow signing sorts parameter names before signing raw values', () => {
  const expected = createHmac('sha256', 'secret').update('amount40000apiKeykeysubjectPlan & mes').digest('hex');
  assert.equal(flow.signFlowParameters({ subject: 'Plan & mes', amount: '40000', apiKey: 'key' }, 'secret'), expected);
});

test('Flow client uses signed form data, sandbox by default, fixed endpoints and bounded requests', async () => {
  const requests = [];
  const client = await loadModule('../src/lib/flow.ts', { 'node:crypto': { createHmac } }, {
    process: { env: { FLOW_API_KEY: 'fake-key', FLOW_SECRET_KEY: 'fake-secret', FLOW_PUBLIC_URL: 'https://theia-test.example' } },
    AbortSignal,
    fetch: async (url, options) => {
      requests.push({ url, options });
      return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
    },
  });
  await client.flowRequest('subscription/create', { amount: 40000, subject: 'Plan & mes' }, 'POST');
  const { url, options } = requests[0];
  assert.equal(url.origin, 'https://sandbox.flow.cl');
  assert.equal(url.pathname, '/api/subscription/create');
  const form = new URLSearchParams(options.body);
  const unsigned = Object.fromEntries(form);
  delete unsigned.s;
  assert.equal(form.get('s'), flow.signFlowParameters(unsigned, 'fake-secret'));
  assert.equal(form.get('subject'), 'Plan & mes');
  assert.equal(options.redirect, 'error');
  assert.equal(options.cache, 'no-store');
  await assert.rejects(client.flowRequest('https://evil.example/api/steal'), /no es válida/);
  assert.equal(requests.length, 1);
  assert.throws(() => client.safeFlowCheckout('https://www.flow.cl/app/pay'), /entorno/);
  assert.throws(() => client.safeFlowCheckout('https://sandbox.flow.cl.evil.example/pay'), /entorno/);
  assert.match(client.safeFlowCheckout('https://sandbox.flow.cl/app/pay?token=fake'), /^https:\/\/sandbox.flow.cl\//);
});

test('missing credentials, invalid environments and nonpublic callback origins disable payments', async () => {
  for (const env of [
    {}, { FLOW_ENVIRONMENT: 'test' },
    { FLOW_API_KEY: 'fake', FLOW_SECRET_KEY: 'fake', FLOW_PUBLIC_URL: 'http://localhost:3000' },
    { FLOW_API_KEY: 'fake', FLOW_SECRET_KEY: 'fake', FLOW_PUBLIC_URL: 'https://user:pass@example.test' },
    { FLOW_API_KEY: 'fake', FLOW_SECRET_KEY: 'fake', FLOW_ENVIRONMENT: 'production', FLOW_PUBLIC_URL: 'https://example.trycloudflare.com' },
  ]) {
    const client = await loadModule('../src/lib/flow.ts', { 'node:crypto': { createHmac } }, { process: { env } });
    assert.equal(client.isFlowConfigured(), false);
  }
});

test('Compose Sandbox discovers the current tunnel and production uses the configured HTTPS domain', async () => {
  const env = { NODE_ENV: 'development', FLOW_SANDBOX_TUNNEL_DISCOVERY: '1', FLOW_ENVIRONMENT: 'sandbox',
    FLOW_API_KEY: 'fake', FLOW_SECRET_KEY: 'fake', FLOW_PUBLIC_URL: 'https://old.trycloudflare.com' };
  let hostname = 'first.trycloudflare.com';
  let discoveryCalls = 0;
  const client = await loadModule('../src/lib/flow.ts', { 'node:crypto': { createHmac } }, {
    process: { env }, AbortSignal, fetch: async (url, options) => {
      assert.equal(url, 'http://flow-tunnel:20241/quicktunnel');
      assert.equal(options.redirect, 'error');
      assert.equal(options.cache, 'no-store');
      discoveryCalls++;
      return Response.json({ hostname });
    },
  });
  assert.equal(client.isFlowConfigured(), true);
  assert.equal(await client.getFlowCallbackOrigin(), 'https://first.trycloudflare.com');
  hostname = 'https://second.trycloudflare.com';
  assert.equal(await client.getFlowCallbackOrigin(), 'https://second.trycloudflare.com');
  hostname = 'trycloudflare.com.example.test';
  await assert.rejects(client.getFlowCallbackOrigin(), client.FlowCallbackUnavailableError);

  env.FLOW_PUBLIC_URL = 'https://sandbox.example.test';
  assert.equal(await client.getFlowCallbackOrigin(), env.FLOW_PUBLIC_URL);
  env.FLOW_ENVIRONMENT = 'production';
  env.FLOW_PUBLIC_URL = '';
  env.AUTH_URL = 'https://theia.example.test';
  assert.equal(await client.getFlowCallbackOrigin(), env.AUTH_URL);
  env.FLOW_PUBLIC_URL = 'https://old.trycloudflare.com';
  assert.equal(client.isFlowConfigured(), false);
  assert.equal(discoveryCalls, 3);
});

test('a paid invoice requires matching customer, subscription, currency and provider-confirmed amounts', () => {
  const result = validation.verifyFlowInvoice(baseInvoice, subscription);
  assert.equal(result.periodStart.toISOString(), '2026-11-09T00:00:00.000Z');
  for (const invoice of [
    { ...baseInvoice, customerId: 'cus_other' },
    { ...baseInvoice, subscriptionId: 'sus_other' },
    { ...baseInvoice, currency: 'USD' },
    { ...baseInvoice, amount: 40000.5 },
    { ...baseInvoice, payment: { ...baseInvoice.payment, status: 1 } },
    { ...baseInvoice, payment: { ...baseInvoice.payment, amount: 39999 } },
    { ...baseInvoice, payment: { ...baseInvoice.payment, paymentData: { ...baseInvoice.payment.paymentData, amount: 39999 } } },
    { ...baseInvoice, period_end: '2026-10-01' },
  ]) assert.throws(() => validation.verifyFlowInvoice(invoice, subscription), /Flow|período/);
});

test('a webhook for another invoice and an approval racing the invoice update are not acknowledged as paid', () => {
  assert.equal(validation.paymentMatchesInvoice(baseInvoice.payment, baseInvoice), true);
  assert.equal(validation.paymentMatchesInvoice({ ...baseInvoice.payment, flowOrder: 999 }, baseInvoice), false);
  assert.equal(validation.paymentMatchesInvoice(baseInvoice.payment, { ...baseInvoice, status: 0 }), false);
});

test('billing date boundaries follow Chile and retain the full paid last day', () => {
  assert.equal(billingToday(new Date('2026-12-09T01:00:00Z')), '2026-12-08');
  const state = { paidUntil: new Date('2026-12-08T00:00:00Z'), closedAt: null, cancelAtPeriodEnd: false };
  assert.equal(subscriptionLabel(state, new Date('2026-12-09T01:00:00Z')), 'Activa');
  assert.equal(subscriptionLabel(state, new Date('2026-12-09T04:00:00Z')), 'Pendiente de renovación');
  assert.equal(invoiceLabel('PENDING', new Date('2026-12-08T00:00:00Z'), new Date('2026-12-09T01:00:00Z')), 'Pendiente');
  assert.equal(validation.flowPaymentDate('2026-11-09 12:00:00').toISOString(), '2026-11-09T15:00:00.000Z');
  assert.equal(validation.flowPaymentDate('2026-06-09 12:00:00').toISOString(), '2026-06-09T16:00:00.000Z');
  assert.throws(() => validation.flowDate('2026-02-30'), /fecha/);
});

test('paid invoices email a PDF attachment, authenticated link and local payment details', async () => {
  const template = await loadModule('../src/lib/email-verification.ts', { crypto: {}, 'nodemailer-smtp': {} });
  const sent = [];
  const updates = [];
  const invoices = [{ id: 'online', paidAt: new Date('2026-12-11T02:15:00Z'), paymentMethod: 'Webpay' },
    { id: 'transfer', paidAt: new Date('2026-12-10T00:00:00Z'), paymentMethod: 'MANUAL_TRANSFER' }].map((invoice) => ({ ...invoice,
    planName: 'THEIA <PRO>', amount: 60000, currency: 'CLP', environment: 'sandbox',
    periodStart: new Date('2026-12-10'), periodEnd: new Date('2027-01-09'), flowOrder: 'private-reference',
    subscription: { user: { email: 'receipt@example.test' } },
  }));
  const { sendPendingReceipts } = await loadModule('../src/lib/billing.ts', {
    'node:crypto': {},
    '@/lib/billing-format': billingFormat,
    '@/lib/billing-validation': validation,
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox' },
    '@/lib/billing-receipt': await loadModule('../src/lib/billing-receipt.ts', {
      '@/lib/billing-format': billingFormat, '@/lib/constants': { CLUB_INFO }, '@/lib/receipt-pdf': { renderReceiptPdf },
    }, { process: { env: {} } }),
    '@/lib/email-verification': { ...template, getTrustedAppOrigin: () => 'https://theia.example.test', sendEmail: async (mail) => {
      sent.push(mail);
      return true;
    } },
    '@/lib/prisma': { prisma: { billingInvoice: {
      findMany: async () => invoices,
      updateMany: async ({ data }) => {
        if (data.notificationSentAt) updates.push(data);
        return { count: 1 };
      },
    } } },
  });
  await sendPendingReceipts('subscription');
  assert.equal(sent.length, 2);
  assert.ok(sent.every(({ subject }) => subject === 'THEIA: Pago confirmado'));
  assert.match(sent[0].html, /<a href="https:\/\/theia.example.test\/perfil\/mensualidades\/comprobantes\/online"[^>]*>Descargar comprobante<\/a>/);
  assert.match(sent[0].html, /THEIA &lt;PRO&gt;/);
  assert.match(sent[0].text, /10 dic 2026 · 23:15/);
  assert.match(sent[1].text, /Fecha del pago — 10 dic 2026\n/);
  assert.match(sent[0].html, /https:\/\/theia.example.test\/perfil\/solicitudes/);
  assert.equal(sent[0].attachments[0].filename, 'comprobante-theia-2026-12-10.pdf');
  assert.equal(sent[0].attachments[0].contentType, 'application/pdf');
  assert.equal(sent[0].attachments[0].content.subarray(0, 5).toString(), '%PDF-');
  assert.doesNotMatch(sent[0].text + sent[0].html, /private-reference|Webpay|localhost/);
  assert.ok(updates.every(({ notificationSentAt, notificationClaimedAt }) => notificationSentAt instanceof Date && notificationClaimedAt === null));
});

test('payment dates use Chilean midnight and receipts preserve the gross amount when VAT is configured', () => {
  assert.equal(validation.flowPaymentDate('2026-12-01 00:00:00').toISOString(), '2026-12-01T03:00:00.000Z');
  assert.equal(paymentFilters.reportDate('2026-02-30'), null);
  assert.deepEqual(billingFormat.billingTaxBreakdown(100000, 1900), { net: 84034, tax: 15966 });
  assert.equal(billingFormat.billingTaxBreakdown(100000, null), null);
});

test('included VAT defaults to 19 percent in Sandbox and follows the configuration in production', () => {
  const sandboxRate = billingFormat.billingVatBasisPoints(undefined, true);
  assert.equal(billingFormat.formatBillingVatRate(sandboxRate), '19%');
  assert.deepEqual(billingFormat.billingTaxBreakdown(60000, sandboxRate), { net: 50420, tax: 9580 });
  assert.deepEqual(billingFormat.billingTaxBreakdown(720000, sandboxRate), { net: 605042, tax: 114958 });
  assert.equal(billingFormat.billingVatBasisPoints('', true), 1900);
  assert.equal(billingFormat.billingVatBasisPoints('0', true), null);
  assert.equal(billingFormat.billingVatBasisPoints('', false), null);
  assert.equal(billingFormat.billingVatBasisPoints('1900', false), 1900);
  assert.equal(billingFormat.billingVatBasisPoints('bad-value', false), null);
});

test('confirmed lifecycle changes queue distinct emails and retry a failed delivery without repeating the event', async () => {
  const template = await loadModule('../src/lib/email-verification.ts', { crypto: {}, 'nodemailer-smtp': {} });
  const paidUntil = new Date(billingToday() + 'T00:00:00Z');
  const state = {
    ...subscription, id: 'active-subscription', flowPlanId: 'plan', userId: 'athlete', environment: 'sandbox',
    planName: 'THEIA <RUN>', user: { email: 'athlete@example.test' }, startedOn: paidUntil,
    paidUntil, authorizedAt: new Date(), registerToken: 'test-token', autoRenew: false, cancelAtPeriodEnd: false, closedAt: null,
  };
  const events = [];
  const delivered = [];
  let failDelivery = true;
  let approved = false;
  let cardLast4 = null;
  let scheduled = false;
  let closed = false;
  const db = {
    billingSubscription: { updateMany: async () => ({ count: 1 }), findUniqueOrThrow: async () => ({ ...state }),
      update: async ({ data }) => Object.assign(state, data) },
    billingInvoice: { findMany: async () => [] },
    billingEvent: {
      create: async ({ data }) => events.push({ ...data, id: String(events.length + 1), notificationClaimedAt: null, notificationSentAt: null }),
      findMany: async () => events.filter((event) => !event.notificationSentAt).map((event) => ({ ...event, user: state.user })),
      updateMany: async ({ where, data }) => {
        const event = events.find(({ id }) => id === where.id);
        if (where.OR && event.notificationClaimedAt && event.notificationClaimedAt >= where.OR[1].notificationClaimedAt.lt) return { count: 0 };
        Object.assign(event, data);
        return { count: 1 };
      },
    },
  };
  db.$transaction = async (callback) => callback(db);
  const modules = {
    'node:crypto': { randomUUID: () => 'lock' }, '@/lib/prisma': { prisma: db },
    '@/lib/billing-validation': validation, '@/lib/billing-format': billingFormat,
    '@/lib/email-verification': { ...template, getTrustedAppOrigin: () => 'https://theia.example', sendEmail: async (mail) => {
      if (failDelivery) throw new Error('test delivery failure');
      delivered.push(mail);
      return true;
    } },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', flowRequest: async (endpoint) => {
      if (endpoint === 'customer/getRegisterStatus') return { status: approved ? 1 : 0, customerId: state.flowCustomerId };
      if (endpoint === 'customer/get') return { customerId: state.flowCustomerId, last4CardDigits: cardLast4, pay_mode: cardLast4 ? 'auto' : 'manual' };
      if (endpoint === 'customer/unRegister') { cardLast4 = null; return; }
      if (endpoint === 'subscription/get') return {
        subscriptionId: state.flowSubscriptionId, customerId: state.flowCustomerId, planId: state.flowPlanId,
        status: closed ? 4 : 1, cancel_at_period_end: scheduled ? 1 : 0, invoices: [],
      };
      if (endpoint === 'subscription/cancel') { scheduled = true; return; }
      assert.fail(endpoint);
    } },
  };
  const notices = await loadModule('../src/lib/billing-notices.ts', modules, { console: { error: () => {} } });
  const billing = await loadModule('../src/lib/billing.ts', { ...modules, '@/lib/billing-notices': notices });

  await assert.rejects(billing.confirmBillingCard(state.id, 'test-token'), /no fue aprobado/);
  assert.equal(events.length, 0);
  approved = true;
  cardLast4 = '9876';
  assert.equal(await billing.recoverBillingCardRegistration(state.id), true);
  assert.equal(state.autoRenew, true);
  assert.equal(state.cardLast4, '9876');
  assert.equal(state.registerToken, null);
  assert.equal(events.length, 1);
  assert.equal(events[0].notificationSentAt, null);
  failDelivery = false;
  events[0].notificationClaimedAt = new Date(0);
  await assert.rejects(billing.confirmBillingCard(state.id, 'test-token'), /no corresponde/);
  assert.equal(await billing.recoverBillingCardRegistration(state.id), false);
  await billing.removeBillingCard(state.id);
  await billing.removeBillingCard(state.id);
  await billing.cancelSubscription(state.id);
  await billing.cancelSubscription(state.id);
  closed = true;
  await billing.refreshSubscription(state.id);
  assert.deepEqual(delivered.map(({ subject }) => subject), [
    'THEIA: Renovación automática activada', 'THEIA: Renovación automática desactivada', 'THEIA: Baja del plan confirmada',
  ]);
  assert.equal(events.length, 3);
  assert.ok(events.every((event) => event.notificationSentAt instanceof Date));
  assert.match(delivered[1].text, /manualmente/);
  assert.match(delivered[2].text, /hasta el/);
  for (const { html, text } of delivered) {
    assert.match(html, /href="https:\/\/theia\.example\/perfil\/mensualidades"/);
    assert.ok(text.split('\n').includes('https://theia.example/perfil/mensualidades'));
  }
  assert.match(delivered[2].html, /https:\/\/theia.example\/perfil\/solicitudes/);
  assert.match(delivered[2].html, /THEIA &lt;RUN&gt;/);
  assert.doesNotMatch(delivered.map(({ text }) => text).join(' '), /9876/);
});

test('a subscription ended by Flow stays on the athlete roster until an explicit withdrawal', async () => {
  const state = { ...subscription, userId: 'athlete', environment: 'sandbox', flowPlanId: 'plan', startedOn: new Date('2026-11-07'),
    paidUntil: new Date('2026-12-07'), closedAt: null, cancelAtPeriodEnd: false, autoRenew: false, user: { email: null } };
  const prisma = {
    billingSubscription: { updateMany: async () => ({ count: 1 }), findUniqueOrThrow: async () => ({ ...state }),
      update: async ({ data }) => Object.assign(state, data) },
    billingInvoice: { findMany: async () => [] },
  };
  prisma.$transaction = async (callback) => callback(prisma);
  const billing = await loadModule('../src/lib/billing.ts', {
    'node:crypto': { randomUUID: () => 'lease' }, '@/lib/prisma': { prisma },
    '@/lib/billing-validation': validation, '@/lib/billing-format': billingFormat, '@/lib/email-verification': {},
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', flowRequest: async (endpoint) => {
      if (endpoint === 'customer/get') return { customerId: state.flowCustomerId, pay_mode: 'manual' };
      assert.equal(endpoint, 'subscription/get');
      return { subscriptionId: state.flowSubscriptionId, customerId: state.flowCustomerId, planId: state.flowPlanId,
        status: 4, cancel_at_period_end: 0, invoices: [] };
    } },
  });
  await billing.refreshSubscription(state.id);
  assert.equal(state.closedAt, null);
  assert.ok(state.providerEndedAt instanceof Date);
  assert.equal(subscriptionLabel(state, new Date('2026-12-11')), 'Pendiente de renovación');
  await billing.cancelSubscription(state.id);
  assert.ok(state.closedAt instanceof Date);
});

test('a verified linked card enables renewal immediately and the last card can be removed from an older plan', async () => {
  const paidUntil = new Date(billingToday() + 'T00:00:00Z');
  const account = {
    ...subscription, id: 'existing-subscription', flowPlanId: 'plan', userId: 'athlete', environment: 'sandbox',
    billingCycle: 'MONTHLY', amount: 60000, paidUntil, user: {}, cardLast4: '9876', autoRenew: false, authorizedAt: null,
  };
  let remoteCard = '9876';
  let mode = 'auto';
  let observesRemoval = false;
  const additions = [];
  const operations = [];
  const prisma = {
    billingSubscription: { updateMany: async () => ({ count: 1 }), findUniqueOrThrow: async () => ({ ...account }),
      update: async ({ data }) => Object.assign(account, data) },
    billingInvoice: { findMany: async () => [] },
  };
  prisma.$transaction = async (callback) => callback(prisma);
  const billing = await loadModule('../src/lib/billing.ts', {
    'node:crypto': { randomUUID: () => 'lock' }, '@/lib/prisma': { prisma },
    '@/lib/billing-validation': validation, '@/lib/billing-format': billingFormat, '@/lib/email-verification': {},
    '@/lib/billing-payment-methods': { beginAdditionalCardRegistration: async ({ id }) => {
      additions.push(id);
      return 'https://sandbox.flow.cl/register?token=separate-card';
    } },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', canEnrollAutoRenew: () => true,
      getFlowConfiguration: () => ({ publicUrl: 'https://theia.example' }), flowRequest: async (endpoint) => {
        operations.push(endpoint);
        if (endpoint === 'customer/get') return { customerId: account.flowCustomerId, last4CardDigits: remoteCard, pay_mode: mode };
        if (endpoint === 'customer/unRegister') { if (observesRemoval) { remoteCard = null; mode = 'manual'; } return; }
        if (endpoint === 'customer/register') return { url: 'https://sandbox.flow.cl/register', token: 'registration-test' };
        assert.equal(endpoint, 'subscription/get');
        return { subscriptionId: account.flowSubscriptionId, customerId: account.flowCustomerId, planId: account.flowPlanId,
          status: 1, cancel_at_period_end: 0, invoices: [] };
      },
    },
  });

  await assert.rejects(billing.registerBillingCard(account.id, 40000, 'MONTHLY', true), /importe.*cambió/);
  assert.deepEqual(operations, []);
  assert.equal(await billing.registerBillingCard(account.id, 60000, 'MONTHLY', true), undefined);
  assert.equal(account.autoRenew, true);
  assert.deepEqual(operations, ['customer/get', 'subscription/get']);
  assert.match(await billing.registerBillingCard(account.id, 60000, 'MONTHLY', false, { addWhenLinked: true }), /separate-card/);
  assert.deepEqual(additions, [account.userId]);
  assert.deepEqual(operations, ['customer/get', 'subscription/get']);
  assert.equal(account.cardLast4, '9876');
  await assert.rejects(billing.removeBillingCard(account.id), /todavía no confirma/);
  assert.equal(account.autoRenew, true);
  assert.equal(account.cardLast4, '9876');

  // Una tarjeta que el proveedor no habilitó para cargos requiere completar el registro.
  Object.assign(account, { autoRenew: false, authorizedAt: null });
  mode = 'manual';
  assert.match(await billing.registerBillingCard(account.id, 60000, 'MONTHLY', true), /^https:\/\/sandbox.flow.cl\/register\?token=registration-test$/);
  assert.equal(account.autoRenew, false);
  Object.assign(account, { closedAt: paidUntil, flowSubscriptionId: null, providerReplacementPending: true });
  observesRemoval = true;
  await billing.removeBillingCard(account.id);
  assert.equal(account.cardLast4, null);
  assert.equal(account.authorizedAt, null);
  assert.equal(account.registerToken, null);
  assert.equal(account.paidUntil, paidUntil);
});

test('additional cards are confirmed and removed for their own Flow customer and local owner', async () => {
  let method = null;
  let remoteCard = null;
  let confirmedCustomer = 'a-different-flow-customer';
  const find = (where) => method && Object.entries(where).every(([key, condition]) =>
    condition && typeof condition === 'object' && 'not' in condition ? method[key] !== condition.not : method[key] === condition)
    ? { ...method } : null;
  const db = { billingPaymentMethod: {
    findFirst: async ({ where }) => find(where),
    findUniqueOrThrow: async ({ where }) => find(where),
    create: async ({ data }) => {
      method = { ...data, cardLast4: null, registerToken: null, flowCustomerId: null };
      return { ...method };
    },
    update: async ({ data }) => Object.assign(method, data),
    delete: async () => { method = null; },
  } };
  db.$transaction = async (callback) => callback(db);
  const cards = await loadModule('../src/lib/billing-payment-methods.ts', {
    'node:crypto': { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
    '@/lib/prisma': { prisma: db },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', getFlowConfiguration: () => ({
      environment: 'sandbox', publicUrl: 'https://theia.example.test',
    }), findFlowItem: async () => null, flowRequest: async (endpoint, args) => {
      if (endpoint === 'customer/create') {
        assert.equal(args.externalId, method.id);
        return { customerId: 'secondary-flow-customer', externalId: args.externalId };
      }
      if (endpoint === 'customer/register') {
        assert.equal(args.customerId, 'secondary-flow-customer');
        assert.equal(args.url_return, 'https://theia.example.test/api/payments/flow/' + method.id + '/card');
        return { url: 'https://sandbox.flow.cl/register', token: 'additional-token' };
      }
      if (endpoint === 'customer/getRegisterStatus') {
        assert.equal(args.token, 'additional-token');
        return { status: 1, customerId: confirmedCustomer };
      }
      assert.equal(args.customerId, 'secondary-flow-customer');
      if (endpoint === 'customer/unRegister') { remoteCard = null; return; }
      assert.equal(endpoint, 'customer/get');
      return { customerId: args.customerId, externalId: method.id, last4CardDigits: remoteCard,
        creditCardType: 'Mastercard', pay_mode: remoteCard ? 'auto' : 'manual' };
    } },
  });
  assert.match(await cards.beginAdditionalCardRegistration({ id: 'owner', name: 'Atleta', email: 'athlete@example.test' }), /token=additional-token/);
  assert.ok(cards.isAdditionalCardId(method.id));
  assert.equal(await cards.confirmAdditionalCard(method.id, 'unrelated-token'), false);
  assert.equal(await cards.recoverAdditionalCard('other-owner'), false);
  assert.equal(await cards.recoverAdditionalCard('owner'), false);
  confirmedCustomer = 'secondary-flow-customer';
  remoteCard = '1234';
  assert.equal(await cards.recoverAdditionalCard('owner'), true);
  assert.equal(method.cardLast4, '1234');
  assert.equal(method.cardBrand, 'Mastercard');
  assert.equal(method.registerToken, null);
  await assert.rejects(cards.removeAdditionalCard(method.id, 'other-owner'), /No encontramos/);
  await cards.removeAdditionalCard(method.id, 'owner');
  assert.equal(method, null);
  assert.equal(remoteCard, null);
});

test('Flow callbacks bound form bodies even without Content-Length', async () => {
  const request = new Request('https://example.test', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'token=' + 'x'.repeat(2048),
  });
  await assert.rejects(readUrlEncodedBodyWithLimit(request, 2048), RequestBodyTooLargeError);
});

test('billing actions authorize and select only the signed-in account before contacting Flow', async () => {
  const calls = [];
  const mock = {
    'next/cache': { revalidatePath: () => {} },
    'next/navigation': { redirect: (url) => { throw new Error(url); } },
    '@/lib/authz': { requireActiveUser: async () => { calls.push('auth'); return { id: 'owner' }; } },
    '@/lib/billing-format': { billingToday },
    '@/lib/prisma': { prisma: { billingSubscription: { findFirst: async (query) => { calls.push(query.where); return null; } } } },
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox' },
    '@/lib/billing': { refreshSubscription: async () => calls.push('flow') },
  };
  const actions = await loadModule('../src/app/perfil/mensualidades/actions.ts', mock);
  const form = new FormData();
  form.set('subscriptionId', 'someone-elses-contract');
  await assert.rejects(actions.refreshMySubscription(form), /error=/);
  assert.equal(calls[0], 'auth');
  assert.equal(calls[1].userId, 'owner');
  assert.equal(calls[1].environment, 'sandbox');
  assert.equal(calls.includes('flow'), false);
});

test('an active user cannot start a duplicate subscription from the catalogue', async () => {
  const actions = await loadModule('../src/app/perfil/mensualidades/actions.ts', {
    'next/cache': { revalidatePath: () => {} },
    'next/navigation': { redirect: (url) => { throw new Error(decodeURIComponent(url)); } },
    '@/lib/authz': { requireActiveUser: async () => ({ id: 'owner' }) },
    '@/lib/billing-format': { billingToday: () => '2026-12-04' },
    '@/lib/prisma': { prisma: { billingSubscription: { findFirst: async () => ({ id: 'active', planId: 'current-plan',
      billingCycle: 'MONTHLY', paidUntil: new Date('2026-12-31') }) }, billingCheckout: { findFirst: async ({ where }) => {
      assert.equal(where.userId, 'owner');
      assert.equal(where.subscriptionId, 'active');
      assert.equal(where.status, 'PAID');
      return { id: 'already-paid' };
    } } } },
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox' },
    '@/lib/billing': {},
    '@/lib/billing-checkout': { beginBillingCheckout: async () => assert.fail('Provider must not receive a duplicate request'),
      checkoutResultPath: (id) => '/perfil/mensualidades/resultado/' + id },
  });
  await assert.rejects(actions.startMySubscription(new FormData()), /Ya tienes una suscripción activa/);
  const retry = new FormData();
  retry.set('planId', 'current-plan');
  retry.set('billingCycle', 'MONTHLY');
  await assert.rejects(actions.startMySubscription(retry), /resultado\/already-paid$/);
});

test('the catalogue sends the selected plan to the monthly preview and confirmation requires consent', async () => {
  const operations = [];
  const actions = await loadModule('../src/app/perfil/mensualidades/actions.ts', {
    'next/cache': { revalidatePath: () => {} },
    'next/navigation': { redirect: (url) => { throw new Error(decodeURIComponent(url)); } },
    '@/lib/authz': { requireActiveUser: async () => ({ id: 'owner' }) },
    '@/lib/billing-format': billingFormat,
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox' },
    '@/lib/prisma': { prisma: {
      billingSubscription: { findFirst: async ({ where }) => {
        assert.equal(where.userId, 'owner');
        assert.equal(where.environment, 'sandbox');
        return { id: 'owned' };
      } },
      plan: { findFirst: async ({ where }) => {
        assert.equal(where.OR[0].slug, 'catalogue-slug');
        return { id: 'updated-plan' };
      } },
    } },
    '@/lib/billing': {
      preparePlanChange: async (...args) => { operations.push(['preview', ...args]); },
      confirmPlanChange: async (...args) => { operations.push(['confirm', ...args]); },
    },
  });
  const form = new FormData();
  form.set('subscriptionId', 'owned');
  form.set('planId', 'catalogue-slug');
  form.set('billingCycle', 'ANNUAL');
  form.set('amount', '480000');

  await assert.rejects(actions.previewMyPlanChange(form), /^Error: \/perfil\/mensualidades\?notice=Revisa el cambio/);
  await assert.rejects(actions.confirmMyPlanChange(form), /Acepta los términos/);
  assert.deepEqual(operations, [['preview', 'owned', 'updated-plan', 480000, 'ANNUAL']]);
  form.set('terms', 'on');
  await assert.rejects(actions.confirmMyPlanChange(form), /Cambio de plan solicitado/);
  assert.deepEqual(operations.at(-1), ['confirm', 'owned']);
});

test('manual checkout returns paid invoices to history and opens Flow only for pending manual payments', async () => {
  const checkoutUrl = 'https://sandbox.flow.cl/app/web/pay.php?token=fixture';
  let invoice = { subscriptionId: 'owned-contract', status: 'PAID', checkoutUrl, subscription: { userId: 'owner', autoRenew: false } };
  let refreshed = 0;
  const handler = await loadModule('../src/app/perfil/mensualidades/pagar/[id]/route.ts', {
    'next/server': { NextResponse },
    '@/auth': {},
    '@/lib/authz': { requireActiveUser: async () => ({ id: 'owner' }) },
    '@/lib/billing-payment-link': billingPaymentLink,
    '@/lib/billing': { refreshSubscription: async (id) => {
      assert.equal(id, 'owned-contract');
      refreshed++;
      invoice = { ...invoice, checkoutUrl };
    } },
    '@/lib/prisma': { prisma: { billingInvoice: { findFirst: async ({ where }) => {
      assert.equal(where.environment, 'sandbox');
      return invoice;
    } } } },
    '@/lib/flow': { getFlowEnvironment: () => 'sandbox', safeFlowCheckout: (url) => url },
  }, { process: { env: { NODE_ENV: 'development' } } });
  const request = new Request('http://localhost:3000/perfil/mensualidades/pagar/invoice');
  const context = { params: Promise.resolve({ id: 'invoice' }) };
  const location = (response) => new URL(response.headers.get('location'), request.url);
  const paid = await handler.GET(request, context);
  assert.equal(paid.status, 303);
  assert.equal(location(paid).pathname, '/perfil/mensualidades');
  assert.equal(location(paid).hash, '#historial');
  invoice = { ...invoice, status: 'PENDING', subscription: { userId: 'owner', autoRenew: true } };
  const automatic = await handler.GET(request, context);
  assert.equal(automatic.status, 303);
  assert.match(location(automatic).searchParams.get('error'), /cobro automático/);
  invoice = { ...invoice, subscription: { userId: 'owner', autoRenew: false } };
  const manual = await handler.GET(request, context);
  assert.equal(manual.status, 303);
  assert.equal(manual.headers.get('location'), checkoutUrl);
  assert.equal(manual.cookies.has('theia-billing-checkout'), false);
  assert.equal(paid.cookies.has('theia-billing-checkout'), false);
  assert.equal(refreshed, 0);
  invoice = { ...invoice, checkoutUrl: null };
  const recovered = await handler.GET(request, context);
  assert.equal(recovered.headers.get('location'), checkoutUrl);
  assert.equal(refreshed, 1);
});

test('a new subscription requires billing details and terms before the isolated checkout', async () => {
  let profile;
  let fail = false;
  const actions = await loadModule('../src/app/perfil/mensualidades/actions.ts', {
    'next/cache': { revalidatePath: () => {} },
    'next/navigation': { redirect: (url) => { throw new Error(url); } },
    '@/lib/authz': { requireActiveUser: async () => ({ id: 'athlete', email: 'account@example.test' }) },
    '@/lib/billing-format': billingFormat,
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox' },
    '@/lib/prisma': { prisma: { billingSubscription: { findFirst: async () => null }, billingProfile: {
      upsert: async ({ update }) => { profile = { ...update }; },
    } } },
    '@/lib/billing': {},
    '@/lib/billing-checkout': { beginBillingCheckout: async (user, planId, amount, cycle) => {
      assert.equal(user.id, 'athlete');
      assert.equal(user.email, 'account@example.test');
      assert.equal(planId, 'plan');
      assert.equal(amount, 480000);
      assert.equal(cycle, 'ANNUAL');
      if (fail) throw new flow.FlowApiError(503);
      return 'https://sandbox.flow.cl/checkout';
    } },
  });
  const form = new FormData();
  form.set('planId', 'plan');
  form.set('amount', '480000');
  form.set('billingCycle', 'ANNUAL');
  await assert.rejects(actions.startMySubscription(form), /cycle=ANNUAL&error=/);
  form.set('terms', 'on');
  await assert.rejects(actions.startMySubscription(form), /Completa%20todos%20los%20datos/);
  for (const [key, value] of Object.entries({ billingName: ' Titular ', billingAddress: ' Calle 100 ', billingCity: 'Providencia',
    billingCountry: 'Chil', billingRegion: 'Valparaíso', billingEmail: 'forged@example.test' })) form.set(key, value);
  await assert.rejects(actions.startMySubscription(form), /Selecciona%20un%20pa%C3%ADs/);
  form.set('billingCountry', 'CL');
  await assert.rejects(actions.startMySubscription(form), /Selecciona%20una%20comuna/);
  assert.equal(profile, undefined);
  form.set('billingRegion', 'Metropolitana de Santiago');
  await assert.rejects(actions.startMySubscription(form), /https:\/\/sandbox.flow.cl\/checkout$/);
  assert.deepEqual(profile, { name: 'Titular', address: 'Calle 100', city: 'Providencia', region: 'Metropolitana de Santiago', country: 'Chile' });
  fail = true;
  await assert.rejects(actions.startMySubscription(form), /plan=plan&cycle=ANNUAL&payment=failed$/);
});

test('the billing dialog saves incomplete existing profiles and validates selected Chilean communes', async () => {
  const updates = [];
  const { updateMonthlyBillingDetails } = await loadModule('../src/app/perfil/mensualidades/actions.ts', {
    'next/cache': { revalidatePath() {} }, 'next/navigation': {},
    '@/lib/authz': { requireActiveUser: async () => ({ id: 'owner' }) },
    '@/lib/billing-format': billingFormat, '@/lib/billing': {}, '@/lib/flow': flow,
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
    '@/lib/prisma': { prisma: { billingProfile: { upsert: async (input) => updates.push(input) } } },
  });
  const form = new FormData();
  form.set('billingName', 'Atleta');
  form.set('billingCountry', 'CL');
  assert.equal((await updateMonthlyBillingDetails(null, form)).ok, true);
  assert.equal(updates[0].where.userId, 'owner');
  assert.equal(updates[0].update.country, 'Chile');
  form.set('billingRegion', 'Metropolitana de Santiago');
  form.set('billingCity', 'Valparaíso');
  assert.equal((await updateMonthlyBillingDetails(null, form)).ok, false);
  form.set('billingCity', 'Providencia');
  assert.equal((await updateMonthlyBillingDetails(null, form)).ok, true);
  assert.equal(updates.length, 2);
  assert.equal(updates[1].update.city, 'Providencia');
});

test('billing locations recognize the provider names and all Chilean communes', () => {
  assert.equal(billingAddress.billingCountries.length, 249);
  assert.deepEqual(Array.from(billingAddress.searchBillingCountries('arg'), ({ code }) => code), ['DZ', 'AR']);
  assert.deepEqual(Array.from(billingAddress.searchBillingCountries('mexico'), ({ name }) => name), ['México']);
  assert.equal(billingAddress.searchBillingCountries('ninguno').length, 0);
  assert.equal(billingAddress.billingRegions.length, 16);
  assert.equal(billingAddress.billingRegions.flatMap(({ communes }) => communes).length, 346);
  assert.deepEqual({ ...billingAddress.chileBillingLocation('Región Metropolitana de Santiago', 'Comuna de Ñuñoa') },
    { region: 'Metropolitana de Santiago', city: 'Ñuñoa' });
  assert.deepEqual({ ...billingAddress.chileBillingLocation('Valparaíso', 'Ñuñoa') }, { region: 'Valparaíso', city: '' });
});

test('the server rechecks a catalogue price before creating a subscription', async () => {
  let writes = 0;
  const modules = {
    'node:crypto': { createHash: () => {}, randomUUID: () => 'lock' },
    '@/lib/prisma': { prisma: {
      plan: { findFirst: async () => ({ id: 'plan', price: 50000, currency: 'CLP', isActive: true }) },
      billingSubscription: { create: async () => { writes++; } },
    } },
    '@/lib/flow': { ...flow, getFlowConfiguration: () => ({}), getFlowEnvironment: () => 'sandbox' },
    '@/lib/billing-validation': validation,
    '@/lib/billing-format': billingFormat,
    '@/lib/email-verification': {},
  };
  const billing = await loadModule('../src/lib/billing.ts', modules);
  await assert.rejects(billing.readPurchasablePlan('plan', 40000), /precio.*cambió/);
  assert.equal(writes, 0);
});

test('the annual price and Flow interval come from the catalogue and the selected cycle', async () => {
  let state;
  const createdPlans = [];
  const db = {
    plan: { findFirst: async () => ({ id: 'plan', name: 'TRI BASE', currency: 'CLP', price: 50000, annualPrice: 545000 }) },
    billingSubscription: {
      findFirst: async () => null,
      create: async ({ data }) => state = { ...data, id: 'local-sub', user: { email: 'athlete@example.com' } },
      updateMany: async () => ({ count: 1 }),
      findUniqueOrThrow: async () => ({ ...state }),
      update: async ({ data }) => Object.assign(state, data),
    },
    billingInvoice: { findMany: async () => [] },
  };
  db.$transaction = async (callback) => callback(db);
  let annualEnabled = false;
  const billing = await loadModule('../src/lib/billing.ts', {
    'node:crypto': { createHash, randomUUID: () => 'lease' },
    '@/lib/prisma': { prisma: db },
    '@/lib/billing-format': billingFormat, '@/lib/billing-validation': validation, '@/lib/email-verification': {},
    '@/lib/flow': { ...flow, getFlowConfiguration: () => ({ publicUrl: 'https://theia.example' }),
      getFlowEnvironment: () => 'sandbox', catalogueAnnualPrice: (plan) => annualEnabled ? plan.annualPrice : null, findFlowItem: async () => null,
      flowRequest: async (endpoint, parameters) => {
        if (endpoint === 'customer/create') return { customerId: 'customer', externalId: state.id };
        if (endpoint === 'plans/create') { createdPlans.push(parameters); return parameters; }
        if (endpoint === 'customer/get') return { customerId: state.flowCustomerId };
        if (endpoint === 'subscription/create' || endpoint === 'subscription/get') return {
          subscriptionId: 'flow-sub', planId: state.flowPlanId, customerId: state.flowCustomerId, status: 1, invoices: [],
        };
        assert.fail(endpoint);
      },
    },
  });
  await assert.rejects(billing.readPurchasablePlan('plan', 545000, 'ANNUAL'), /precio.*cambió/);
  annualEnabled = true;
  await assert.rejects(billing.readPurchasablePlan('plan', 600000, 'ANNUAL'), /precio.*cambió/);
  assert.equal(createdPlans.length, 0);
  const annual = await billing.readPurchasablePlan('plan', 545000, 'ANNUAL');
  state = { id: 'local-sub', environment: 'sandbox', userId: 'owner', planId: annual.id, planName: annual.name,
    billingCycle: annual.cycle, amount: annual.amount, user: { email: 'athlete@example.com' } };
  await billing.refreshSubscription(state.id);
  assert.equal(state.billingCycle, 'ANNUAL');
  assert.equal(state.amount, 545000);
  assert.equal(createdPlans[0].interval, 4);
  assert.equal(createdPlans[0].interval_count, 1);
  assert.equal(createdPlans[0].amount, 545000);
  state = { ...state, billingCycle: 'MONTHLY', amount: 50000, flowSubscriptionId: null, flowPlanId: null };
  await billing.refreshSubscription(state.id);
  assert.equal(createdPlans[1].interval, 3);
  assert.equal(createdPlans[1].amount, 50000);
  assert.notEqual(createdPlans[1].planId, createdPlans[0].planId);
});

async function checkoutScenario({ rejectCreation = false, callbackUnavailable = false, previous = null } = {}) {
  const rows = new Map();
  const provider = new Map();
  const contracts = previous ? [previous] : [];
  const events = [];
  const receiptDeliveries = [];
  let queue = Promise.resolve();
  let reservations = 0;
  const previousInvoice = { ...baseInvoice, id: 123, subscriptionId: previous?.flowSubscriptionId, customerId: previous?.flowCustomerId,
    status: 0, period_start: '2026-12-07', period_end: '2027-01-06', due_date: '2026-12-07', payment: null };
  const localPreviousInvoice = { status: 'PENDING', checkoutUrl: 'https://sandbox.flow.cl/pay' };
  let previousStatus = 1;
  const replacementCalls = [];
  const db = {
    $queryRaw: async () => [],
    billingCheckout: {
      findUniqueOrThrow: async ({ where }) => ({ ...rows.get(where.id) }),
      findFirst: async ({ where }) => [...rows.values()].find((row) =>
        Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
      create: async ({ data }) => {
        const row = { ...data, id: 'checkoutorder' + ++reservations, status: 'OPEN', flowOrder: null };
        rows.set(row.id, row);
        return { ...row };
      },
      update: async ({ where, data }) => Object.assign(rows.get(where.id), data),
      updateMany: async ({ where, data }) => {
        const row = rows.get(where.id);
        if (row.status !== where.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    billingSubscription: {
      findFirst: async () => contracts.find((contract) => !contract.closedAt) ?? null,
      findUniqueOrThrow: async ({ where }) => contracts.find(({ id }) => id === where.id),
      update: async ({ where, data }) => Object.assign(contracts.find(({ id }) => id === where.id), data),
      create: async ({ data }) => { const contract = { id: 'new-contract', ...data }; contracts.push(contract); return contract; },
    },
    billingInvoice: { findFirst: async () => null, findMany: async () => [],
      updateMany: async ({ data }) => Object.assign(localPreviousInvoice, data) },
    billingEvent: { create: async ({ data }) => events.push(data) },
  };
  db.$transaction = async (callback) => {
    const next = queue.then(() => callback(db));
    queue = next.catch(() => {});
    return next;
  };
  const checkout = await loadModule('../src/lib/billing-checkout.ts', {
    '@/lib/prisma': { prisma: db },
    '@/lib/billing': { cancelSubscription: async () => assert.fail('There is no legacy draft'),
      readPurchasablePlan: async (id, amount) => ({ id, amount, name: id }), sendPendingReceipts: async (id) => receiptDeliveries.push(id) },
    '@/lib/billing-format': billingFormat,
    '@/lib/billing-validation': validation,
    '@/lib/flow': { ...flow, getFlowConfiguration: () => ({ environment: 'sandbox', publicUrl: 'https://theia.test' }),
      getFlowEnvironment: () => 'sandbox', safeFlowCheckout: (url) => url,
      assertFlowCallbacksReachable: async () => {
        if (callbackUnavailable) throw new flow.FlowCallbackUnavailableError();
      },
      flowRequest: async (endpoint, args) => {
        if (endpoint === 'subscription/get') return { subscriptionId: previous.flowSubscriptionId, customerId: previous.flowCustomerId,
          planId: previous.flowPlanId, status: previousStatus, invoices: [previousInvoice] };
        if (endpoint === 'customer/get') return { customerId: previous.flowCustomerId, pay_mode: 'manual' };
        if (endpoint === 'invoice/get') return previousInvoice;
        if (endpoint === 'invoice/cancel') {
          replacementCalls.push(endpoint);
          previousInvoice.status = 2;
          return previousInvoice;
        }
        if (endpoint === 'subscription/cancel') {
          replacementCalls.push(endpoint);
          previousStatus = 4;
          return { subscriptionId: previous.flowSubscriptionId, customerId: previous.flowCustomerId, status: 4 };
        }
        if (endpoint === 'payment/create') {
          assert.match(args.urlReturn, new RegExp(args.commerceOrder + '/return$'));
          assert.match(args.urlConfirmation, new RegExp(args.commerceOrder + '/confirm$'));
          assert.ok(args.timeout > 0);
          if (rejectCreation) throw new flow.FlowApiError(400, 1620);
          const flowOrder = provider.size + 10;
          provider.set(args.commerceOrder, { ...args, flowOrder, status: 1 });
          return { flowOrder, url: 'https://sandbox.flow.cl/pay', token: 'token-test-' + flowOrder };
        }
        assert.equal(endpoint, 'payment/getStatusByCommerceId');
        if (!provider.has(args.commerceId)) throw new flow.FlowApiError(400, 1700);
        return { ...provider.get(args.commerceId) };
      },
    },
  });
  function pay(id, amount) {
    Object.assign(provider.get(id), { status: 2, amount, paymentData: { currency: 'CLP', amount, date: '2026-12-07 12:00:00' } });
  }
  return { ...checkout, begin: (plan, amount = 40000) => checkout.beginBillingCheckout({ id: 'owner', email: 'owner@example.test' }, plan, amount, 'MONTHLY'),
    rows, provider, contracts, events, receiptDeliveries, pay, previousInvoice, localPreviousInvoice, replacementCalls };
}

function expiredContract() {
  return { id: 'old-contract', userId: 'owner', environment: 'sandbox', planId: 'old-plan', billingCycle: 'MONTHLY', startedOn: null,
    paidUntil: new Date('2026-12-06'), closedAt: null, flowSubscriptionId: 'sus-old', flowPlanId: 'flow-old', flowCustomerId: 'cus-old' };
}

test('changing an overdue plan retires the previous renewal only after Flow confirms the new payment', async () => {
  const previous = expiredContract();
  const scenario = await checkoutScenario({ previous });
  await scenario.begin('new-plan');
  const id = 'checkoutorder1';
  assert.equal(scenario.rows.get(id).replacesSubscriptionId, previous.id);
  assert.equal(previous.closedAt, null);
  assert.deepEqual(scenario.replacementCalls, []);
  scenario.pay(id, 40000);
  const [callback, returning] = await Promise.all([scenario.verifyCheckoutWithFlow(id), scenario.verifyCheckoutWithFlow(id)]);
  assert.equal(callback.status, 'PAID');
  assert.equal(returning.subscriptionId, callback.subscriptionId);
  assert.deepEqual(scenario.replacementCalls, ['invoice/cancel', 'subscription/cancel']);
  assert.ok(previous.closedAt instanceof Date);
  assert.equal(scenario.contracts.length, 2);
  assert.equal(scenario.contracts[1].planId, 'new-plan');
  assert.equal(scenario.localPreviousInvoice.status, 'CANCELED');
});

test('a payment in progress on the old plan prevents a second charge or sends a confirmed replacement to review', async () => {
  const scenario = await checkoutScenario({ previous: expiredContract() });
  scenario.previousInvoice.payment = { pending_info: { media: 'Multicaja' } };
  await assert.rejects(scenario.begin('new-plan'), /cobro anterior pendiente/);
  assert.equal(scenario.provider.size, 0);
  scenario.previousInvoice.payment = null;
  await scenario.begin('new-plan');
  scenario.previousInvoice.payment = { pending_info: { media: 'Multicaja' } };
  scenario.pay('checkoutorder1', 40000);
  assert.equal((await scenario.verifyCheckoutWithFlow('checkoutorder1')).status, 'REVIEW');
  assert.equal(scenario.contracts[0].closedAt, null);
  assert.deepEqual(scenario.replacementCalls, []);
});

test('an unavailable payment return blocks new orders without reserving a checkout', async () => {
  const scenario = await checkoutScenario({ callbackUnavailable: true });
  await assert.rejects(scenario.begin('primero'), flow.FlowCallbackUnavailableError);
  assert.equal(scenario.rows.size, 0);
  assert.equal(scenario.provider.size, 0);
});

test('checkout readiness requires both public paths to answer the THEIA probe', async () => {
  const requests = [];
  let ignoreMarker = false;
  const probed = await loadModule('../src/lib/flow.ts', { 'node:crypto': { createHmac } }, {
    AbortSignal, Response,
    fetch: async (url, options) => {
      requests.push({ path: new URL(url).pathname, options });
      return ignoreMarker && url.endsWith('/return') ? new Response(null, { status: 204 }) : flow.flowCallbackProbe();
    },
  });
  await probed.assertFlowCallbacksReachable('https://theia.test', 'checkout');
  assert.deepEqual(requests.map(({ path }) => path), [
    '/api/payments/flow/checkout/flowcallbackprobe/confirm',
    '/api/payments/flow/checkout/flowcallbackprobe/return',
  ]);
  assert.ok(requests.every(({ options }) => options.method === 'HEAD' && options.redirect === 'error'));
  ignoreMarker = true;
  await assert.rejects(probed.assertFlowCallbacksReachable('https://theia.test', 'checkout'), { message: /retorno seguro/ });
});

test('a provider rejection before creating an order releases the checkout reservation', async () => {
  const scenario = await checkoutScenario({ rejectCreation: true });
  assert.match(await scenario.begin('primero'), /resultado\/checkoutorder1$/);
  assert.equal(scenario.rows.get('checkoutorder1').status, 'REJECTED');
  assert.match(await scenario.begin('otro'), /resultado\/checkoutorder2$/);
  assert.equal(scenario.contracts.length, 0);
});

test('abandoning a checkout does not create debt and switching rechecks the earlier Flow order', async () => {
  const scenario = await checkoutScenario();
  assert.match(await scenario.begin('primero'), /sandbox\.flow\.cl/);
  assert.equal(scenario.contracts.length, 0);
  assert.match(await scenario.begin('otro'), /resultado\/checkoutorder1$/);
  assert.equal(scenario.provider.size, 1);
  scenario.provider.get('checkoutorder1').status = 4;
  assert.match(await scenario.begin('otro'), /sandbox\.flow\.cl/);
  assert.equal(scenario.provider.size, 2);
  assert.equal(scenario.contracts.length, 0);
  scenario.pay('checkoutorder1', 40000);
  assert.equal((await scenario.verifyCheckoutWithFlow('checkoutorder1')).status, 'REVIEW');
  assert.equal(scenario.rows.get('checkoutorder1').receivedAmount, 40000);
  assert.equal(scenario.contracts.length, 0);
  assert.equal(scenario.receiptDeliveries.length, 0);
});

test('retrying while the previous payment is confirmed opens that receipt instead of reporting a failure', async () => {
  const scenario = await checkoutScenario();
  await scenario.begin('plan');
  scenario.pay('checkoutorder1', 40000);
  assert.match(await scenario.begin('plan'), /resultado\/checkoutorder1$/);
  assert.match(await scenario.begin('plan'), /resultado\/checkoutorder1$/);
  assert.equal(scenario.provider.size, 1);
  assert.equal(scenario.contracts.length, 1);
  assert.equal(scenario.rows.get('checkoutorder1').status, 'PAID');
  assert.deepEqual(scenario.receiptDeliveries, ['new-contract']);
});

test('callback and return racing confirm a single contract and a single paid invoice', async () => {
  const scenario = await checkoutScenario();
  await Promise.all([scenario.begin('anual'), scenario.begin('anual')]);
  assert.equal(scenario.provider.size, 1);
  scenario.pay('checkoutorder1', 40000);
  const statuses = await Promise.all([scenario.verifyCheckoutWithFlow('checkoutorder1'), scenario.verifyCheckoutWithFlow('checkoutorder1')]);
  assert.equal(statuses.every((result) => result.status === 'PAID'), true);
  assert.equal(scenario.contracts.length, 1);
  assert.equal(scenario.contracts[0].invoices.create.status, 'PAID');
  assert.equal(scenario.events.length, 1);
  const contract = scenario.contracts[0];
  assert.equal(contract.providerStartDate.toISOString().slice(0, 10), '2027-01-07');
  const coverage = { ...contract, closedAt: null, cancelAtPeriodEnd: false };
  assert.equal(subscriptionLabel(coverage, new Date('2026-12-07T15:00:00Z')), 'Activa');
  assert.equal(subscriptionLabel(coverage, new Date('2027-01-07T03:00:00Z')), 'Pendiente de renovación');
});

test('a provider-approved amount that differs from the agreed amount remains available for review', async () => {
  const scenario = await checkoutScenario();
  await scenario.begin('plan');
  scenario.pay('checkoutorder1', 39000);
  const result = await scenario.verifyCheckoutWithFlow('checkoutorder1');
  assert.equal(result.status, 'REVIEW');
  assert.equal(result.receivedAmount, 39000);
  assert.equal(scenario.contracts.length, 0);
  assert.equal(scenario.checkoutServicePeriod('2028-02-29', 'ANNUAL').next.toISOString().slice(0, 10), '2029-02-28');
  assert.equal(scenario.checkoutServicePeriod('2026-01-31', 'MONTHLY').next.toISOString().slice(0, 10), '2026-02-28');
});

test('trusted checkout return and provider callback verify the same order independently of the browser session', async () => {
  const checked = [];
  const callbacks = await loadModule('../src/lib/billing-checkout-callback.ts', {
    'next/server': { NextResponse }, '@/lib/http-body': httpBody,
    '@/lib/email-verification': { getTrustedAppOrigin: () => 'https://theia.test' },
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
    '@/lib/billing-checkout': {
      checkoutResultPath: (id) => '/perfil/mensualidades/resultado/' + id,
      verifyCheckoutWithFlow: async (id, token) => { checked.push([id, token]); return { id, status: 'OPEN' }; },
    },
  });
  const id = 'checkoutfixture1234';
  const request = (body) => new Request('https://sandbox-callback.test/api/route', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  const confirmation = await callbacks.handleCheckoutNotification(request('token=flow-token-fixture'), id, false);
  const returned = await callbacks.handleCheckoutNotification(request('token=flow-token-fixture'), id, true);
  const unverified = await callbacks.handleCheckoutNotification(request('token=duplicate&token=duplicate'), id, true);
  assert.equal(confirmation.status, 200);
  assert.equal(returned.status, 303);
  assert.equal(returned.headers.get('location'), `https://theia.test/perfil/mensualidades/resultado/${id}`);
  assert.equal(unverified.status, 303);
  assert.deepEqual(checked, [[id, 'flow-token-fixture'], [id, 'flow-token-fixture']]);
});

test('a canceled local draft cannot recreate a subscription when its state is refreshed', async () => {
  let providerCalls = 0;
  const modules = {
    'node:crypto': { randomUUID: () => 'lease', createHash: () => {} },
    '@/lib/prisma': { prisma: {
      billingSubscription: { updateMany: async () => ({ count: 1 }),
        findUniqueOrThrow: async () => ({ id: 'draft', closedAt: new Date(), flowSubscriptionId: null, user: {} }) },
      billingInvoice: { findMany: async () => [] },
    } },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', flowRequest: async () => { providerCalls++; } },
    '@/lib/billing-validation': validation, '@/lib/billing-format': {}, '@/lib/email-verification': {},
  };
  const billing = await loadModule('../src/lib/billing.ts', modules);
  await billing.refreshSubscription('draft');
  assert.equal(providerCalls, 0);
});

test('Flow invoice details supply the checkout link and confirm payment when the subscription only lists summaries', async () => {
  const checkoutUrl = 'https://sandbox.flow.cl/app/web/pay.php?token=fixture';
  const account = { ...subscription, id: 'owned', environment: 'sandbox', flowPlanId: 'plan', paidUntil: null, planName: 'Plan mensual', user: {} };
  let local;
  let paid = false;
  let detailQueries = 0;
  const database = {
    billingSubscription: {
      updateMany: async () => ({ count: 1 }), findUniqueOrThrow: async () => ({ ...account }),
      update: async ({ data }) => Object.assign(account, data),
    },
    billingInvoice: {
      findMany: async ({ where }) => where.status?.in && local?.status === 'PAID' ? [local] : [],
      findUnique: async () => local ?? null,
      upsert: async ({ create, update }) => { local = local ? { ...local, ...update } : create; },
    },
  };
  database.$transaction = async (callback) => callback(database);
  const billing = await loadModule('../src/lib/billing.ts', {
    'node:crypto': { randomUUID: () => 'lock' }, '@/lib/prisma': { prisma: database },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', flowRequest: async (endpoint, params) => {
      const { payment, ...summary } = baseInvoice;
      if (endpoint === 'subscription/get') return {
        subscriptionId: account.flowSubscriptionId, customerId: account.flowCustomerId, planId: 'plan', status: 1,
        invoices: [{ ...summary, status: paid ? 1 : 0 }],
      };
      if (endpoint === 'customer/get') return { customerId: account.flowCustomerId };
      if (endpoint === 'payment/getStatus') return payment;
      assert.equal(endpoint, 'invoice/get');
      assert.equal(params.invoiceId, baseInvoice.id);
      detailQueries++;
      return paid ? baseInvoice : { ...summary, status: 0, paymentLink: checkoutUrl };
    } },
    '@/lib/billing-validation': validation, '@/lib/billing-format': {}, '@/lib/email-verification': {},
  });

  await billing.refreshSubscription(account.id);
  assert.equal(local.status, 'PENDING');
  assert.equal(local.checkoutUrl, checkoutUrl);
  assert.equal(account.paidUntil, null);

  paid = true;
  await billing.confirmFlowPayment(account.id, 'confirmed-token');
  assert.equal(local.status, 'PAID');
  assert.equal(local.checkoutUrl, null);
  assert.equal(account.paidUntil.toISOString().slice(0, 10), '2026-12-08');

  await billing.confirmFlowPayment(account.id, 'confirmed-token');
  assert.equal(detailQueries, 2);
});

test('Flow callbacks reject repeated token parameters and return a retry response until confirmation succeeds', async () => {
  let confirmed = 0;
  let failing = false;
  const callbacks = await loadModule('../src/lib/billing-callback.ts', {
    'next/server': { NextResponse },
    '@/lib/http-body': httpBody,
    '@/lib/billing-format': billingFormat,
    '@/lib/billing': { confirmFlowPayment: async () => { if (failing) throw new Error(); confirmed++; } },
    '@/lib/email-verification': { getTrustedAppOrigin: () => 'http://localhost:3000' },
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
  });
  function request(body) {
    return new Request('https://theia.example/confirm', {
      method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  }
  const id = 'local-owned-contract';
  assert.equal((await callbacks.handleFlowCallback(request('token=fake-token-one&token=fake-token-two'), id)).status, 400);
  assert.equal(confirmed, 0);
  failing = true;
  assert.equal((await callbacks.handleFlowCallback(request('token=fake-valid-token'), id)).status, 503);
  assert.equal(confirmed, 0);
  failing = false;
  assert.equal((await callbacks.handleFlowCallback(request('token=fake-valid-token'), id)).status, 200);
  assert.equal(confirmed, 1);
});

test('canceling a plan change recovers when Flow canceled it but the response was lost', async () => {
  const state = {
    id: 'owned', environment: 'sandbox', flowSubscriptionId: 'sus_owned', flowCustomerId: 'cus_owned',
    flowPlanId: 'old-plan', nextFlowPlanId: 'new-plan', nextConfirmedAt: new Date(),
    nextPlanId: 'catalog-next', nextPlanName: 'Nuevo', nextAmount: 50000,
    nextChangeDate: new Date('2026-12-08T00:00:00Z'), nextBalance: 0,
    paidUntil: null, closedAt: null, authorizedAt: null, user: {},
  };
  let cancelCalls = 0;
  const database = {
    billingSubscription: {
      updateMany: async () => ({ count: 1 }),
      findUniqueOrThrow: async () => ({ ...state }),
      update: async ({ data }) => Object.assign(state, data),
    },
    billingInvoice: { findMany: async () => [] },
  };
  database.$transaction = async (callback) => callback(database);
  const billing = await loadModule('../src/lib/billing.ts', {
    'node:crypto': { randomUUID: () => 'lease', createHash: () => {} },
    '@/lib/prisma': { prisma: database },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', flowRequest: async (endpoint) => {
      if (endpoint === 'subscription/get') return {
        subscriptionId: 'sus_owned', customerId: 'cus_owned', planId: 'old-plan', status: 1,
        cancel_at_period_end: 0, period_start: '2026-11-09', period_end: '2026-12-08',
        new_plan_scheduled_change_date: null, invoices: [],
      };
      if (endpoint === 'customer/get') return { customerId: 'cus_owned' };
      if (endpoint === 'subscription/changePlanCancel') { cancelCalls++; throw new Error('already canceled'); }
      throw new Error('Unexpected endpoint');
    } },
    '@/lib/billing-validation': validation, '@/lib/billing-format': {}, '@/lib/email-verification': {},
  });
  await billing.cancelPlanChange('owned');
  assert.equal(state.nextFlowPlanId, null);
  assert.equal(state.nextConfirmedAt, null);
  assert.equal(cancelCalls, 0);
});

test('payment requests require a linked plan for the signed-in account and billing environment', async () => {
  let linked = false;
  const saved = [];
  const actions = await loadModule('../src/app/perfil/solicitudes/actions.ts', {
    'next/cache': { revalidatePath: () => {} },
    'next/navigation': { redirect: (destination) => { throw new Error(destination); } },
    '@/lib/authz': { requireActiveUser: async () => ({ id: 'athlete' }) },
    '@/lib/billing-requests': billingRequests,
    '@/lib/flow': { getFlowEnvironment: () => 'sandbox' },
    '@/lib/prisma': { prisma: {
      billingSubscription: { findFirst: async ({ where }) => {
        assert.equal(where.userId, 'athlete');
        assert.equal(where.environment, 'sandbox');
        assert.equal(where.closedAt, null);
        assert.equal(where.OR[0].paidUntil.not, null);
        assert.equal(where.OR[1].startedOn.not, null);
        return linked ? { id: 'plan-contract' } : null;
      } },
      billingRequest: { create: async ({ data }) => saved.push(data) },
    } },
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
  });
  const form = new FormData();
  form.set('kind', 'BILLING');
  form.set('detail', 'Quisiera revisar el cobro del mes.');
  form.set('userId', 'someone-else');
  form.set('environment', 'production');

  await assert.rejects(actions.createBillingRequest(form), /error=sin-plan/);
  assert.equal(saved.length, 0);

  linked = true;
  await assert.rejects(actions.createBillingRequest(form), /sent=1/);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].userId, 'athlete');
  assert.equal(saved[0].environment, 'sandbox');
});

test('direct transfers recover after a lost Flow response without submitting another payment', async () => {
  const { billing, local, account, operations } = await manualPaymentScenario({ loseResponse: true });
  const input = { kind: 'TRANSFER', note: 'Transferencia confirmada', date: new Date('2026-11-09'), amount: 40000 };

  await assert.rejects(billing.settleAdminInvoice('invoice', 'coach', input), /response lost/);
  assert.equal(local.status, 'PENDING');
  assert.equal(local.adminAdjustmentKind, 'TRANSFER');
  assert.equal(await billing.settleAdminInvoice('invoice', 'another-coach', null), true);
  assert.equal(await billing.settleAdminInvoice('invoice', 'another-coach', input), true);
  assert.equal(await billing.settleAdminInvoice('invoice', 'another-coach', { ...input, note: 'Otra referencia' }), false);
  assert.deepEqual(operations, ['invoice/outsidePayment']);
  assert.equal(local.status, 'PAID');
  assert.equal(local.paymentMethod, 'MANUAL_TRANSFER');
  assert.equal(local.flowOrder, null);
  assert.equal(local.fee, 0);
  assert.equal(local.net, 40000);
  assert.equal(local.checkoutUrl, null);
  assert.equal(local.adminAdjustedById, 'coach');
  assert.equal(local.adminAdjustmentNote, 'Transferencia confirmada');
  assert.ok(local.adminAdjustedAt);
  assert.equal(account.paidUntil.toISOString().slice(0, 10), '2026-12-08');
});

test('waiving a fee closes the Flow charge while keeping the original amount out of income', async () => {
  const { billing, local, operations } = await manualPaymentScenario();
  const input = { kind: 'WAIVER', note: 'Beca de este mes', date: null, amount: 40000 };

  assert.equal(await billing.settleAdminInvoice('invoice', 'coach', { ...input, amount: 1 }), false);
  assert.deepEqual(operations, []);
  assert.equal(await billing.settleAdminInvoice('invoice', 'coach', input), true);
  assert.deepEqual(operations, ['invoice/cancel']);
  assert.equal(local.status, 'WAIVED');
  assert.equal(local.amount, 40000);
  assert.equal(local.paidAt, null);
  assert.equal(local.net, null);
  assert.equal(local.checkoutUrl, null);
  assert.equal(invoiceLabel(local.status, local.dueDate), 'Condonada');
});

test('a Flow payment that wins the race cannot be replaced by a manual adjustment', async () => {
  const { billing, local, operations } = await manualPaymentScenario({ alreadyPaid: true });
  const input = { kind: 'WAIVER', note: 'Beca de este mes', date: null, amount: 40000 };

  assert.equal(await billing.settleAdminInvoice('invoice', 'coach', input), false);
  assert.deepEqual(operations, []);
  assert.equal(local.status, 'PAID');
  assert.equal(local.flowOrder, '456');
  assert.equal(local.adminAdjustedAt, undefined);
});

test('Flow confirms the reserved administrative invoice once and a failed cancellation preserves the contract', async () => {
  const account = {
    ...subscription, id: 'assigned', userId: 'athlete', environment: 'sandbox', flowPlanId: 'plan', amount: 40000,
    startedOn: new Date('2026-11-09'), providerStartDate: new Date('2026-11-09'), closedAt: null, user: {},
  };
  const invoice = { id: 'reserved-invoice', subscriptionId: account.id, amount: 40000, status: 'PENDING', flowInvoiceId: null };
  const events = [];
  let allowsCancellation = false;
  let remoteStatus = 1;
  const db = {
    billingSubscription: {
      updateMany: async () => ({ count: 1 }), findUniqueOrThrow: async () => ({ ...account }),
      update: async ({ data }) => Object.assign(account, data),
    },
    billingInvoice: {
      findMany: async ({ select }) => select && invoice.status === 'PAID' ? [invoice] : [],
      findUnique: async () => invoice.flowInvoiceId ? invoice : null,
      findFirst: async () => invoice,
      update: async ({ where, data }) => { assert.equal(where.id, invoice.id); return Object.assign(invoice, data); },
      upsert: async () => assert.fail('must reuse the reserved invoice'),
    },
    billingEvent: { create: async ({ data }) => events.push(data) },
  };
  db.$transaction = async (work) => work(db);
  const billing = await loadModule('../src/lib/billing.ts', {
    'node:crypto': { randomUUID: () => 'lock' }, '@/lib/prisma': { prisma: db },
    '@/lib/billing-validation': validation, '@/lib/billing-format': billingFormat, '@/lib/email-verification': {},
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', flowRequest: async (endpoint, params) => {
      if (endpoint === 'payment/getStatus') return baseInvoice.payment;
      if (endpoint === 'invoice/get') return baseInvoice;
      if (endpoint === 'customer/get') return { customerId: account.flowCustomerId };
      if (endpoint === 'subscription/get') return {
        subscriptionId: account.flowSubscriptionId, customerId: account.flowCustomerId, planId: 'plan', status: remoteStatus,
        cancel_at_period_end: 0, invoices: [baseInvoice],
      };
      assert.equal(endpoint, 'subscription/cancel');
      assert.equal(params.at_period_end, 0);
      if (allowsCancellation) remoteStatus = 4;
    } },
  });
  await billing.confirmFlowPayment(account.id, 'fixture-token');
  await billing.confirmFlowPayment(account.id, 'fixture-token');
  assert.equal(invoice.flowInvoiceId, baseInvoice.id);
  assert.equal(invoice.status, 'PAID');
  assert.equal(account.paidUntil.toISOString().slice(0, 10), '2026-12-08');
  await assert.rejects(billing.endAdminSubscription(account.id, 'coach'), /todavía no confirma/);
  assert.equal(account.closedAt, null);
  assert.equal(events.length, 0);
  allowsCancellation = true;
  await billing.endAdminSubscription(account.id, 'coach');
  assert.ok(account.closedAt);
  assert.equal(invoice.status, 'PAID');
  assert.equal(events.length, 1);
  assert.equal(events[0].actorId, 'coach');
  const closedAt = account.closedAt;
  remoteStatus = 1;
  await billing.refreshSubscription(account.id);
  assert.equal(account.closedAt, closedAt);
  assert.equal(account.autoRenew, false);
  assert.equal(events.length, 1);
});

test('an administrative tariff proposal keeps the current recurring amount until the authorized Flow change', async () => {
  const account = {
    ...subscription, id: 'priced', userId: 'athlete', environment: 'sandbox', flowPlanId: 'old-plan',
    planId: 'catalogue-plan', amount: 40000, billingCycle: 'MONTHLY', closedAt: null,
    authorizedAt: new Date('2026-11-01'), nextConfirmedAt: null, user: {},
  };
  const db = {
    billingSubscription: {
      updateMany: async () => ({ count: 1 }), findUniqueOrThrow: async () => ({ ...account }),
      update: async ({ data }) => Object.assign(account, data),
    },
    billingInvoice: { findMany: async () => [] },
    billingEvent: { create: async () => {} },
  };
  db.$transaction = async (work) => work(db);
  let changed = false;
  const billing = await loadModule('../src/lib/billing.ts', {
    'node:crypto': { createHash, randomUUID: () => 'lock' }, '@/lib/prisma': { prisma: db },
    '@/lib/billing-validation': validation, '@/lib/billing-format': billingFormat, '@/lib/email-verification': {},
    '@/lib/billing-enrollment': { readCommercialPlan: async () => ({ id: 'catalogue-plan', name: 'THEIA', amount: 74000, cycle: 'MONTHLY' }) },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox',
      getFlowConfiguration: () => ({ publicUrl: 'https://theia.test' }), findFlowItem: async () => null,
      flowRequest: async (endpoint, params) => {
        if (endpoint === 'subscription/get') return {
          subscriptionId: account.flowSubscriptionId, customerId: account.flowCustomerId, planId: 'old-plan',
          status: 1, cancel_at_period_end: 0, period_end: '2027-01-10', invoices: [],
        };
        if (endpoint === 'customer/get') return { customerId: account.flowCustomerId, last4CardDigits: '1234' };
        if (endpoint === 'plans/create') return params;
        if (endpoint === 'subscription/changePlanPreview') {
          return { balance: { amount: 0 }, new_plan: { amount: 74000, currency: 'CLP', interval: 3, interval_count: 1 } };
        }
        if (endpoint === 'subscription/changePlan') changed = true;
        else assert.fail(`Unexpected Flow endpoint ${endpoint}`);
        return { new_plan_id: params.newPlanId, new_amount: 74000, start_date_of_new_plan: params.startDateOfNewPlan, balance: 0 };
      },
    },
  });
  const choice = { planId: 'catalogue-plan', terms: 'CUSTOM', amount: 74000 };
  assert.equal(await billing.editAdminSubscription(account.id, 'coach', choice, null), 'terms-approval');
  assert.equal(account.amount, 40000);
  assert.equal(account.nextAmount, 74000);
  assert.equal(changed, false);
  await billing.confirmPlanChange(account.id);
  assert.equal(changed, true);
  assert.equal(account.amount, 40000);
  assert.ok(account.nextConfirmedAt);
});

test('a paid manual contract gets its new price before the first renewal even after a lost response from Flow', () =>
  checkManualRepricing({ today: '2026-12-10', newAmount: 90000, unfinishedRegistration: false, lostResponse: true }));

test('an unfinished card enrollment does not block a manual price change three days before renewal', () =>
  checkManualRepricing({ today: '2027-01-07', newAmount: 40000, unfinishedRegistration: true, lostResponse: false }));

test('an unfinished card enrollment cannot activate the repriced renewal after Flow loses the response', () =>
  checkManualRepricing({ today: '2027-01-07', newAmount: 40000, unfinishedRegistration: true, lostResponse: true }));

async function checkManualRepricing({ today, newAmount, unfinishedRegistration, lostResponse }) {
  const account = {
    ...subscription, id: 'first-period', userId: 'athlete', environment: 'sandbox', flowPlanId: 'old-plan',
    planId: 'catalogue-plan', planName: 'THEIA RUN', amount: 60000, billingCycle: 'MONTHLY', paidUntil: new Date('2027-01-09'),
    closedAt: null, providerStartDate: new Date('2027-01-10'), user: { email: 'fixture@example.test' },
    autoRenew: false, authorizedAt: unfinishedRegistration ? new Date('2026-12-10') : null,
    registerToken: unfinishedRegistration ? 'unfinished-registration' : null,
  };
  const originalPayment = { flowInvoiceId: null, flowOrder: 'paid-order', amount: 60000, currency: 'CLP', status: 'PAID' };
  const previous = { subscriptionId: subscription.flowSubscriptionId, customerId: subscription.flowCustomerId,
    planId: 'old-plan', status: 0, subscription_start: '2027-01-10 00:00:00',
    cancel_at_period_end: 0, invoices: [], period_start: null, period_end: null };
  let replacement;
  let replacementPrice;
  let renewalCustomer;
  let oldCustomerHasCard = false;
  let startingCycle = false;
  let pendingCharge;
  let cancellations = 0;
  let creations = 0;
  const db = {
    billingSubscription: {
      updateMany: async () => ({ count: 1 }), findUniqueOrThrow: async () => ({ ...account }),
      update: async ({ data }) => Object.assign(account, data),
    },
    billingInvoice: {
      findMany: async ({ where }) => where.status?.in ? [originalPayment] : [],
      count: async () => 0, findUnique: async () => null,
      upsert: async ({ create }) => { pendingCharge = create; },
    },
    billingEvent: { create: async () => {} },
    plan: { findUnique: async () => ({ id: 'catalogue-plan' }) },
  };
  db.$transaction = async (work) => work(db);
  const billing = await loadModule('../src/lib/billing.ts', {
    'node:crypto': { createHash, randomUUID: () => 'lock' }, '@/lib/prisma': { prisma: db },
    '@/lib/billing-validation': validation, '@/lib/billing-format': { ...billingFormat, billingToday: () => today },
    '@/lib/email-verification': {},
    '@/lib/billing-enrollment': { readCommercialPlan: async () => ({ id: 'catalogue-plan', name: 'THEIA RUN', amount: newAmount, cycle: 'MONTHLY' }) },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', getFlowConfiguration: () => ({ publicUrl: 'https://theia.test' }),
      safeFlowCheckout: (url) => url,
      findFlowItem: async (endpoint, _params, match) => {
        if (endpoint === 'customer/getSubscriptions' && replacement && match(replacement)) return replacement;
        return endpoint === 'customer/list' && renewalCustomer && match(renewalCustomer) ? renewalCustomer : null;
      },
      flowRequest: async (endpoint, params) => {
        if (endpoint === 'customer/get') return { customerId: params.customerId,
          last4CardDigits: oldCustomerHasCard && params.customerId === previous.customerId ? '9876' : null };
        if (endpoint === 'customer/create') {
          assert.equal(unfinishedRegistration, true);
          assert.equal(previous.status, 0);
          assert.equal(params.email, account.user.email);
          assert.equal(renewalCustomer, undefined);
          renewalCustomer = { customerId: 'cus_manual_renewal', externalId: params.externalId };
          return renewalCustomer;
        }
        if (endpoint === 'subscription/get') {
          if (params.subscriptionId === previous.subscriptionId) return previous;
          assert.equal(params.subscriptionId, replacement.subscriptionId);
          return startingCycle ? { ...replacement, status: 1, period_start: '2027-01-10', period_end: '2027-02-09', invoices: [{
            id: 401, subscriptionId: replacement.subscriptionId, customerId: replacement.customerId, amount: replacementPrice,
            currency: 'CLP', status: 0, period_start: '2027-01-10', period_end: '2027-02-09', due_date: '2027-01-10',
            paymentLink: 'https://sandbox.flow.cl/pay/new-price',
          }] } : replacement;
        }
        if (endpoint === 'plans/create') {
          replacementPrice = params.amount;
          return params;
        }
        if (endpoint === 'subscription/cancel') {
          assert.equal(params.subscriptionId, previous.subscriptionId);
          assert.equal(params.at_period_end, 0);
          cancellations++;
          previous.status = 4;
          return previous;
        }
        assert.equal(endpoint, 'subscription/create');
        assert.equal(previous.status, 4);
        assert.equal(params.subscription_start, '2027-01-10');
        assert.match(params.external_subscription_id, /^first-period_r_[a-f0-9]+$/);
        assert.equal(params.customerId, renewalCustomer?.customerId ?? previous.customerId);
        creations++;
        replacement = { ...previous, status: 0, subscriptionId: 'replacement', customerId: params.customerId, planId: params.planId,
          external_subscription_id: params.external_subscription_id };
        if (lostResponse) throw new Error('Flow accepted the order but the response was lost');
        return replacement;
      },
    },
  });
  const choice = { planId: 'catalogue-plan', terms: 'CUSTOM', amount: newAmount };
  assert.equal(await billing.editAdminSubscription(account.id, 'admin', choice, null),
    lostResponse ? 'terms-provider-pending' : 'terms-renewal-updated');
  assert.equal(account.amount, lostResponse ? 60000 : newAmount);
  assert.equal(account.providerReplacementPending, lostResponse);
  oldCustomerHasCard = unfinishedRegistration;
  startingCycle = true;
  await billing.refreshSubscription(account.id);
  assert.equal(account.providerReplacementPending, false);
  assert.equal(account.flowSubscriptionId, 'replacement');
  assert.equal(account.flowCustomerId, unfinishedRegistration ? 'cus_manual_renewal' : previous.customerId);
  assert.equal(account.autoRenew, false);
  assert.equal(account.registerToken, null);
  assert.equal(account.authorizedAt, null);
  if (unfinishedRegistration) {
    await assert.rejects(billing.confirmBillingCard(account.id, 'unfinished-registration'), /no corresponde/);
  }
  assert.equal(account.planId, 'catalogue-plan');
  assert.equal(account.amount, newAmount);
  assert.equal(pendingCharge.amount, newAmount);
  assert.equal(pendingCharge.checkoutUrl, 'https://sandbox.flow.cl/pay/new-price');
  assert.equal(account.paidUntil.toISOString().slice(0, 10), '2027-01-09');
  assert.equal(originalPayment.amount, 60000);
  assert.equal(creations, 1);
  assert.equal(cancellations, 1);
}

test('a legacy payment received after cancellation is stored for review without extending access', async () => {
  const account = { ...subscription, id: 'ended', userId: 'athlete', environment: 'sandbox', flowPlanId: 'plan',
    closedAt: new Date('2026-11-10'), paidUntil: null, planName: 'Plan mensual', user: {} };
  let stored;
  const db = {
    billingSubscription: {
      updateMany: async () => ({ count: 1 }), findUniqueOrThrow: async () => ({ ...account }),
      update: async ({ data }) => Object.assign(account, data),
    },
    billingInvoice: {
      findMany: async () => [], findUnique: async () => null,
      upsert: async ({ create }) => { stored = create; },
    },
  };
  db.$transaction = async (callback) => callback(db);
  const billing = await loadModule('../src/lib/billing.ts', {
    'node:crypto': { randomUUID: () => 'lease' }, '@/lib/prisma': { prisma: db },
    '@/lib/billing-validation': validation, '@/lib/billing-format': billingFormat, '@/lib/email-verification': {},
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', flowRequest: async (endpoint) => {
      if (endpoint === 'payment/getStatus') return baseInvoice.payment;
      if (endpoint === 'invoice/get') return baseInvoice;
      if (endpoint === 'customer/get') return { customerId: account.flowCustomerId };
      if (endpoint === 'subscription/get') return { subscriptionId: account.flowSubscriptionId, customerId: account.flowCustomerId,
        status: 4, planId: 'plan', period_start: baseInvoice.period_start, period_end: baseInvoice.period_end, invoices: [baseInvoice] };
      assert.fail(endpoint);
    } },
  });
  await billing.confirmFlowPayment(account.id, 'callback-token');
  assert.equal(account.paidUntil, null);
  assert.equal(stored.status, 'PAID');
  assert.equal(stored.isObligation, false);
  assert.match(stored.reviewReason, /cerrar el contrato/);
});

async function manualPaymentScenario({ loseResponse = false, alreadyPaid = false } = {}) {
  const account = { ...subscription, id: 'owned', environment: 'sandbox', paidUntil: null, user: {} };
  let remote = alreadyPaid ? { ...baseInvoice } : { ...baseInvoice, status: 0, payment: null };
  const local = {
    ...validation.verifyFlowInvoice(baseInvoice, subscription), id: 'invoice', flowInvoiceId: baseInvoice.id,
    subscriptionId: account.id, amount: baseInvoice.amount, status: 'PENDING', planName: 'Plan mensual',
  };
  const database = {
    billingEvent: { create: async ({ data }) => { assert.equal(data.actorId, 'coach'); assert.equal(data.reference, local.id); } },
    billingSubscription: {
      updateMany: async () => ({ count: 1 }), findUniqueOrThrow: async () => ({ ...account }),
      update: async ({ data }) => Object.assign(account, data),
    },
    billingInvoice: {
      findFirst: async ({ where }) => {
        assert.equal(where.environment, 'sandbox');
        return where.id === local.id ? { subscriptionId: account.id } : null;
      },
      findUniqueOrThrow: async () => ({ ...local }), findUnique: async () => ({ ...local }),
      update: async ({ data }) => Object.assign(local, data),
      upsert: async ({ update }) => Object.assign(local, update),
      findMany: async () => [],
    },
  };
  database.$transaction = async (callback) => callback(database);
  const operations = [];
  const billing = await loadModule('../src/lib/billing.ts', {
    'node:crypto': { randomUUID: () => 'lock' }, '@/lib/prisma': { prisma: database },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', flowRequest: async (endpoint, params, method) => {
      assert.equal(params.invoiceId, baseInvoice.id);
      if (endpoint === 'invoice/get') return remote;
      assert.equal(method, 'POST');
      operations.push(endpoint);
      if (endpoint === 'invoice/cancel') return remote = { ...remote, status: 2 };
      assert.equal(endpoint, 'invoice/outsidePayment');
      assert.equal(params.date, '2026-11-09');
      remote = { ...remote, status: 1, outsidePayment: { date: params.date, comment: params.comment } };
      if (loseResponse) throw new Error('response lost');
      return remote;
    } },
    '@/lib/billing-validation': validation, '@/lib/billing-format': {}, '@/lib/email-verification': {},
  });
  return { billing, local, account, operations };
}
