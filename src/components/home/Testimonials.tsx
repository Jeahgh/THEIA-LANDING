import Image from 'next/image';
import { getActiveTestimonials } from '@/lib/testimonials';
import SectionTitle from '@/components/ui/SectionTitle';
import EmptyState from '@/components/ui/EmptyState';
import TestimonialMarquee from './TestimonialMarquee';

export default async function Testimonials() {
  const testimonials = await getActiveTestimonials();
  const cards = testimonials.map((testimonial) => (
    <article key={testimonial.id} className="flex w-full max-w-80 shrink-0 flex-col items-center text-center sm:max-w-[400px]">
      <div className="relative mx-auto mb-7 flex h-28 w-28 items-center justify-center overflow-hidden rounded-full bg-white text-2xl font-bold text-brand-blue ring-4 ring-white/15 sm:h-32 sm:w-32">
        {testimonial.imageUrl ? (
          <Image src={testimonial.imageUrl} alt={testimonial.name} fill className="object-cover" sizes="128px" />
        ) : (
          testimonial.name.charAt(0)
        )}
      </div>
      <blockquote className="text-lg leading-relaxed text-white/90 sm:text-xl">&ldquo;{testimonial.quote}&rdquo;</blockquote>
      <p className="mt-6 text-lg font-semibold text-brand-blue-light">{testimonial.name}</p>
    </article>
  ));

  return (
    <section id="testimonials" className="section-padding theia-night-section">
      <div className="content-shell">
        <SectionTitle title="Lo que dicen nuestros atletas" dark />

        {cards.length > 1 ? (
          <TestimonialMarquee count={cards.length}>{cards}</TestimonialMarquee>
        ) : cards.length === 1 ? (
          <div className="flex justify-center py-4">{cards}</div>
        ) : (
          <EmptyState tone="dark">No hay testimonios de atletas por el momento.</EmptyState>
        )}
      </div>
    </section>
  );
}
