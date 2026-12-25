"use client";

import Link from "next/link";
import { ArrowUpRight, ChevronDown, CircleUserRound, Globe2, History, Menu, Radar, Repeat2, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./landing-navigation.module.css";

const products = [
  ["Personal agents", "Give each agent a role", "agents", CircleUserRound],
  ["Routines", "Schedule recurring work", "routines", Repeat2],
  ["Browser", "Collect and compare sources", "browser", Globe2],
  ["Website monitoring", "Spot changes that matter", "monitoring", Radar],
  ["Run history", "Inspect results and interruptions", "history", History],
] as const;
const sections = [
  ["How it works", "how-it-works"],
  ["Integrations", "integrations"],
  ["FAQ", "questions"],
] as const;

type MenuId = "mobile" | "product";

export function LandingNavigation({ brand, themeToggle }: { brand: ReactNode; themeToggle: ReactNode }) {
  const [open, setOpen] = useState<MenuId | null>(null);
  const [active, setActive] = useState("");
  const [floating, setFloating] = useState(false);
  const header = useRef<HTMLElement>(null);
  const product = useRef<HTMLButtonElement>(null);
  const mobile = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const hero = document.getElementById("home");
    if (!hero) return;
    const top = new IntersectionObserver(([entry]) => setFloating(entry.boundingClientRect.top < -60), { threshold: [0, 1], rootMargin: "60px 0px 0px" });
    const marker = document.getElementById("landing-top");
    if (marker) top.observe(marker);

    const targets = [hero, ...[...products, ...sections].map(([, id]) => document.getElementById(id)).filter(node => node !== null)];
    let observer: IntersectionObserver;
    function observe() {
      observer?.disconnect();
      const line = Math.round(window.innerHeight * .32);
      // A narrow band keeps only the section crossing the reading line active.
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(entry.target.id);
          else setActive(previous => previous === entry.target.id ? "" : previous);
        }
      }, { rootMargin: `-${line}px 0px -${window.innerHeight - line - 1}px` });
      targets.forEach(node => observer.observe(node));
    }
    observe();
    window.addEventListener("resize", observe);
    return () => {
      top.disconnect();
      observer.disconnect();
      window.removeEventListener("resize", observe);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const trigger = open === "mobile" ? mobile.current : product.current;
    const panel = document.getElementById(`aevlo-${open}`);
    const links = Array.from(panel?.querySelectorAll("a") ?? []);
    links[0]?.focus({ preventScroll: true });
    function dismiss(event: Event) {
      const target = event.target as Node;
      if (!panel?.contains(target) && !trigger?.contains(target)) setOpen(null);
    }
    function keyboard(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(null);
        trigger?.focus();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const position = links.indexOf(document.activeElement as HTMLAnchorElement);
        links[(position + (event.key === "ArrowDown" ? 1 : -1) + links.length) % links.length]?.focus();
      }
    }
    const layout = matchMedia("(max-width: 900px)");
    const close = () => setOpen(null);
    layout.addEventListener("change", close);
    document.addEventListener("keydown", keyboard);
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      layout.removeEventListener("change", close);
      document.removeEventListener("keydown", keyboard);
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  const close = () => setOpen(null);
  const sectionLinks = sections.map(([title, id]) => (
    <a key={id} href={`#${id}`} aria-current={active === id ? "location" : undefined} onClick={close}>{title}</a>
  ));
  const productLinks = products.map(([title, description, id, Icon]) => (
    <a key={id} href={`#${id}`} aria-current={active === id ? "location" : undefined} onClick={close}>
      <Icon size={20} aria-hidden="true" /><span>{title}<small>{description}</small></span>
    </a>
  ));

  return (
    <header ref={header} className={styles.header} data-floating={floating}>
      <div className={styles.inner}>
        {brand}
        <nav className={styles.desktopNav} aria-label="Main navigation">
          <div className={styles.product}>
            <button type="button" ref={product} aria-expanded={open === "product"} aria-controls="aevlo-product"
              data-active={products.some(([, , id]) => active === id)}
              onClick={() => setOpen(open === "product" ? null : "product")}
              onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); setOpen("product"); } }}>
              Product <ChevronDown size={15} aria-hidden="true" />
            </button>
            <div id="aevlo-product" className={styles.panel} hidden={open !== "product"}>{productLinks}</div>
          </div>
          {sectionLinks}
        </nav>
        <div className={styles.actions}>
          {themeToggle}
          <Link href="/sign-in" className={styles.signIn}>Sign in</Link>
          <Link href="/sign-up" className={styles.getStarted}>Get started <ArrowUpRight size={16} aria-hidden="true" /></Link>
          <button ref={mobile} className={styles.menuButton} type="button" aria-label={open === "mobile" ? "Close menu" : "Open menu"}
            aria-expanded={open === "mobile"} aria-controls="aevlo-mobile" onClick={() => setOpen(open === "mobile" ? null : "mobile")}>
            {open === "mobile" ? <X size={21} aria-hidden="true" /> : <Menu size={21} aria-hidden="true" />}
          </button>
        </div>
      </div>
      <nav id="aevlo-mobile" aria-label="Mobile navigation" data-mobile-navigation
        className={`${styles.panel} ${styles.mobilePanel}`} hidden={open !== "mobile"}>
        {productLinks}
        <div>{sectionLinks}</div>
        <Link href="/sign-in" onClick={close}>Sign in <ArrowUpRight size={16} aria-hidden="true" /></Link>
      </nav>
    </header>
  );
}
