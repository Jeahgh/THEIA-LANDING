import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as flow from '../src/lib/flow.ts';
import { billingToday, invoiceLabel, subscriptionLabel } from '../src/lib/billing-format.ts';
import { readUrlEncodedBodyWithLimit, RequestBodyTooLargeError } from '../src/lib/http-body.ts';
import * as httpBody from '../src/lib/http-body.ts';
import { NextResponse } from 'next/server.js';

async function loadModule(relative, modules, additions = {}) {
  const source = await readFile(new URL(relative, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, URL, URLSearchParams, Date, console, ...additions,
    require: (name) => { assert.ok(name in modules, 'Unexpected module ' + name); return modules[name]; },
  });
  return exports;
}
const validation = await loadModule('../src/lib/billing-validation.ts', { '@/lib/flow': flow });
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
  ]) {
    const client = await loadModule('../src/lib/flow.ts', { 'node:crypto': { createHmac } }, { process: { env } });
    assert.equal(client.isFlowConfigured(), false);
  }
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
    '@/lib/billing-format': {},
    '@/lib/email-verification': {},
  };
  const billing = await loadModule('../src/lib/billing.ts', modules);
  await assert.rejects(billing.startSubscription('owner', 'plan', 40000), /precio.*cambió/);
  assert.equal(writes, 0);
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

test('Flow callbacks reject repeated token parameters and return a retry response until confirmation succeeds', async () => {
  let confirmed = 0;
  let failing = false;
  const callbacks = await loadModule('../src/lib/billing-callback.ts', {
    'next/server': { NextResponse },
    '@/lib/http-body': httpBody,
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
