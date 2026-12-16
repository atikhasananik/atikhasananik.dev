"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import Lenis from "lenis";
import { useReducedMotion } from "framer-motion";

/**
 * Lenis smooth scrolling. It keeps the real window scroll position, so the
 * navbar listener, Framer `useScroll` effects and every `whileInView` reveal
 * keep working — only the wheel input is interpolated.
 *
 * Reduced-motion users never get an instance; scrolling stays native.
 */
let lenis: Lenis | null = null;

export const stopSmoothScroll = () => {
  lenis?.stop();
};

export const startSmoothScroll = () => {
  lenis?.start();
};

export const scrollToTop = (immediate = false) => {
  if (lenis) {
    lenis.scrollTo(0, { immediate });
    return;
  }

  window.scrollTo({ top: 0, behavior: immediate ? "auto" : "smooth" });
};

const SmoothScroll = () => {
  const reduceMotion = useReducedMotion();
  const pathname = usePathname();

  useEffect(() => {
    if (reduceMotion) return;

    const instance = new Lenis({
      duration: 1.2,
      smoothWheel: true,
      syncTouch: false,
      autoRaf: true,
    });

    lenis = instance;

    return () => {
      instance.destroy();
      if (lenis === instance) lenis = null;
    };
  }, [reduceMotion]);

  // Route changes must reset both Lenis and the native scroll position,
  // otherwise Lenis keeps animating toward the previous page's target.
  useEffect(() => {
    if (lenis) {
      lenis.scrollTo(0, { immediate: true });
    } else {
      window.scrollTo(0, 0);
    }
  }, [pathname]);

  return null;
};

export default SmoothScroll;
