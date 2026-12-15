import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { NextResponse } from 'next/server.js';
import * as format from '../src/lib/billing-format.ts';
import * as paymentLinks from '../src/lib/billing-payment-link.ts';
import * as flow from '../src/lib/flow.ts';
import * as requests from '../src/lib/billing-requests.ts';
import * as paymentNavigation from '../src/app/admin/pagos/payment-navigation.ts';

async function loadModule(path, modules) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, URL, URLSearchParams, Date, require: (name) => modules[name] });
  return exports;
}

const filters = await loadModule('../src/app/admin/pagos/payment-filters.ts', {
  './payment-navigation': paymentNavigation,
});
const fixturePaymentLinks = {
  issuePaymentLink: (origin, invoice) => `${origin}/perfil/mensualidades/pagar/${invoice.id}?enlace=fixture`,
};

test('athlete dialogs preserve the list and payment history pages in both lists', () => {
  assert.deepEqual(Array.from(filters.paymentTabs, (tab) => tab.id), ['atletas', 'solicitudes']);
  const form = new FormData();
  form.set('returnTo', 'https://example.test/admin/pagos?vista=atletas');
  assert.equal(filters.adminPaymentReturn(form, 'atletas'), '/admin/pagos?vista=atletas');
  form.set('returnTo', '/admin/pagos?vista=atletas&q=Mar%C3%ADa&athlete=selected&error=agreement');
  assert.equal(filters.adminPaymentReturn(form, 'atletas'), '/admin/pagos?vista=atletas&q=Mar%C3%ADa&athlete=selected');
  const origin = '/admin/pagos?vista=atletas&q=Maria&sort=due&page=3';
  const detail = filters.athleteBillingHref('athlete-id', origin, 2);
  form.set('returnTo', detail + '&saved=review');
  assert.equal(filters.adminPaymentReturn(form, 'atletas'), detail);
  const url = new URL(detail, 'http://localhost');
  assert.equal(url.pathname, '/admin/pagos');
  assert.equal(url.searchParams.get('athlete'), 'athlete-id');
  assert.equal(url.searchParams.get('q'), 'Maria');
  assert.equal(url.searchParams.get('sort'), 'due');
  assert.equal(url.searchParams.get('page'), '3');
  assert.equal(url.searchParams.get('historyPage'), '2');
  const archive = filters.athleteBillingHref('athlete-id', '/admin/pagos/bajas?q=Maria&page=4', 2, 'ended-subscription');
  form.set('returnTo', archive + '&error=review');
  assert.equal(filters.adminPaymentReturn(form, 'atletas'), archive);
  const archived = new URL(archive, 'http://localhost');
  assert.equal(archived.pathname, '/admin/pagos/bajas');
  assert.equal(archived.searchParams.get('page'), '4');
  assert.equal(archived.searchParams.get('contract'), 'ended-subscription');
  const selected = filters.athleteSelection(Object.fromEntries(archived.searchParams));
  assert.equal(selected.id, 'athlete-id');
  assert.equal(selected.contract, 'ended-subscription');
  assert.equal(selected.page, 2);
  assert.equal(filters.paymentsReturn('//example.test/admin/pagos?vista=atletas'), '/admin/pagos?vista=atletas');
});

test('manual registration keeps catalogue and custom amounts, prevents duplicates, and never invoices a scholarship', async () => {
  for (const [terms, amount] of [['CATALOGUE', 120000], ['CUSTOM', 74000], ['SCHOLARSHIP', 0]]) {
    let locked = false;
    let created;
    let provider = 0;
    const start = new Date('2027-01-31T00:00:00Z');
    const tx = {
      user: { findFirst: async ({ where }) => {
        assert.equal(locked, true);
        assert.equal(where.billingSubscriptions.none.environment, 'sandbox');
        return created ? null : { id: 'athlete', email: 'fixture@example.test' };
      } },
      plan: { findFirst: async () => ({ id: 'pro', name: 'THEIA PRO', price: 120000 }) },
      billingSubscription: { create: async ({ data }) => (created = { ...data, id: 'sub' }) },
      billingEvent: { create: async ({ data }) => assert.equal(data.actorId, 'admin') },
    };
    const { enrollBillingAthlete } = await loadModule('../src/lib/billing-enrollment.ts', {
      '@/lib/billing-account-lock': { lockBillingAccount: async () => { locked = true; } },
      '@/lib/billing-format': { ...format, billingToday: () => '2027-01-01' },
      '@/lib/flow': { BillingError: Error, getFlowEnvironment: () => 'sandbox', getFlowConfiguration: () => { provider++; } },
      '@/lib/prisma': { prisma: { $transaction: (work) => work(tx) } },
    });
    const selection = { planId: 'pro', terms, amount };
    assert.equal((await enrollBillingAthlete('athlete', 'admin', selection, start)).amount, amount);
    assert.equal(created.commercialTerms, terms);
    assert.equal(created.paidUntil, undefined);
    assert.equal(provider, amount > 0 ? 1 : 0);
    if (amount > 0) {
      assert.equal(created.invoices.create.dueDate.toISOString().slice(0, 10), '2027-01-31');
      assert.equal(created.invoices.create.periodEnd.toISOString().slice(0, 10), '2027-02-27');
    } else {
      assert.equal(created.invoices, undefined);
      assert.equal(created.providerStartDate, undefined);
    }
    await assert.rejects(enrollBillingAthlete('athlete', 'admin', selection, start), /ya tiene una suscripción/);
  }
});

