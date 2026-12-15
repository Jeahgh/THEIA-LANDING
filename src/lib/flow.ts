import { createHmac } from 'node:crypto';

export type FlowEnvironment = 'sandbox' | 'production';
const quickTunnelHost = /^(?:https:\/\/)?([a-z0-9-]+\.trycloudflare\.com)\/?$/i;

export class BillingError extends Error {}

export class FlowCallbackUnavailableError extends BillingError {
  constructor() {
    super('No se pudo verificar el retorno seguro de Flow.');
  }
}

export class FlowApiError extends BillingError {
  readonly status: number;
  readonly providerCode?: number;

  constructor(status: number, providerCode?: number) {
    super('Flow no pudo completar la operación.');
    this.status = status;
    this.providerCode = providerCode;
  }
}

export function getFlowEnvironment(): FlowEnvironment {
  const environment = process.env.FLOW_ENVIRONMENT ?? 'sandbox';
  if (environment !== 'sandbox' && environment !== 'production') {
    throw new BillingError('Revisa FLOW_ENVIRONMENT en la configuración del servidor.');
  }
  return environment;
}

export function getFlowConfiguration() {
  const environment = getFlowEnvironment();
  const apiKey = process.env.FLOW_API_KEY?.trim();
  const secretKey = process.env.FLOW_SECRET_KEY?.trim();
  const configuredOrigin = process.env.FLOW_PUBLIC_URL?.trim() ||
    (environment === 'production' ? process.env.AUTH_URL?.trim() : '');
  const discoverTunnel = environment === 'sandbox' && process.env.NODE_ENV === 'development' &&
    process.env.FLOW_SANDBOX_TUNNEL_DISCOVERY === '1' && (!configuredOrigin || quickTunnelHost.test(configuredOrigin));
  let publicUrl: string | null = null;
  try {
    if (!discoverTunnel) {
      const url = new URL(configuredOrigin ?? '');
      if (url.protocol !== 'https:' || url.username || url.password ||
          url.pathname !== '/' || url.search || url.hash ||
          /^(localhost|127\.|0\.|10\.|192\.168\.|\[)/.test(url.hostname) ||
          (environment === 'production' && /(?:^|\.)trycloudflare\.com\.?$/.test(url.hostname))) {
        throw new Error();
      }
      publicUrl = url.origin;
    }
  } catch {
    throw new BillingError('Configura FLOW_PUBLIC_URL con la dirección HTTPS pública de Theia o de tu túnel local.');
  }
  if (!apiKey || !secretKey) {
    throw new BillingError('Faltan FLOW_API_KEY y FLOW_SECRET_KEY en el servidor.');
  }
  return {
    environment,
    apiKey,
    secretKey,
    publicUrl,
    apiUrl: environment === 'sandbox' ? 'https://sandbox.flow.cl/api/' : 'https://www.flow.cl/api/',
  };
}

export async function getFlowCallbackOrigin(configuration = getFlowConfiguration()) {
  if (configuration.publicUrl !== null) return configuration.publicUrl;

  try {
    const response = await fetch('http://flow-tunnel:20241/quicktunnel', {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { hostname } = await response.json();
    const host = typeof hostname === 'string' ? quickTunnelHost.exec(hostname)?.[1] : null;
    if (!host) {
      throw new Error('El túnel todavía no tiene un dominio válido');
    }
    return 'https://' + host;
  } catch (error) {
    console.warn('[flow] No se pudo obtener el dominio del túnel local.', { reason: error instanceof Error ? error.message : 'unknown' });
    throw new FlowCallbackUnavailableError();
  }
}

const callbackHeader = 'X-Theia-Flow-Callback';
const probeId = 'flowcallbackprobe';
const callbackPaths = {
  card: ['/api/payments/flow/' + probeId + '/card'],
  checkout: ['/api/payments/flow/checkout/' + probeId + '/confirm', '/api/payments/flow/checkout/' + probeId + '/return'],
  renewal: ['/api/payments/flow/' + probeId + '/confirm'],
};

export function flowCallbackProbe() {
  return new Response(null, { status: 204, headers: { [callbackHeader]: '1', 'Cache-Control': 'no-store' } });
}

export async function assertFlowCallbacksReachable(origin: string, kind: keyof typeof callbackPaths) {
  try {
    await Promise.all(callbackPaths[kind].map(async (path) => {
      const response = await fetch(origin + path, {
        method: 'HEAD', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      if (response.status !== 204 || response.headers.get(callbackHeader) !== '1') {
        throw new Error(`${path} respondió HTTP ${response.status} sin la confirmación esperada`);
      }
    }));
  } catch (error) {
    console.warn('[flow] No se pudo verificar el retorno público.', { origin, kind, reason: error instanceof Error ? error.message : 'unknown' });
    throw new FlowCallbackUnavailableError();
  }
}

export function isFlowConfigured() {
  try {
    getFlowConfiguration();
    return true;
  } catch {
    return false;
  }
}

export function isAnnualBillingEnabled() {
  return getFlowEnvironment() === 'sandbox' || process.env.FLOW_ANNUAL_BILLING_ENABLED === 'true';
}

export function catalogueAnnualPrice(plan: { price: number; annualPrice: number | null }) {
  if (!isAnnualBillingEnabled()) return null;
  if (plan.annualPrice !== null) return plan.annualPrice;
  const testPrice = plan.price * 12;
  return getFlowEnvironment() === 'sandbox' && testPrice <= 2_147_483_647 ? testPrice : null;
}

export function canEnrollAutoRenew() {
  return getFlowEnvironment() === 'sandbox' || process.env.FLOW_AUTO_RENEW_ENABLED === 'true';
}

export function signFlowParameters(parameters: Record<string, string>, secret: string) {
  const message = Object.keys(parameters).sort().map((key) => key + parameters[key]).join('');
  return createHmac('sha256', secret).update(message).digest('hex');
}

export async function flowRequest<T>(
  path: string,
  parameters: Record<string, string | number> = {},
  method: 'GET' | 'POST' = 'GET',
): Promise<T> {
  const configuration = getFlowConfiguration();
  const values: Record<string, string> = { apiKey: configuration.apiKey };
  for (const [key, value] of Object.entries(parameters)) values[key] = String(value);
  values.s = signFlowParameters(values, configuration.secretKey);
  const body = new URLSearchParams(values);
  const url = new URL(path, configuration.apiUrl);
  if (url.origin !== new URL(configuration.apiUrl).origin || !url.pathname.startsWith('/api/')) {
    throw new BillingError('La operación de Flow no es válida.');
  }
  if (method === 'GET') url.search = body.toString();

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : undefined,
      body: method === 'POST' ? body.toString() : undefined,
      signal: AbortSignal.timeout(path === 'payment/create' ? 30_000 : 15_000),
      redirect: 'error',
      cache: 'no-store',
    });
  } catch {
    throw new BillingError('Flow no respondió. Usa Actualizar estado para comprobar la operación antes de repetirla.');
  }
  if (!response.ok) {
    const error = await response.json().catch(() => null) as { code?: number } | null;
    throw new FlowApiError(response.status, Number.isInteger(error?.code) ? error?.code : undefined);
  }
  try {
    const data = await response.json();
    if (!data || typeof data !== 'object') throw new Error();
    return data as T;
  } catch {
    throw new BillingError('Flow devolvió una respuesta inválida.');
  }
}

export function safeFlowCheckout(value: string) {
  const url = new URL(value);
  const environment = getFlowEnvironment();
  const allowedHost = environment === 'sandbox' ? 'sandbox.flow.cl' : 'www.flow.cl';
  if (url.protocol !== 'https:' || url.hostname !== allowedHost || url.username || url.password ||
      url.port || url.hash) {
    throw new BillingError('El enlace de pago no pertenece al entorno de Flow seleccionado.');
  }
  return url.toString();
}

export type FlowPayment = {
  flowOrder: number;
  commerceOrder: string;
  status: number;
  currency: string;
  amount: number;
  requestDate?: string;
  pending_info?: { media?: string; date?: string } | null;
  paymentData?: {
    date?: string;
    amount?: number;
    currency?: string;
    media?: string;
    fee?: number;
    balance?: number;
  };
};

export type FlowInvoice = {
  id: number;
  subscriptionId: string;
  customerId: string;
  subject: string;
  currency: string;
  amount: number;
  period_start: string;
  period_end: string;
  due_date: string;
  status: number;
  payment?: FlowPayment | null;
  outsidePayment?: { date: string; comment?: string } | null;
  paymentLink?: string;
};

export type FlowSubscription = {
  subscriptionId: string;
  external_subscription_id?: string | null;
  subscription_start?: string | null;
  customerId: string;
  planId: string;
  status: number;
  cancel_at_period_end: number;
  period_start: string;
  period_end: string;
  new_plan_scheduled_change_date?: string | null;
  invoices: FlowInvoice[];
};

export type FlowCustomer = {
  customerId: string;
  externalId: string;
  pay_mode?: 'manual' | 'auto';
  creditCardType?: string;
  last4CardDigits?: string;
};

export type FlowPlan = { planId: string; amount: number; currency: string; name: string; interval: number; interval_count: number };

export type FlowList<T> = { data: T[]; hasMore: number };

export async function findFlowItem<T>(
  path: string,
  parameters: Record<string, string | number>,
  matches: (item: T) => boolean,
) {
  // Flow pagina las búsquedas. Recorrerlas permite recuperar una creación
  // cuya respuesta se perdió, antes de intentar crear otra suscripción.
  const deadline = Date.now() + 60_000;
  for (let start = 0; start < 1_000; start += 100) {
    if (Date.now() > deadline) throw new BillingError('Flow tardó demasiado en recuperar la operación. Actualiza su estado antes de continuar.');
    const page = await flowRequest<FlowList<T>>(path, { ...parameters, start, limit: 100 });
    if (!Array.isArray(page.data)) throw new BillingError('Flow devolvió un listado inválido.');
    const item = page.data.find(matches);
    if (item) return item;
    if (!page.hasMore) return null;
  }
  throw new BillingError('Revisa la operación en Flow antes de continuar.');
}
