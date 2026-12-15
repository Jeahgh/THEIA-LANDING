import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import JsonLd from '@/components/seo/JsonLd';
import NewsResultsTable from '@/components/noticias/NewsResultsTable';
import NewsImageCarousel from '@/components/noticias/NewsImageCarousel';
import { formatNewsDate, getNewsCategory } from '@/components/home/NewsCards';
import { getAllPublishedNews, getPinnedPublishedNews, getPublishedNewsPost } from '@/lib/news';
import { getNewsImages } from '@/lib/news-images';
import {
  DEFAULT_OG_IMAGE,
  PRIVATE_ROBOTS,
  SITE_LOCALE,
  SITE_NAME,
  SITE_URL,
  absoluteUrl,
} from '@/lib/seo';

export const dynamic = 'force-dynamic';

type NewsPageProps = {
  params: Promise<{ id: string }>;
};

const getDescription = (text: string) =>
  text.length > 158 ? `${text.slice(0, 155).trimEnd()}...` : text;

export async function generateMetadata({ params }: NewsPageProps): Promise<Metadata> {
  const { id } = await params;
  const article = await getPublishedNewsPost(id);

  if (!article) {
    return {
      title: 'Noticia no encontrada',
      robots: PRIVATE_ROBOTS,
    };
  }

  const path = `/noticias/${article.id}`;
  const description = getDescription(article.excerpt);
  const image = article.imageUrl ?? DEFAULT_OG_IMAGE;

  return {
    title: article.title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: 'article',
      title: `Theia - ${article.title}`,
      description,
      url: path,
      siteName: SITE_NAME,
      locale: SITE_LOCALE,
      publishedTime: article.date,
      modifiedTime: article.updatedAt,
      images: [{ url: image, alt: article.title }],
    },
    twitter: {
      card: 'summary_large_image',
      title: `Theia - ${article.title}`,
      description,
      images: [image],
    },
  };
}

export default async function NoticiaPage({ params }: NewsPageProps) {
  const { id } = await params;
  const article = await getPublishedNewsPost(id);

  if (!article) notFound();

  const category = getNewsCategory(article.category);
  const articlePath = `/noticias/${article.id}`;
  const image = article.imageUrl ?? DEFAULT_OG_IMAGE;
  const images = getNewsImages(article);
  const otherFeatured = (await getPinnedPublishedNews()).filter((post) => post.id !== id);
  const recent = otherFeatured.length < 3 ? await getAllPublishedNews() : [];
  const featured = [...otherFeatured, ...recent.filter((post) =>
    post.id !== id && !otherFeatured.some((pinned) => pinned.id === post.id),
  )].slice(0, 3);
  const articleStructuredData = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    '@id': `${absoluteUrl(articlePath)}#article`,
    mainEntityOfPage: absoluteUrl(articlePath),
    headline: article.title,
    description: article.excerpt,
    image: absoluteUrl(image),
    datePublished: article.date,
    dateModified: article.updatedAt ?? article.date,
    inLanguage: 'es-CL',
    author: {
      '@type': 'SportsOrganization',
      '@id': `${SITE_URL}/#organization`,
      name: SITE_NAME,
    },
    publisher: {
      '@id': `${SITE_URL}/#organization`,
    },
  };
  const breadcrumbStructuredData = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Inicio', item: absoluteUrl('/') },
      { '@type': 'ListItem', position: 2, name: 'Noticias', item: absoluteUrl('/noticias') },
      { '@type': 'ListItem', position: 3, name: article.title, item: absoluteUrl(articlePath) },
    ],
  };

  return (
    <article className="theia-light-section min-h-screen px-4 pb-16 pt-24 sm:px-6 sm:pt-28 lg:px-8 lg:pt-32">
      <JsonLd data={[articleStructuredData, breadcrumbStructuredData]} />
      <div className="content-shell">
        <header className="mx-auto mb-8 max-w-4xl text-center sm:mb-10">
          <h1 className="break-words font-display text-3xl font-bold leading-tight text-brand-navy sm:text-5xl">{article.title}</h1>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-3 font-sans">
            <span className={`rounded-full px-3 py-1 text-xs font-semibold ${category.className}`}>{category.label}</span>
            <time dateTime={article.date} className="text-sm text-text-secondary">{formatNewsDate(article.date)}</time>
          </div>
        </header>

        <div className={featured.length ? 'grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_21rem]' : 'mx-auto max-w-4xl'}>
          <div className="min-w-0">
            <NewsImageCarousel images={images.length ? images : [image]} title={article.title} />
            <p className="whitespace-pre-line break-words font-sans text-base leading-8 text-text-secondary sm:text-lg">{article.excerpt}</p>
            <NewsResultsTable title={article.title} results={article.results ?? []} />
          </div>

          {featured.length > 0 && (
            <aside aria-labelledby="noticias-destacadas">
              <h2 id="noticias-destacadas" className="font-display text-xl font-bold text-brand-navy">Noticias destacadas</h2>
              <ul className="mt-3 divide-y divide-slate-300/70 border-y border-slate-300/70">
                {featured.map((post) => (
                  <li key={post.id}>
                    <Link href={`/noticias/${post.id}`} className="flex items-center gap-3 px-2 py-4 transition-colors hover:bg-slate-900/5 focus-visible:bg-slate-900/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-slate-600">
                      <div className="relative h-16 w-20 shrink-0 overflow-hidden rounded-lg bg-bg-section">
                        <Image src={post.imageUrl ?? DEFAULT_OG_IMAGE} alt="" fill sizes="80px" className="object-cover" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="break-words font-sans text-base font-extrabold leading-snug tracking-normal text-brand-navy">{post.title}</h3>
                        <time dateTime={post.date} className="mt-1 block text-xs text-text-secondary">{formatNewsDate(post.date)}</time>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </aside>
          )}
        </div>

        <div className="mt-10 text-center">
          <Link href="/noticias" className="font-semibold text-brand-blue hover:text-brand-blue-vivid">
            Ver todas las noticias
          </Link>
        </div>
      </div>
    </article>
  );
}