test('a coach can reactivate a closed contract without overwriting it or charging overlapping access', async () => {
  const paidThrough = new Date('2027-01-31');
  const available = new Date('2027-02-01');
  const ended = { id: 'closed-contract', userId: 'athlete', environment: 'sandbox', closedAt: new Date('2027-01-03'), paidUntil: paidThrough };
  let active = null;
  let audit;
  let locked = false;
  const tx = {
    user: { findFirst: async ({ where }) => active || where.billingSubscriptions.none.OR[1].paidUntil.gte <= paidThrough
      ? null : { id: ended.userId, email: 'fixture@example.test' } },
    plan: { findFirst: async () => ({ id: 'pro', name: 'THEIA PRO', price: 120000, annualPrice: 1200000 }) },
    billingSubscription: {
      findFirst: async ({ where }) => {
        assert.equal(locked, true);
        assert.equal(where.environment, ended.environment);
        assert.equal(where.closedAt.not, null);
        return where.userId === ended.userId && where.id === ended.id ? ended : null;
      },
      create: async ({ data }) => (active = { ...data, id: 'new-contract' }),
    },
    billingEvent: { create: async ({ data }) => { audit = data; } },
  };
  const { enrollBillingAthlete } = await loadModule('../src/lib/billing-enrollment.ts', {
    '@/lib/billing-account-lock': { lockBillingAccount: async () => { locked = true; } },
    '@/lib/billing-format': { ...format, billingToday: () => '2027-01-10' },
    '@/lib/flow': { BillingError: Error, getFlowEnvironment: () => 'sandbox', getFlowConfiguration() {}, catalogueAnnualPrice: (plan) => plan.annualPrice },
    '@/lib/prisma': { prisma: { $transaction: (work) => work(tx) } },
  });
  const selection = { planId: 'pro', terms: 'CATALOGUE', amount: 1200000 };
  const previous = { id: ended.id, cycle: 'ANNUAL' };
  await assert.rejects(enrollBillingAthlete('otro', 'coach', selection, available, previous), /finalizada de este atleta/);
  await assert.rejects(enrollBillingAthlete(ended.userId, 'coach', selection, paidThrough, previous), /período pagado/);
  assert.equal(active, null);
  const reopened = await enrollBillingAthlete(ended.userId, 'coach', selection, available, previous);
  assert.equal(reopened.id, 'new-contract');
  assert.equal(reopened.billingCycle, 'ANNUAL');
  assert.equal(reopened.paidUntil, undefined);
  assert.equal(reopened.invoices.create.amount, 1200000);
  assert.equal(reopened.invoices.create.dueDate.toISOString(), available.toISOString());
  assert.equal(audit.kind, 'Suscripción reactivada');
  assert.equal(audit.actorId, 'coach');
  assert.equal(audit.detail.previousSubscriptionId, ended.id);
  await assert.rejects(enrollBillingAthlete(ended.userId, 'coach', selection, available, previous), /pago en curso/);
});

