"use client";

import { useLayoutEffect, useRef, useState } from "react";

/** Keep an already visible A through the end of its current CSS iteration. */
export function useLoadingCycle(pending: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(pending);
  if (pending && !visible) setVisible(true);

  useLayoutEffect(() => {
    if (pending || !visible) return;
    const layer = ref.current;
    const mark = layer?.querySelector("svg");
    const animations = mark?.getAnimations?.({ subtree: true }) ?? [];
    const clock = animations[0]?.effect?.getComputedTiming();
    const done = () => setVisible(false);

    // No motion, a hidden tab, or a response before the reveal delay.
    if (!layer || !mark || !clock || document.hidden || !layer.getClientRects().length ||
        getComputedStyle(layer).visibility === "hidden") {
      done();
      return;
    }

    // All folds share one timeline. Hold the seam while the backdrop fades.
    let fade: Animation | undefined;
    const finishLoop = (event: AnimationEvent) => {
      if (fade) return;
      // A busy frame can deliver the event a few pixels into the next fold.
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = (clock.delay ?? 0) + event.elapsedTime * 1000;
      }
      fade = layer.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 140, easing: "ease-out", fill: "forwards",
      });
      fade.onfinish = done;
    };
    mark.addEventListener("animationiteration", finishLoop, { once: true });
    mark.addEventListener("animationcancel", done);
    document.addEventListener("visibilitychange", done);
    // A paused or externally disabled timeline must never leave the UI covered.
    const fallback = window.setTimeout(done, Number(clock.duration) + 300);
    return () => {
      window.clearTimeout(fallback);
      document.removeEventListener("visibilitychange", done);
      mark.removeEventListener("animationiteration", finishLoop);
      mark.removeEventListener("animationcancel", done);
      if (fade) {
        fade.onfinish = null;
        fade.cancel();
        // Only resume if a new wait interrupted the fade. Playing a detached
        // CSS animation would keep its infinite timeline alive off-screen.
        if (layer.isConnected) animations.forEach(animation => animation.play());
      }
    };
  }, [pending, visible]);

  return { ref, visible };
}
