import { createHmac } from 'node:crypto';

export type FlowEnvironment = 'sandbox' | 'production';

export class BillingError extends Error {}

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
  let publicUrl: URL;
  try {
    publicUrl = new URL(process.env.FLOW_PUBLIC_URL ?? '');
    if (publicUrl.protocol !== 'https:' || publicUrl.username || publicUrl.password ||
        publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash ||
        /^(localhost|127\.|0\.|10\.|192\.168\.|\[)/.test(publicUrl.hostname)) {
      throw new Error();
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
    publicUrl: publicUrl.origin,
    apiUrl: environment === 'sandbox' ? 'https://sandbox.flow.cl/api/' : 'https://www.flow.cl/api/',
  };
}

export function isFlowConfigured() {
  try {
    getFlowConfiguration();
    return true;
  } catch {
    return false;
  }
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
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
      cache: 'no-store',
    });
  } catch {
    throw new BillingError('Flow no respondió. Usa Actualizar estado para comprobar la operación antes de repetirla.');
  }
  if (!response.ok) {
    throw new BillingError('Flow no pudo completar la operación. Revisa las credenciales y los servicios habilitados en tu cuenta de Flow.');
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
  paymentLink?: string;
};

export type FlowSubscription = {
  subscriptionId: string;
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
  creditCardType?: string;
  last4CardDigits?: string;
};

export type FlowPlan = { planId: string; amount: number; currency: string; name: string };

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
