"use client";

import { useEffect, useRef } from "react";

// The guide remains readable during loading, on slow networks and without JS.
export function GuideMotion() {
  const marker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = marker.current;
    const guide = bar?.closest("main");
    if (!guide || !bar || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let cancelled = false;
    let dispose: (() => void) | undefined;
    const start = () => {
      void Promise.all([import("gsap"), import("gsap/ScrollTrigger")]).then(([{ gsap }, { ScrollTrigger }]) => {
        if (cancelled) return;
        gsap.registerPlugin(ScrollTrigger);
        const motion = gsap.matchMedia();
        motion.add("(prefers-reduced-motion: no-preference)", () => {
          gsap.fromTo(bar, { scaleX: 0 }, {
            scaleX: 1, ease: "none", scrollTrigger: { trigger: guide, start: "top top", end: "bottom bottom", scrub: true },
          });
          gsap.to(guide.querySelector("header"), {
            backgroundPosition: "95% 50%", ease: "none",
            scrollTrigger: { trigger: guide, start: "top top", end: "top -45%", scrub: .35 },
          });
          guide.querySelectorAll("section h2 svg").forEach(icon => {
            gsap.from(icon, { rotate: -18, scale: .8, duration: .45, ease: "power2.out",
              scrollTrigger: { trigger: icon, start: "top 88%", once: true } });
          });
        }, guide);
        dispose = () => motion.revert();
      }).catch(() => { /* Optional animation should never interrupt navigation. */ });
    };
    window.addEventListener("scroll", start, { passive: true, once: true });
    if (window.scrollY > 0) { window.removeEventListener("scroll", start); start(); }
    return () => {
      cancelled = true;
      window.removeEventListener("scroll", start);
      dispose?.();
    };
  }, []);
  return <div ref={marker} className="pv-reading-progress" aria-hidden="true" />;
}
