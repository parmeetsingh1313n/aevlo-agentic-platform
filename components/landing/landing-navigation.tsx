"use client";

import Link from "next/link";
import { ArrowUpRight, Menu, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./landing-navigation.module.css";

const sectionLinks = [
  ["How it works", "#how-it-works"],
  ["Routines", "#routines"],
  ["Browser", "#browser"],
  ["Integrations", "#integrations"],
  ["FAQ", "#questions"],
] as const;

type LandingNavigationProps = {
  brand: ReactNode;
  themeToggle: ReactNode;
};

export function LandingNavigation({ brand, themeToggle }: LandingNavigationProps) {
  const [open, setOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const firstMobileLinkRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (!open) return;
    firstMobileLinkRef.current?.focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      menuButtonRef.current?.focus();
    }

    function handlePointerDown(event: PointerEvent) {
      if (!headerRef.current?.contains(event.target as Node)) setOpen(false);
    }

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [open]);

  function closeMenu() {
    setOpen(false);
  }

  return (
    <header ref={headerRef} className={styles.header}>
      <div className={styles.inner}>
        <div className={styles.brand}>{brand}</div>
        <nav className={styles.desktopNav} aria-label="Main navigation">
          {sectionLinks.map(([label, href]) => <a key={href} href={href}>{label}</a>)}
        </nav>
        <div className={styles.actions}>
          <span className={styles.themeSlot}>{themeToggle}</span>
          <Link href="/sign-in" className={styles.signIn}>Sign in <ArrowUpRight size={15} aria-hidden="true" /></Link>
          <Link href="/sign-up" className={styles.getStarted}>Get started <ArrowUpRight size={15} aria-hidden="true" /></Link>
          <button
            ref={menuButtonRef}
            className={styles.menuButton}
            type="button"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="aevlo-mobile-navigation"
            onClick={() => setOpen((current) => !current)}
          >
            {open ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
          </button>
        </div>
      </div>
      <div
        id="aevlo-mobile-navigation"
        data-mobile-navigation
        className={`${styles.mobilePanel} ${open ? styles.mobilePanelOpen : ""}`}
        hidden={!open}
      >
        <nav aria-label="Mobile navigation">
          {sectionLinks.map(([label, href], index) => <a key={href} ref={index === 0 ? firstMobileLinkRef : undefined} href={href} onClick={closeMenu}>{label}</a>)}
        </nav>
        <div className={styles.mobileActions}>
          <Link href="/sign-in" onClick={closeMenu}>Sign in <ArrowUpRight size={15} aria-hidden="true" /></Link>
          <Link href="/sign-up" className={styles.mobilePrimary} onClick={closeMenu}>Get started <ArrowUpRight size={15} aria-hidden="true" /></Link>
        </div>
      </div>
    </header>
  );
}
