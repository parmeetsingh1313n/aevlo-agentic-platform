"use client";

import { useTheme } from "next-themes";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import styles from "./lake-scene.module.css";

// CSS supplies the correct scene on first paint. Only animate explicit theme changes.
// The shared theme provider disables CSS transitions during the color switch.
export function NightSky({ children }: { children: ReactNode }) {
  const { resolvedTheme } = useTheme();
  const previous = useRef(resolvedTheme);
  const fade = useRef<Animation | undefined>(undefined);
  const layer = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = resolvedTheme;
    if (!from || from === resolvedTheme) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      fade.current?.cancel();
      return;
    }
    if (fade.current?.playState === "running") {
      fade.current.reverse();
      return;
    }

    fade.current = layer.current?.animate(
      { opacity: resolvedTheme === "dark" ? [0, 1] : [1, 0] },
      { duration: 850, easing: "ease-in-out" },
    );
  }, [resolvedTheme]);

  return <div ref={layer} className={styles.night}>{children}</div>;
}
