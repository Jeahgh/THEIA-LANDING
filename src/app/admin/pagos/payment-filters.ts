import { paymentTabs, paymentsHref, type PaymentView } from './payment-navigation';

export { paymentTabs, paymentsHref } from './payment-navigation';

export function one(value: unknown) {
  return typeof value === 'string' ? value : '';
}

export function pageIndex(value: unknown) {
  return Math.min(10000, Math.max(1, Number.parseInt(one(value), 10) || 1));
}

export function athleteFilters(query: Record<string, unknown>) {
  const sort = query.sort === 'amount' || query.sort === 'due' ? query.sort : 'name';
  return {
    q: one(query.q).trim().slice(0, 120),
    sort,
    direction: query.direction === 'desc' ? 'desc' : 'asc',
  };
}

export function athleteBillingHref(id: string, from = paymentsHref('atletas'), page = 1, contract = '') {
  const url = new URL(paymentsReturn(from), 'https://theia.invalid');
  url.searchParams.set('athlete', id);
  if (page > 1) url.searchParams.set('historyPage', String(page));
  else url.searchParams.delete('historyPage');
  if (contract) url.searchParams.set('contract', contract);
  else url.searchParams.delete('contract');
  return url.pathname + '?' + url.searchParams;
}

export function athleteSelection(query: Record<string, unknown>) {
  const id = one(query.athlete);
  const contract = one(query.contract);
  const validId = /^[a-z0-9_-]{1,100}$/i;
  if (!validId.test(id) || (contract && !validId.test(contract))) return null;
  return { id, contract, page: pageIndex(query.historyPage), error: one(query.error), saved: one(query.saved) };
}

export function reportDate(value: unknown) {
  const raw = one(value);
  if (!/^[2-9]\d{3}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(raw + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === raw ? date : null;
}

export function adminPaymentReturn(form: FormData, view: PaymentView) {
  const origin = one(form.get('returnTo'));
  if (origin.length <= 3000 && /^\/admin\/pagos\/atletas\/[a-z0-9_-]{1,100}(?:\?|$)/i.test(origin)) {
    const url = new URL(origin, 'https://theia.invalid');
    url.searchParams.delete('saved');
    url.searchParams.delete('error');
    return url.pathname + '?' + url.searchParams;
  }
  return paymentsReturn(origin, view);
}

export function paymentsReturn(origin: string, view: PaymentView = 'atletas') {
  if (origin === '/admin/pagos/bajas' || (origin.startsWith('/admin/pagos/bajas?') && origin.length <= 1500)) {
    const url = new URL(origin, 'https://theia.invalid');
    url.searchParams.delete('saved');
    url.searchParams.delete('error');
    return url.pathname + '?' + url.searchParams;
  }
  if (!origin.startsWith('/admin/pagos?') || origin.length > 1500) return paymentsHref(view);
  const query = new URLSearchParams(origin.slice('/admin/pagos?'.length));
  if (!paymentTabs.some((tab) => tab.id === query.get('vista'))) return paymentsHref(view);
  query.delete('saved');
  query.delete('error');
  return '/admin/pagos?' + query;
}