test('admin reactivation sends the new payment link for the same account and returns to its current modal', async () => {
  const calls = [];
  const template = await loadModule('../src/lib/email-verification.ts', { crypto: {}, 'nodemailer-smtp': {} });
  const { reactivateBillingAthlete } = await loadModule('../src/app/admin/pagos/subscription-actions.ts', {
    'next/cache': { revalidatePath: (path) => calls.push(['refresh', path]) },
    'next/navigation': { redirect: (url) => { calls.push(['redirect', url]); } },
    '@/lib/authz': { requireBillingManager: async () => ({ id: 'coach' }) },
    '@/lib/billing': { refreshSubscription: async (id) => calls.push(['prepare', id]) },
    '@/lib/billing-enrollment': { enrollBillingAthlete: async (userId, actorId, selection, start, previous) => {
      calls.push(['enroll', userId, actorId, selection.planId, start.toISOString(), previous.id]);
      return { id: 'new-contract', amount: 120000 };
    } },
    '@/lib/billing-format': format,
    '@/lib/billing-payment-link': fixturePaymentLinks,
    '@/lib/email-verification': { ...template, getTrustedAppOrigin: () => 'https://theia.example.test', sendEmail: async (message) => {
      assert.equal(message.subject, 'THEIA: Pago de mensualidad');
      assert.match(message.html, /TRIATHLON PERFORMANCE/);
      assert.match(message.html, /href="https:\/\/theia\.example\.test\/perfil\/mensualidades\/pagar\/new-invoice\?enlace=fixture"[^>]*background:#126149[^>]*>Pagar mensualidad</);
      assert.match(message.text, /Importe a pagar — \$120\.000 CLP/);
      assert.match(message.text, /habilitado por 24 horas/);
      assert.ok(message.text.includes(message.devUrl));
      calls.push(['email', message.to, message.devUrl]);
      return true;
    } },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox' },
    '@/lib/prisma': { prisma: { billingInvoice: { findFirst: async ({ where }) => {
      assert.equal(where.subscriptionId, 'new-contract');
      assert.equal(where.subscription.userId, 'athlete');
      assert.equal(where.status, 'PENDING');
      return { id: 'new-invoice', planName: 'THEIA PRO', amount: 120000, dueDate: new Date('2027-02-01'),
        checkoutUrl: 'https://sandbox.flow.cl/app/web/pay.php?token=fixture',
        subscription: { user: { name: 'Atleta', email: 'fixture@example.test' } } };
    } } } },
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
    './payment-filters': filters,
  });
  const form = new FormData();
  for (const [key, value] of Object.entries({ athleteId: 'athlete', previousSubscriptionId: 'closed-contract', planId: 'pro',
    startsOn: '2027-02-01', billingCycle: 'MONTHLY', terms: 'CATALOGUE', amount: '120000', sendLink: 'on' })) form.set(key, value);
  await reactivateBillingAthlete(null, form);
  assert.deepEqual(calls.slice(0, 3), [
    ['enroll', 'athlete', 'coach', 'pro', '2027-02-01T00:00:00.000Z', 'closed-contract'],
    ['prepare', 'new-contract'],
    ['email', 'fixture@example.test', 'https://theia.example.test/perfil/mensualidades/pagar/new-invoice?enlace=fixture'],
  ]);
  assert.deepEqual(calls.at(-1), ['redirect', '/admin/pagos?vista=atletas&athlete=athlete&saved=reactivated-email']);
});

test('the billing lifecycle guard accepts coaches and admins while other admin guards exclude coaches', async () => {
  let role;
  const redirect = (path) => { throw new Error(path); };
  const { requireAdmin, requireBillingManager } = await loadModule('../src/lib/authz.ts', {
    'next/navigation': { redirect },
    '@/auth': { auth: async () => ({ user: { id: 'actor', isActive: true, sessionVersion: 0 } }) },
    '@/lib/prisma': { prisma: { user: { findUnique: async () => ({ id: 'actor', role, isActive: true, sessionVersion: 0 }) } } },
  });
  for (role of ['ADMIN', 'COACH']) assert.equal((await requireBillingManager()).role, role);
  role = 'COACH';
  await assert.rejects(requireAdmin(), /^Error: \/$/);
  role = 'MEMBER';
  await assert.rejects(requireBillingManager(), /^Error: \/$/);
});

test('the payment email waits for a Flow link and can be retried for the same invoice', async () => {
  const template = await loadModule('../src/lib/email-verification.ts', { crypto: {}, 'nodemailer-smtp': {} });
  let outcome;
  let mailAvailable = false;
  let flowAvailable = false;
  let checkoutUrl = null;
  let editResult = 'terms-scheduled';
  const emails = [];
  const { registerBillingAthlete, emailBillingObligation, saveBillingTerms } = await loadModule('../src/app/admin/pagos/subscription-actions.ts', {
    'next/cache': { revalidatePath() {} },
    'next/navigation': { redirect: url => { outcome = new URL(url, 'https://theia.example.test').searchParams.get('saved'); } },
    '@/lib/authz': { requireAdmin: async () => ({ id: 'admin' }) },
    '@/lib/billing': { editAdminSubscription: async () => editResult, refreshSubscription: async () => {
      if (!flowAvailable) throw new Error('Flow unavailable');
      checkoutUrl = 'https://sandbox.flow.cl/app/web/pay.php?token=fixture';
    } },
    '@/lib/billing-enrollment': { enrollBillingAthlete: async () => ({ id: 'contract', amount: 40000 }) },
    '@/lib/billing-format': format,
    '@/lib/billing-payment-link': fixturePaymentLinks,
    '@/lib/email-verification': { ...template, getTrustedAppOrigin: () => 'https://theia.example.test', sendEmail: async (message) => {
      emails.push(message);
      if (!mailAvailable) throw new Error('SMTP unavailable');
      return true;
    } },
    '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox' },
    '@/lib/prisma': { prisma: {
      billingSubscription: { findFirst: async () => ({ id: 'contract', userId: 'athlete' }) },
      billingInvoice: { findFirst: async ({ where }) => {
        assert.equal(where.status, 'PENDING');
        assert.equal(where.subscription.autoRenew, false);
        assert.equal(where.subscription.user.isActive, true);
        if (where.id === 'corrected-invoice') {
          assert.equal(where.subscriptionId, 'replacement');
          return { id: where.id, planName: 'THEIA', amount: 50000, checkoutUrl, dueDate: new Date('2027-02-01'),
            subscription: { user: { name: 'Atleta', email: 'fixture@example.test' } } };
        }
        if (where.id && where.id !== 'pending-invoice') return null;
        return { id: 'pending-invoice', planName: 'THEIA', amount: 40000, checkoutUrl, dueDate: new Date('2027-02-01'),
          subscription: { user: { name: 'Atleta', email: 'fixture@example.test' } } };
      } },
    } },
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
    './payment-filters': filters,
  });
  const form = new FormData();
  for (const [key, value] of Object.entries({ athleteId: 'athlete', planId: 'tri', startsOn: '2027-02-01',
    terms: 'CUSTOM', amount: '40000', sendLink: 'on', subscriptionId: 'contract', invoiceId: 'pending-invoice' })) form.set(key, value);

  await registerBillingAthlete(null, form);
  assert.equal(outcome, 'payment-link-and-email-pending');
  assert.equal((await emailBillingObligation(null, form)).ok, false);
  assert.equal(emails.length, 0);
  flowAvailable = true;
  assert.equal((await emailBillingObligation(null, form)).ok, false);
  assert.equal(emails.length, 1);
  mailAvailable = true;
  await registerBillingAthlete(null, form);
  assert.equal(outcome, 'enrolled-email');
  assert.equal((await emailBillingObligation(null, form)).ok, true);
  form.set('invoiceId', 'foreign-invoice');
  assert.equal((await emailBillingObligation(null, form)).ok, false);
  assert.equal(emails.length, 3);
  assert.ok(emails.every(message => message.devUrl.endsWith('/pagar/pending-invoice?enlace=fixture')));

  await saveBillingTerms(null, form);
  assert.equal(outcome, 'terms-scheduled');
  assert.equal(emails.length, 3);
  editResult = { subscriptionId: 'replacement', invoiceId: 'corrected-invoice', corrected: true };
  await saveBillingTerms(null, form);
  assert.equal(outcome, 'payment-corrected-email');
  assert.equal(emails.length, 4);
  assert.match(emails[3].text, /\$50\.000 CLP/);
  assert.match(emails[3].subject, /mensualidad actualizado/);
  assert.ok(emails[3].devUrl.endsWith('/pagar/corrected-invoice?enlace=fixture'));
});

