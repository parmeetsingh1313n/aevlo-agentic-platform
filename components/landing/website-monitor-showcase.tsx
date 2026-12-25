"use client";

import { Bell, BriefcaseBusiness, Check, Clock3, FileCheck2, Megaphone, Package, Radar, Tag } from "lucide-react";
import { useRef, useState } from "react";
import { IntegrationBrandIcon } from "@/components/custom/agent-space/integration-brand-icon";
import { usePreviewMotion } from "./use-preview-motion";
import styles from "./website-monitor-showcase.module.css";

const examples = [
  {
    id: "availability", label: "Product availability", icon: Package,
    subject: "Studio desk lamp", rule: "When the lamp is back in stock",
    before: "Out of stock", after: "In stock",
    message: "The Studio desk lamp is available again in sage green.",
  },
  {
    id: "price", label: "Price threshold", icon: Tag,
    subject: "Lisbon rail fare", rule: "When a seat costs less than €50",
    before: "€64", after: "€48",
    message: "The 08:15 train to Lisbon is now €2 below your limit.",
  },
  {
    id: "new-listing", label: "New job listing", icon: BriefcaseBusiness,
    subject: "Design openings", rule: "When a new design role appears",
    before: "2 roles", after: "3 roles",
    message: "A new position just opened at Fieldnote for a product designer.",
  },
  {
    id: "announcement", label: "Announcements", icon: Megaphone,
    subject: "Studio timetable", rule: "When the class notice changes",
    before: "Room 04", after: "Room 12",
    message: "Today’s printmaking workshop has moved to Room 12.",
  },
  {
    id: "status", label: "Application status", icon: FileCheck2,
    subject: "Fellowship application", rule: "When the review status changes",
    before: "In review", after: "Accepted",
    message: "Your application was accepted. Check the portal for next steps.",
  },
] as const;

export function WebsiteMonitorShowcase() {
  const [example, setExample] = useState<(typeof examples)[number]>(examples[0]);
  const [destination, setDestination] = useState("Gmail");
  const card = useRef<HTMLDivElement>(null);
  const active = usePreviewMotion(card);

  return (
    <section id="monitoring" aria-labelledby="monitor-title" className={styles.section} data-website-monitor data-selected-condition={example.id}>
      <div className={styles.inner}>
        <div className={styles.intro}>
          <h2 id="monitor-title">Know when something changes.</h2>
          <p>Pick a page and tell your agent what to look for. See how a change on a supported site could trigger an alert.</p>
          <div className={styles.conditions} role="group" aria-label="Choose a sample website condition">
            {examples.map((item) => (
              <button key={item.id} type="button" data-monitor-condition={item.id} aria-pressed={item === example} onClick={() => setExample(item)}>
                <item.icon size={17} aria-hidden="true" />{item.label}
              </button>
            ))}
          </div>
          <p className={styles.disclosure}>Illustrative sample. No website is checked or notification sent.</p>
        </div>
        <div className={styles.card} ref={card} data-motion-active={active}>
          <header>
            <span><Radar aria-hidden="true" size={20} />Sample monitor</span>
            <span><Clock3 aria-hidden="true" size={15} />Every 30 min</span>
          </header>
          <div aria-live="polite" aria-atomic="true">
            <div className={styles.comparison} key={example.id}>
              <h3>{example.subject}</h3>
              <p>{example.rule}</p>
              <ol className={styles.timeline} aria-label="Sample website observations">
                <li><time>09:00</time><i aria-hidden="true" /><strong data-monitor-before>{example.before}</strong></li>
                <li><time>09:30</time><i aria-hidden="true" /><strong>No change</strong></li>
                <li><time>10:00</time><i aria-hidden="true"><Check size={17} /></i><strong data-monitor-after>{example.after}</strong></li>
              </ol>
              <p className={styles.matched}><Bell size={15} aria-hidden="true" />Condition matched</p>
            </div>
            <div className={styles.alert} key={example.id + destination}>
              <IntegrationBrandIcon slug={destination} size={22} />
              <div><strong>{destination} preview{destination === "Slack" && " · #alerts"}</strong><p>{example.message}</p></div>
            </div>
          </div>
          <div className={styles.destination} role="group" aria-label="Sample alert destination">
            <span>Preview in</span>
            {["Gmail", "Slack"].map((name) => (
              <button type="button" key={name} aria-pressed={destination === name} onClick={() => setDestination(name)}>{name}</button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
