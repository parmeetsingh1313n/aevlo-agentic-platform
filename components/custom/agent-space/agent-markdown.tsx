"use client";

import { memo, useLayoutEffect, useRef } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { agentWordInterval, rehypeAgentWords } from "@/lib/agent-markdown";
import styles from "./agent-markdown.module.css";

const components: Components = {
  a: ({ children, href }) => href
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>,
  // Model-authored image URLs never trigger a third-party request.
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
  table: ({ children, ...props }) => {
    const attributes = { ...props };
    delete attributes.node;
    return <div className={styles.tableScroll}><table {...attributes}>{children}</table></div>;
  },
};
const remarkPlugins = [remarkGfm];
const rehypePlugins = [rehypeAgentWords];

export const AgentMarkdown = memo(function AgentMarkdown({ text, animate = false }: { text: string; animate?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !animate) return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (preference.matches) return;
    const words = Array.from(element.querySelectorAll<HTMLElement>("[data-reveal-word]"));
    const blocks = Array.from(element.querySelectorAll<HTMLElement>("[data-reveal-start]"));
    if (words.length < 2) return;
    let frame = 0;
    let shown = 0;
    const interval = agentWordInterval(words.length);
    const started = performance.now();
    element.dataset.revealing = "true";
    element.setAttribute("aria-busy", "true");
    words.forEach((word) => { word.hidden = true; });
    blocks.forEach((block) => { block.hidden = Number(block.dataset.revealStart) > 0; });
    const finish = () => {
      cancelAnimationFrame(frame);
      words.forEach((word) => { word.hidden = false; word.removeAttribute("data-word-enter"); });
      blocks.forEach((block) => { block.hidden = false; });
      element.dataset.revealing = "complete";
      element.removeAttribute("aria-busy");
    };
    const reveal = (now: number) => {
      const next = Math.min(words.length, Math.floor((now - started) / interval) + 1);
      while (shown < next) {
        const word = words[shown++];
        word.hidden = false;
        word.dataset.wordEnter = "true";
      }
      blocks.forEach((block) => {
        if (block.hidden && Number(block.dataset.revealStart) < shown) block.hidden = false;
      });
      if (shown < words.length) frame = requestAnimationFrame(reveal);
      else {
        element.dataset.revealing = "complete";
        element.removeAttribute("aria-busy");
      }
    };
    const changedPreference = () => { if (preference.matches) finish(); };
    const changedVisibility = () => { if (document.hidden) finish(); };
    preference.addEventListener("change", changedPreference);
    document.addEventListener("visibilitychange", changedVisibility);
    reveal(started);
    return () => {
      finish();
      preference.removeEventListener("change", changedPreference);
      document.removeEventListener("visibilitychange", changedVisibility);
    };
  }, [text, animate]);

  return <div ref={root} className={styles.prose} data-agent-markdown="true" aria-live="off">
    <Markdown remarkPlugins={remarkPlugins} rehypePlugins={animate ? rehypePlugins : undefined} components={components}>{text}</Markdown>
  </div>;
});