test('an emailed payment link lasts 24 hours, preserves the login return and never opens a different amount', async (t) => {
  const originalSecret = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = 'fixture-secret-for-payment-link';
  t.after(() => { if (originalSecret === undefined) delete process.env.AUTH_SECRET; else process.env.AUTH_SECRET = originalSecret; });
  const issued = Date.parse('2026-12-12T16:00:00Z');
  let now = issued;
  const checkoutUrl = 'https://sandbox.flow.cl/app/web/pay.php?token=fixture';
  let invoice = { id: 'invoice', amount: 40000, currency: 'CLP', status: 'PENDING', checkoutUrl, subscription: { userId: 'athlete', autoRenew: false } };
  let signedInUser = 'athlete';
  let callback;
  const signOuts = [];
  const handler = await loadModule('../src/app/perfil/mensualidades/pagar/[id]/route.ts', {
    'next/server': { NextResponse },
    '@/auth': { signOut: async (options) => { signOuts.push(options); } },
    '@/lib/authz': { requireActiveUser: async (path) => {
      callback = path;
      return { id: signedInUser };
    } },
    '@/lib/billing': { refreshSubscription: async () => assert.fail('Expired links must not prepare a charge') },
    '@/lib/billing-checkout': {},
    '@/lib/billing-payment-link': { ...paymentLinks, isCurrentPaymentLink: (...args) => paymentLinks.isCurrentPaymentLink(...args, now) },
    '@/lib/prisma': { prisma: { billingInvoice: { findFirst: async ({ where }) => {
      assert.equal(where.environment, 'sandbox');
      assert.equal(where.isObligation, true);
      return where.id === invoice.id ? invoice : null;
    } } } },
    '@/lib/flow': { getFlowEnvironment: () => 'sandbox', safeFlowCheckout: url => url },
  });
  const link = new URL(paymentLinks.issuePaymentLink('https://theia.example.test', invoice, 'athlete', 'sandbox', issued));
  const token = link.searchParams.get('enlace');
  assert.equal(paymentLinks.isCurrentPaymentLink(token, invoice, 'otro-atleta', 'sandbox', issued), false);
  assert.equal(paymentLinks.isCurrentPaymentLink(token, invoice, 'athlete', 'production', issued), false);
  const context = { params: Promise.resolve({ id: 'invoice' }) };
  const request = new Request(link);
  const location = (response) => new URL(response.headers.get('location'), link.origin);
  assert.equal((await handler.GET(request, context)).headers.get('location'), checkoutUrl);
  assert.equal(callback, link.pathname + link.search);
  invoice = { ...invoice, amount: 50000 };
  const corrected = await handler.GET(request, context);
  assert.equal(corrected.status, 303);
  assert.match(location(corrected).searchParams.get('error'), /cobro fue actualizado/);
  invoice = { ...invoice, amount: 40000 };
  now = issued + 86_400_000 - 1;
  assert.equal((await handler.GET(request, context)).headers.get('location'), checkoutUrl);
  now++;
  const expired = await handler.GET(request, context);
  assert.equal(expired.status, 303);
  assert.match(location(expired).searchParams.get('error'), /enlace venció/);
  const legacyRequest = new Request('https://theia.example.test' + link.pathname);
  assert.equal((await handler.GET(legacyRequest, context)).headers.get('location'), checkoutUrl);

  invoice = { ...invoice, status: 'PAID' };
  for (const paidRequest of [legacyRequest, request]) {
    const paid = await handler.GET(paidRequest, context);
    assert.equal(paid.status, 303);
    assert.equal(location(paid).pathname, '/perfil/mensualidades');
    assert.equal(location(paid).hash, '#historial');
  }

  signedInUser = 'another-athlete';
  const click = { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } };
  const unknown = await handler.GET(new Request(link, click), { params: Promise.resolve({ id: 'missing' }) });
  assert.equal(location(unknown).pathname, '/perfil/mensualidades');
  const unavailable = await handler.GET(new Request(link, click), context);
  assert.match(location(unavailable).searchParams.get('error'), /enlace venció/);
  for (const background of [
    legacyRequest,
    new Request(legacyRequest.url, { headers: { ...click.headers, 'sec-purpose': 'prefetch' } }),
    new Request(legacyRequest.url, { headers: { ...click.headers, 'sec-fetch-dest': 'iframe' } }),
  ]) {
    assert.equal(location(await handler.GET(background, context)).pathname, '/login');
  }
  assert.equal(signOuts.length, 0);

  now = issued;
  for (const previous of [legacyRequest, request]) {
    const switched = await handler.GET(new Request(previous.url, click), context);
    assert.equal(switched.status, 303);
    const login = location(switched);
    const previousUrl = new URL(previous.url);
    assert.equal(login.pathname, '/login');
    assert.equal(login.searchParams.get('callbackUrl'), previousUrl.pathname + previousUrl.search);
    assert.equal(signOuts.at(-1).redirect, false);
    assert.equal(signOuts.at(-1).redirectTo, login.pathname + login.search);
  }
  assert.equal(signOuts.length, 2);

  invoice = { ...invoice, status: 'PENDING', subscription: { ...invoice.subscription, closedAt: new Date(issued) } };
  assert.equal(location(await handler.GET(new Request(legacyRequest.url, click), context)).pathname, '/login');
  assert.equal(signOuts.length, 3);
  signedInUser = 'athlete';
  const closed = await handler.GET(new Request(legacyRequest.url, click), context);
  assert.equal(location(closed).pathname, '/perfil/mensualidades');
  assert.match(location(closed).searchParams.get('error'), /no está disponible/);
  assert.equal(signOuts.length, 3);
});

