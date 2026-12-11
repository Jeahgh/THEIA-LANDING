import Link from 'next/link';
import { paymentTabs, paymentsHref } from './payment-navigation';

export function PaymentHeader({ view, pendingRequests = 0, reload = false, showRequests = true }: {
  view: string | null;
  pendingRequests?: number;
  reload?: boolean;
  showRequests?: boolean;
}) {
  const activeView = paymentTabs.find(({ id }) => id === view)?.id ?? 'atletas';
  const TabLink = reload ? 'a' : Link;

  return <header className="text-center">
    <h1 className="mt-2 text-2xl font-bold text-slate-900 sm:text-4xl">Pagos y mensualidades</h1>
    <nav aria-label="Vistas de pagos" className="mt-4 flex flex-wrap justify-center gap-x-5 sm:gap-x-8">
      {paymentTabs.filter((tab) => showRequests || tab.id === 'atletas').map((tab) => <TabLink key={tab.id} href={paymentsHref(tab.id)} aria-current={activeView === tab.id ? 'page' : undefined}
        className="relative inline-flex min-h-11 items-center gap-1 border-b-2 border-transparent px-1 text-sm font-semibold text-text-secondary hover:text-brand-blue aria-[current=page]:border-brand-blue aria-[current=page]:text-brand-blue">
        {tab.label}{tab.id === 'solicitudes' && pendingRequests > 0 && <span className="inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-brand-blue px-1 text-xs font-bold text-white">
          {pendingRequests}<span className="sr-only"> {pendingRequests === 1 ? 'solicitud pendiente' : 'solicitudes pendientes'}</span>
        </span>}
      </TabLink>)}
    </nav>
  </header>;
}
