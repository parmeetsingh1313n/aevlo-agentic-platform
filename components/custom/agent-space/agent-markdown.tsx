"use client";

import { Fragment, memo, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, CircleAlert, Copy, FastForward, Info, Lightbulb, OctagonAlert, TriangleAlert } from "lucide-react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { agentWordInterval, rehypeAgentWords } from "@/lib/agent-markdown";
import { rehypeAgentCallouts } from "./agent-markdown-callouts";
import styles from "./agent-markdown.module.css";

function CopyAction({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 2500);
    return () => window.clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied");
    } catch {
      setStatus("Select the text to copy it manually");
    }
  }
  const Icon = status === "Copied" ? Check : Copy;
  return <button type="button" className={styles.action} aria-label={status || label} title={status || label} onClick={copy}>
    <Icon size={15} role="presentation" />
    <span className="sr-only" role="status">{status}</span>
  </button>;
}

function HighlightedCode({ language, source, children }: { language: string; source: string; children: ReactNode }) {
  const [lines, setLines] = useState<ReactNode[] | null>(null);
  useEffect(() => {
    // Only fetch grammars on demand. Unknown languages and long snippets keep the plain, selectable source.
    if (!language || source.length > 12000 || language.toLowerCase() === "ansi") return;
    let active = true;
    import("@/lib/highlighter")
      .then(({ highlightCode }) => highlightCode(source, language))
      .then((result) => { if (active) setLines(result); })
      .catch(() => { /* The plain code is already rendered. */ });
    return () => { active = false; };
  }, [language, source]);
  if (!lines) return children;
  return <code className={`language-${language}`}>
    {lines.map((line, index) => <Fragment key={index}>{index > 0 && "\n"}{line}</Fragment>)}
  </code>;
}

const callouts = {
  note: { title: "Note", Icon: Info },
  tip: { title: "Tip", Icon: Lightbulb },
  important: { title: "Important", Icon: CircleAlert },
  warning: { title: "Warning", Icon: TriangleAlert },
  caution: { title: "Caution", Icon: OctagonAlert },
};

const components: Components = {
  a: ({ children, href }) => href
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>,
  // Model-authored image URLs never trigger a third-party request.
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
  blockquote: ({ children, node, ...props }) => {
    const kind = node?.properties["data-callout"];
    if (typeof kind !== "string" || !Object.hasOwn(callouts, kind)) return <blockquote {...props}>{children}</blockquote>;
    const { title, Icon } = callouts[kind as keyof typeof callouts];
    return <div role="note" className={styles.callout} data-callout={kind} data-reveal-start={node?.properties["data-reveal-start"]}>
      <div className={styles.calloutTitle}><Icon size={17} role="presentation" />{title}</div>
      {children}
    </div>;
  },
  pre: ({ children, node, ...props }) => {
    const code = node?.children[0];
    if (code?.type !== "element" || code.children[0]?.type !== "text") return <pre {...props}>{children}</pre>;
    const source = code.children[0].value;
    const language = String(code.properties.className ?? "").replace(/^language-/, "");
    return <div className={styles.codeBlock} data-reveal-word={node?.properties["data-reveal-word"]}>
      <div className={styles.codeToolbar}>
        <span>{language || "Code"}</span>
        <CopyAction text={source} label="Copy code" />
      </div>
      <div role="region" aria-label="Code snippet" className={styles.codeScroll} tabIndex={0}>
        <pre><HighlightedCode key={language + source} language={language} source={source}>{children}</HighlightedCode></pre>
      </div>
    </div>;
  },
  table: ({ children, node }) => <div className={styles.tableScroll} role="region" aria-label="Table" tabIndex={0}
    data-reveal-word={node?.properties["data-reveal-word"]}>
    <table>{children}</table>
  </div>,
};
const remarkPlugins = [remarkGfm];
const rehypePlugins = [rehypeAgentCallouts];
const animatedPlugins = [rehypeAgentCallouts, rehypeAgentWords];

export const AgentMarkdown = memo(function AgentMarkdown({ text, animate = false, copyable = false }: {
  text: string; animate?: boolean; copyable?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const skip = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !animate) return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (preference.matches || document.hidden) return;
    const words = Array.from(element.querySelectorAll<HTMLElement>("[data-reveal-word]"));
    const blocks = Array.from(element.querySelectorAll<HTMLElement>("[data-reveal-start]"));
    if (words.length < 2) return;
    let frame = 0;
    let shown = 0;
    let visibleBlocks = 0;
    const interval = agentWordInterval(words.length);
    const started = performance.now();
    element.dataset.revealing = "true";
    element.setAttribute("aria-busy", "true");
    words.forEach((word) => { word.hidden = true; });
    blocks.forEach((block) => { block.hidden = true; });
    const finish = () => {
      cancelAnimationFrame(frame);
      words.forEach((word) => { word.hidden = false; word.removeAttribute("data-word-enter"); });
      blocks.forEach((block) => { block.hidden = false; });
      element.dataset.revealing = "complete";
      element.removeAttribute("aria-busy");
    };
    skip.current = finish;
    const reveal = (now: number) => {
      const next = Math.min(words.length, Math.floor((now - started) / interval) + 1);
      while (shown < next) {
        const word = words[shown++];
        word.hidden = false;
        word.dataset.wordEnter = "true";
      }
      while (visibleBlocks < blocks.length && Number(blocks[visibleBlocks].dataset.revealStart) < shown) {
        blocks[visibleBlocks++].hidden = false;
      }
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
      skip.current = null;
      preference.removeEventListener("change", changedPreference);
      document.removeEventListener("visibilitychange", changedVisibility);
    };
  }, [text, animate]);

  return <>
    <div ref={root} className={styles.prose} data-agent-markdown="true" aria-live="off">
      <Markdown remarkPlugins={remarkPlugins} rehypePlugins={animate ? animatedPlugins : rehypePlugins} components={components}>{text}</Markdown>
    </div>
    {copyable && <div className={styles.actions}>
      <CopyAction text={text} label="Copy reply" />
      {animate && <button type="button" className={`${styles.action} ${styles.skip}`} onClick={() => skip.current?.()}>
        <FastForward size={15} role="presentation" />Show all
      </button>}
    </div>}
  </>;
});