test('correcting an unpaid first charge replaces its invoice only after Flow confirms cancellation', async () => {
  const validation = await loadModule('../src/lib/billing-validation.ts', { '@/lib/flow': flow });
  const start = new Date('2026-12-12');
  for (const mode of ['local', 'issued', 'flow-offline', 'payment-in-flight', 'cancellation-unconfirmed']) {
    const issued = mode !== 'local';
    const previous = { id: 'old-contract', userId: 'athlete', environment: 'sandbox', amount: 40000, planId: 'tri',
      billingCycle: 'MONTHLY', startedOn: start, providerStartDate: start, user: { email: 'fixture@example.test' },
      flowSubscriptionId: issued ? 'flow-contract' : null, flowPlanId: issued ? 'flow-plan' : null, flowCustomerId: issued ? 'flow-customer' : null };
    const invoice = { id: 'old-invoice', isObligation: true, amount: 40000, status: 'PENDING', flowInvoiceId: issued ? 17 : null };
    let remoteStatus = 1;
    let remoteInvoiceStatus = 0;
    const mutations = [];
    const invoiceData = () => ({ id: 17, subscriptionId: 'flow-contract', customerId: 'flow-customer', amount: 40000, currency: 'CLP',
      period_start: '2026-12-12', period_end: '2027-01-11', due_date: '2026-12-12', status: remoteInvoiceStatus,
      ...(mode === 'payment-in-flight' && { payment: { pending_info: { media: 'transfer' } } }) });
    const tx = {
      billingInvoice: { update: async (query) => mutations.push(['invoice', query]) },
      billingSubscription: {
        update: async (query) => mutations.push(['close', query]),
        create: async (query) => { mutations.push(['create', query]); return { id: 'new-contract', invoices: [{ id: 'new-invoice' }] }; },
      },
      billingEvent: { create: async (query) => mutations.push(['event', query]) },
    };
    const { editAdminSubscription } = await loadModule('../src/lib/billing.ts', {
      'node:crypto': { randomUUID },
      '@/lib/prisma': { prisma: {
        billingSubscription: { updateMany: async () => ({ count: 1 }), findUniqueOrThrow: async () => previous },
        billingInvoice: { findMany: async ({ where }) => where.status ? [] : [invoice] },
        billingCheckout: { count: async () => 0 },
        $transaction: async (callback) => callback(tx),
      } },
      '@/lib/flow': { ...flow, getFlowEnvironment: () => 'sandbox', getFlowConfiguration: () => ({}),
        assertFlowCallbacksReachable: async () => { if (mode === 'flow-offline') throw new Error('Retorno de Flow no disponible'); },
        flowRequest: async (path) => {
        if (path === 'subscription/get') return { subscriptionId: 'flow-contract', customerId: 'flow-customer',
          planId: 'flow-plan', status: remoteStatus, invoices: [invoiceData()] };
        if (path === 'customer/get') return { customerId: 'flow-customer', pay_mode: 'manual' };
        if (path === 'invoice/get') return invoiceData();
        if (path === 'invoice/cancel') {
          mutations.push(['cancel-invoice']);
          if (mode !== 'cancellation-unconfirmed') remoteInvoiceStatus = 2;
          return;
        }
        if (path === 'subscription/cancel') { mutations.push(['cancel-contract']); remoteStatus = 4; return; }
        assert.fail(`Unexpected request ${path}`);
      } },
      '@/lib/billing-validation': validation,
      '@/lib/billing-format': format,
      '@/lib/email-verification': {},
      '@/lib/billing-account-lock': { lockBillingAccount: async () => {} },
      '@/lib/billing-payment-methods': {},
      '@/lib/billing-enrollment': { readCommercialPlan: async () => ({ id: 'tri', name: 'THEIA TRI', amount: 50000, cycle: 'MONTHLY' }),
        initialObligation: (environment, plan, dueDate) => ({ environment, amount: plan.amount, dueDate }) },
      '@/lib/billing-notices': { sendPendingBillingNotices: async () => {} },
      '@/lib/billing-receipt': {},
    });
    const edit = () => editAdminSubscription(previous.id, 'admin', { planId: 'tri', amount: 50000, terms: 'CUSTOM' }, null);
    if (['flow-offline', 'payment-in-flight', 'cancellation-unconfirmed'].includes(mode)) {
      await assert.rejects(edit, /no disponible|verificación|todavía no confirma/);
      assert.deepEqual(mutations.map(([step]) => step), mode === 'cancellation-unconfirmed' ? ['cancel-invoice'] : []);
      continue;
    }
    assert.deepEqual({ ...await edit() }, { subscriptionId: 'new-contract', invoiceId: 'new-invoice', corrected: true });
    assert.deepEqual(mutations.map(([step]) => step), [...(issued ? ['cancel-invoice', 'cancel-contract'] : []), 'invoice', 'close', 'create', 'event']);
    assert.equal(mutations.find(([step]) => step === 'invoice')[1].data.checkoutUrl, null);
    assert.equal(mutations.find(([step]) => step === 'create')[1].data.invoices.create.amount, 50000);
    assert.equal(mutations.find(([step]) => step === 'event')[1].data.detail.before, 40000);
  }
});

