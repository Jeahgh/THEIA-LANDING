import Link from 'next/link';

export default function ProfileNavigation({ active }: { active: 'personal' | 'billing' }) {
  return (
    <nav aria-label="Mi perfil" className="mx-auto mb-9 flex w-fit max-w-full gap-1 rounded-xl border border-border-subtle bg-white p-1.5 shadow-sm">
      {[
        { href: '/perfil', label: 'Datos personales', key: 'personal' },
        { href: '/perfil/mensualidades', label: 'Mis mensualidades', key: 'billing' },
      ].map((item) => (
        <Link key={item.key} href={item.href} aria-current={active === item.key ? 'page' : undefined}
          className={'rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors sm:px-6 ' +
            (active === item.key ? 'bg-brand-navy text-white' : 'text-text-secondary hover:bg-brand-blue-pale hover:text-brand-blue')}>
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
