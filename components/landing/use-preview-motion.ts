"use client";

import { type RefObject, useEffect, useState } from "react";

/** Only play a preview when enough of its content is in view to follow it. */
export function usePreviewMotion(ref: RefObject<HTMLElement | null>) {
  const [active, setActive] = useState(false);

  useEffect(() => {
    const preview = ref.current;
    if (!preview || !("IntersectionObserver" in window)) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce), (prefers-reduced-data: reduce)");
    let visible = false;
    function update() {
      setActive(visible && !document.hidden && !reduced.matches);
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.intersectionRatio >= 0.35;
      update();
    }, { threshold: 0.35 });
    observer.observe(preview);
    document.addEventListener("visibilitychange", update);
    reduced.addEventListener("change", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      reduced.removeEventListener("change", update);
    };
  }, [ref]);

  return active;
}