test('overdue reminders use the athlete email and an owned payment route for the current overdue balance', async () => {
  const yesterday = new Date(new Date(format.billingToday() + 'T00:00:00Z').getTime() - 86_400_000);
  const today = new Date(format.billingToday() + 'T00:00:00Z');
  const template = await loadModule('../src/lib/email-verification.ts', { crypto: {}, 'nodemailer-smtp': {} });
  const sent = [];
  const subscription = {
    planName: 'THEIA & RUN', amount: 40000, billingCycle: 'MONTHLY', closedAt: null, paidUntil: yesterday, autoRenew: false,
    user: { name: 'Jean M', email: 'athlete@example.test' }, plan: { slug: 'running', isActive: true, currency: 'CLP', price: 60000 },
    invoices: [{ id: 'owned-invoice', dueDate: yesterday, amount: 40000, adminAdjustmentKind: null }],
  };
  const { sendOverduePaymentReminder } = await loadModule('../src/app/admin/pagos/subscription-actions.ts', {
    '@/lib/authz': { requireBillingManager: async () => ({ id: 'coach' }) },
    '@/lib/prisma': { prisma: { billingSubscription: { findFirst: async ({ where, include }) => {
      assert.equal(where.environment, 'sandbox');
      assert.equal(where.closedAt, null);
      assert.equal(where.user.isActive, true);
      assert.equal(include.invoices.where.status, 'PENDING');
      return where.id === 'owned-contract' && where.userId === 'athlete' ? subscription : null;
    } } } },
    '@/lib/billing-format': format,
    '@/lib/email-verification': { ...template, getTrustedAppOrigin: () => 'https://theia.example.test', sendEmail: async (message) => {
      sent.push(message);
      return true;
    } },
    '@/lib/flow': { BillingError: Error, getFlowEnvironment: () => 'sandbox' },
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
    './payment-filters': filters,
  });
  const form = new FormData();
  form.set('subscriptionId', 'owned-contract');
  form.set('athleteId', 'athlete');
  form.set('email', 'unrelated@example.test');
  assert.equal((await sendOverduePaymentReminder(null, form)).ok, true);
  assert.equal(sent[0].to, subscription.user.email);
  assert.equal(sent[0].subject, 'THEIA: Recordatorio de pago vencido');
  assert.match(sent[0].html, /Hola, Jean\./);
  assert.match(sent[0].html, /THEIA &amp; RUN/);
  assert.match(sent[0].html, /href="https:\/\/theia\.example\.test\/perfil\/mensualidades\/pagar\/owned-invoice"[^>]*>Pagar plan</);
  assert.match(sent[0].text, /Importe pendiente — \$40\.000 CLP/);

  subscription.paidUntil = today;
  subscription.invoices[0].dueDate = today;
  assert.equal((await sendOverduePaymentReminder(null, form)).ok, false);
  form.set('athleteId', 'unrelated');
  assert.equal((await sendOverduePaymentReminder(null, form)).ok, false);
  assert.equal(sent.length, 1);

  form.set('athleteId', 'athlete');
  subscription.paidUntil = yesterday;
  subscription.invoices = [];
  subscription.providerEndedAt = today;
  assert.equal((await sendOverduePaymentReminder(null, form)).ok, true);
  assert.equal(sent[1].devUrl, 'https://theia.example.test/perfil/mensualidades?plan=running&cycle=MONTHLY');
  assert.doesNotMatch(sent[1].text, /Importe pendiente/);
});

