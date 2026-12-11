export const paymentTabs = [
  { id: 'atletas', label: 'Atletas' },
  { id: 'solicitudes', label: 'Solicitudes' },
] as const;

export type PaymentView = typeof paymentTabs[number]['id'];

export function paymentsHref(view: PaymentView, filters: Record<string, string | number | undefined> = {}) {
  const params = new URLSearchParams({ vista: view });
  for (const [key, value] of Object.entries(filters)) {
    if (value && (key !== 'page' || Number(value) > 1)) params.set(key, String(value));
  }
  return '/admin/pagos?' + params;
}
