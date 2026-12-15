'use client';

import { useEffect, useRef, type CSSProperties, type PointerEvent, type ReactNode } from 'react';

const pixelsPerSecond = 46;

export default function TestimonialMarquee({ children, count }: { children: ReactNode; count: number }) {
  const viewport = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const period = useRef(0);
  const offset = useRef(0);
  const drag = useRef<{ id: number; x: number } | null>(null);

  function moveBy(distance: number) {
    const width = period.current;
    if (!width || !track.current) return;

    offset.current = ((offset.current - distance) % width + width) % width;
    track.current.style.transform = `translate3d(${-offset.current}px, 0, 0)`;
  }

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let visible = false;
    let frame = 0;
    let previousTime: number | undefined;

    function animate(time: number) {
      if (previousTime !== undefined && !drag.current) {
        moveBy((Math.min(time - previousTime, 50) / 1000) * pixelsPerSecond);
      }
      previousTime = time;
      frame = requestAnimationFrame(animate);
    }

    function updatePlayback() {
      cancelAnimationFrame(frame);
      previousTime = undefined;
      if (visible && !motion.matches && !document.hidden) {
        frame = requestAnimationFrame(animate);
      }
    }

    const visibility = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      updatePlayback();
    });
    const resize = new ResizeObserver(([entry]) => {
      period.current = entry.target.getBoundingClientRect().width;
      moveBy(0);
    });

    visibility.observe(element);
    if (group.current) resize.observe(group.current);
    motion.addEventListener('change', updatePlayback);
    document.addEventListener('visibilitychange', updatePlayback);

    return () => {
      cancelAnimationFrame(frame);
      visibility.disconnect();
      resize.disconnect();
      motion.removeEventListener('change', updatePlayback);
      document.removeEventListener('visibilitychange', updatePlayback);
    };
  }, []);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;

    drag.current = { id: event.pointerId, x: event.clientX };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;

    moveBy(event.clientX - drag.current.x);
    drag.current.x = event.clientX;
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id === event.pointerId) drag.current = null;
  }

  return (
    <div
      ref={viewport}
      role="region"
      aria-label="Testimonios de atletas"
      tabIndex={0}
      style={{ '--testimonial-count': count } as CSSProperties}
      className="testimonial-marquee -mx-4 cursor-grab select-none overflow-hidden py-4 active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-brand-blue-light sm:-mx-6 lg:-mx-8"
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onDragStart={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;

        event.preventDefault();
        moveBy(event.key === 'ArrowLeft' ? 160 : -160);
      }}
    >
      <div ref={track} className="flex w-max will-change-transform">
        <div ref={group} className="testimonial-marquee-group">{children}</div>
        <div className="testimonial-marquee-group" aria-hidden="true" inert>{children}</div>
      </div>
    </div>
  );
}