test('approval commits the agreement and response together and preserves pending status on failure', async () => {
  for (const failing of [false, true]) {
    let requestStatus = 'PENDING';
    let signedAgreement;
    const modules = {
      'next/cache': { revalidatePath() {} },
      'next/navigation': { redirect: (path) => { throw new Error(path); } },
      '@/lib/authz': { requireAdmin: async () => ({ id: 'admin' }) },
      '@/lib/billing': {},
      '@/lib/billing-format': format,
      '@/lib/billing-requests': requests,
      '@/lib/flow': { getFlowEnvironment: () => 'sandbox' },
      '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
      './payment-filters': filters,
      '@/lib/prisma': { prisma: { $transaction: async (run) => {
        const original = requestStatus;
        try {
          return await run({
            billingRequest: {
              findFirst: async () => ({ userId: 'athlete', kind: 'SCHOLARSHIP' }),
              updateMany: async ({ data }) => { requestStatus = data.status; return { count: 1 }; },
            },
            billingAgreement: { create: async ({ data }) => { if (failing) throw new Error('unavailable'); signedAgreement = data; } },
            billingEvent: { create: async () => {} },
          });
        } catch (error) {
          requestStatus = original;
          throw error;
        }
      } } },
    };
    const { reviewBillingRequest } = await loadModule('../src/app/admin/pagos/actions.ts', modules);
    const form = new FormData();
    Object.entries({ requestId: 'requested', status: 'APPROVE_AGREEMENT', reply: 'Beca aprobada', agreementFrom: '2026-12-07', agreementAmount: '0' })
      .forEach(([key, value]) => form.set(key, value));
    await assert.rejects(reviewBillingRequest(form), failing ? /error=request-save/ : /saved=agreement/);
    assert.equal(requestStatus, failing ? 'PENDING' : 'RESOLVED');
    if (!failing) assert.equal(signedAgreement.amount, 0);
  }
});

