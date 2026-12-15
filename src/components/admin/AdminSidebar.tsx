'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const adminLinks = [
  { href: '/admin/planes', label: 'Planes' },
  { href: '/admin/pagos', label: 'Pagos y mensualidades' },
  { href: '/admin/equipo', label: 'Equipo Theia' },
  { href: '/admin/testimonios', label: 'Atletas' },
  { href: '/admin/noticias', label: 'Noticias' },
  { href: '/admin/competencias', label: 'Competencias' },
  { href: '/admin/usuarios', label: 'Usuarios y roles' },
];

export default function AdminSidebar({ email, billingOnly = false }: { email?: string | null; billingOnly?: boolean }) {
  const pathname = usePathname();
  const links = billingOnly ? adminLinks.filter(({ href }) => href === '/admin/pagos') : adminLinks;

  return (
    <aside className="flex shrink-0 border-b border-white/10 bg-gradient-to-r from-brand-navy via-[#06111f] to-brand-navy text-white lg:min-h-[calc(100vh-5rem)] lg:w-60 lg:flex-col lg:border-b-0 lg:border-r lg:bg-gradient-to-b">
      <div className="flex w-full flex-col px-4 py-4 lg:px-4 lg:py-8">
        <div className="mb-4 lg:mb-7">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-white/50">{billingOnly ? 'Theia' : 'Admin Theia'}</p>
          <p className="mt-1 text-xl font-bold text-white lg:mt-2">Centro de gestión</p>
        </div>

        <nav aria-label="Secciones de gestión" className="flex min-w-0 gap-2 overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:grid lg:overflow-visible lg:pb-0">
          {links.map((link) => {
            const isActive = pathname === link.href || (link.href !== '/admin' && pathname.startsWith(`${link.href}/`));

            return (
              <Link
                key={link.href}
                href={link.href}
                aria-current={isActive ? 'page' : undefined}
                className={`shrink-0 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors lg:py-3 lg:font-medium ${
                  isActive
                    ? 'bg-white/20 text-white'
                    : 'text-white/75 hover:bg-white/10 hover:text-white'
                }`}
              >
                {link.label}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="mt-auto hidden border-t border-white/10 px-4 py-5 text-xs text-white/50 lg:block">
        <p className="truncate">{email}</p>
      </div>
    </aside>
  );
}
