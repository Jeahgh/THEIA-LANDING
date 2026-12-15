import Image from 'next/image';
import SectionTitle from '@/components/ui/SectionTitle';

const sponsors = [
  { name: 'Tecnoinver', href: 'https://www.tecnoinver.cl/', logo: 'tecnoinver.png' },
  { name: 'ZONA', href: 'https://entraenlazona.com/', logo: 'zona.png' },
  { name: 'Cycling Store', href: 'https://www.cyclingstore.cl/', logo: 'cycling-store.png' },
];

export default function Sponsors() {
  return (
    <section id="patrocinadores" className="section-padding bg-linear-to-l from-bg-cream via-bg-warm to-brand-blue-pale">
      <div className="content-shell">
        <SectionTitle title="Nuestros patrocinadores" />
        <ul className="mx-auto grid max-w-5xl grid-cols-1 gap-4 sm:grid-cols-3 lg:gap-6">
          {sponsors.map(({ name, href, logo }) => (
            <li key={name} className="mx-auto w-full max-w-sm">
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-24 items-center justify-center p-4 transition-opacity hover:opacity-75 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-slate-600 sm:min-h-28"
              >
                <div className="relative h-16 w-full max-w-56">
                  <Image src={`/images/patrocinadores/${logo}`} alt={name} fill sizes="(min-width: 640px) and (max-width: 900px) 25vw, 224px" className="object-contain" />
                </div>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
