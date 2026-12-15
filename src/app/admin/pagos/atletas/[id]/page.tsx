import { notFound, redirect } from 'next/navigation';
import { requireBillingManager } from '@/lib/authz';
import { athleteBillingHref, one, pageIndex } from '../../payment-filters';

export default async function AthleteBillingPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!/^[a-z0-9_-]{1,100}$/i.test(id)) notFound();
  const contract = one(query.contract);
  if (contract && !/^[a-z0-9_-]{1,100}$/i.test(contract)) notFound();
  const destination = athleteBillingHref(id, one(query.from), pageIndex(query.page), contract);
  await requireBillingManager(destination);
  const feedback = new URLSearchParams();
  for (const key of ['error', 'saved']) {
    const value = one(query[key]);
    if (value) feedback.set(key, value);
  }
  redirect(feedback.size ? destination + '&' + feedback : destination);
}