test('manual settlement checks the selected athlete and retains the reference and cash date', async () => {
  let settlement;
  const { registerManualPayment } = await loadModule('../src/app/admin/pagos/actions.ts', {
    'next/cache': { revalidatePath() {} },
    'next/navigation': {},
    '@/lib/authz': { requireAdmin: async () => ({ id: 'admin' }) },
    '@/lib/billing': { settleAdminInvoice: async (...args) => { settlement = args; return true; } },
    '@/lib/billing-format': { billingToday: () => '2026-12-07' },
    '@/lib/billing-requests': requests,
    '@/lib/flow': { getFlowEnvironment: () => 'sandbox' },
    '@/lib/rate-limit': { consumeRateLimit: () => ({ allowed: true }) },
    './payment-filters': filters,
    '@/lib/prisma': { prisma: { billingInvoice: { findFirst: async ({ where }) =>
      where.environment === 'sandbox' && where.id === 'invoice' && where.subscription.userId === 'athlete' ? { id: 'invoice' } : null,
    } } },
  });
  const form = new FormData();
  Object.entries({ invoiceId: 'invoice', athleteId: 'wrong', kind: 'TRANSFER', amount: '60000',
    note: 'Pago de prueba', paymentDate: '2026-12-07', reference: 'Transferencia 15', acknowledge: 'on' })
    .forEach(([key, value]) => form.set(key, value));
  assert.equal((await registerManualPayment(null, form)).ok, false);
  assert.equal(settlement, undefined);
  form.set('athleteId', 'athlete');
  form.set('reference', '');
  assert.equal((await registerManualPayment(null, form)).ok, false);
  assert.equal(settlement, undefined);
  form.set('reference', 'Transferencia 15');
  assert.equal((await registerManualPayment(null, form)).ok, true);
  assert.equal(settlement[1], 'admin');
  assert.equal(settlement[2].amount, 60000);
  assert.equal(settlement[2].date.toISOString(), '2026-12-07T00:00:00.000Z');
  assert.match(settlement[2].note, /Transferencia 15/);
});
