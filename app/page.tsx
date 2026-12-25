import Link from "next/link";
import type { Metadata, Viewport } from "next";
import { ArrowDown, ArrowUp, ArrowUpRight, Plus, SlidersHorizontal } from "lucide-react";
import { Brand, BrandMark } from "@/components/brand";
import { ThemeToggle } from "@/components/theme-toggle";
import { IntegrationBrandIcon } from "@/components/custom/agent-space/integration-brand-icon";
import { LandingNavigation } from "@/components/landing/landing-navigation";
import { AgentShowcase, SampleShortcuts } from "@/components/landing/agent-showcase";
import { HistoryShowcase } from "@/components/landing/history-showcase";
import { LandingSampleProvider } from "@/components/landing/landing-sample-context";
import { CloudBackdrop } from "@/components/landing/cloud-backdrop";
import { RoutineDemo } from "@/components/landing/routine-demo";
import { RoutineShowcase } from "@/components/landing/routine-showcase";
import { BrowserShowcase } from "@/components/landing/browser-showcase";
import { IntegrationScene, PlatformStory } from "@/components/landing/landing-interactions";
import styles from "@/components/landing/landing.module.css";

const title = "Aevlo — Personal AI Agents, Browser Automation & Routines";
const description = "Create personal AI agents that work across your apps and the web. Schedule routines, monitor changes and review the results in one workspace.";
const image = { url: "/landing/share.png", width: 1200, height: 630, alt: "Aevlo — Personal AI agents for everyday work" };
const appUrl = process.env.NEXT_PUBLIC_APP_URL;
const metadataBase = appUrl?.startsWith("http") ? new URL(appUrl) : new URL("http://localhost:3000");
const productionUrl = appUrl?.startsWith("https://") ? metadataBase.origin : undefined;

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  metadataBase,
  ...(productionUrl && { metadataBase: new URL(productionUrl), alternates: { canonical: "/" } }),
  openGraph: { type: "website", siteName: "Aevlo", title, description, url: productionUrl, images: [image] },
  twitter: { card: "summary_large_image", title, description, images: [image] },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f5f1" },
    { media: "(prefers-color-scheme: dark)", color: "#191c1a" },
  ],
};

const product = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: "Aevlo",
  applicationCategory: "ProductivityApplication",
  operatingSystem: "Web",
  description,
  url: productionUrl,
};

const questions = [
  ["What is Aevlo?", "Aevlo is an early preview of a workspace for personal AI agents. Start with a task in plain language. Your agent can ask follow-up questions, use tools you choose and keep the conversation together for next time."],
  ["Can I give different agents different jobs?", "Yes. Create multiple agents in one workspace. Give each a name, instructions and access to the tools it needs. One might organize your mornings while another gathers research."],
  ["Can I try it without signing up?", "Yes. The examples here use sample data. You can change instructions and schedules without connecting accounts. Nothing runs or gets sent, and the drafts stay on this page."],
  ["How is a routine different from an agent?", "An agent is the assistant you work with. A routine is a task you ask that agent to repeat. Review the instructions and schedule, then save it inactive. Activate it when you’re ready and pause it when you need a break."],
  ["Which apps can I connect?", "Gmail, Google Calendar, Slack, GitHub, Google Docs, Notion and Reddit. Choose the tools for each agent and authorize the accounts it needs. You can disconnect integrations in the workspace."],
  ["Can I watch a website for changes?", "On supported pages, choose what to check and when. A condition might be a new listing or a price below your limit. Access restrictions and sign-in requirements can prevent a check."],
  ["What happens if a website asks me to sign in?", "During an interactive session you can take over the browser to complete sign-in or verification. A scheduled run can stop if it needs your help. Review its status before trying again."],
  ["Where can I review previous results?", "Open History to see what your agent returned and which runs need attention. If a step was blocked, check the details before you rely on a delivery or run the task again."],
];

const permissions = [
  ["gmail", "Gmail", "Connected", "Enabled"],
  ["googlecalendar", "Calendar", "Connected", "Disabled"],
  ["github", "GitHub", "Not connected", "Unavailable"],
  ["slack", "Slack", "Connected", "Enabled"],
];

export default function Home() {
  return (
    <div className={styles.landing}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(product).replace(/</g, "\\u003c") }} />
      <span id="landing-top" className={styles.marker} aria-hidden="true" />
      <a className={styles.skip} href="#main-content">Skip to content</a>
      <LandingNavigation brand={<Brand />} themeToggle={<ThemeToggle />} />
      <LandingSampleProvider>
        <main id="main-content" tabIndex={-1}>
          <section id="home" className={styles.hero} aria-labelledby="hero-title">
            <CloudBackdrop />
            <div className={styles.cloudTint} aria-hidden="true" />
            <div className={styles.heroBody}>
              <div className={styles.heroCopy}>
                <h1 id="hero-title">
                  <span>Make room for</span>{" "}
                  <span>your <em>real<svg viewBox="0 0 160 16" preserveAspectRatio="none" aria-hidden="true">
                    <path d="M3 13Q70 -2 157 6" pathLength="1" />
                  </svg></em> work.</span>
                </h1>
                <p>Create personal AI agents that work across your apps and the web. Automate everyday tasks, monitor changes and stay in control of what happens next.</p>
                <div className={styles.actions}>
                  <Link href="/sign-up" className={styles.primary}>Create your first agent <ArrowUpRight size={18} aria-hidden="true" /></Link>
                  <a href="#how-it-works" className={styles.heroExplore}>See Aevlo in action <ArrowDown size={16} aria-hidden="true" /></a>
                </div>
              </div>
              <div id="studio" className={styles.heroDemo}>
                <RoutineDemo compact />
              </div>
            </div>
            <a href="#agents" className={styles.invitation}><span aria-hidden="true" />Meet your agents</a>
          </section>
          <AgentShowcase />
          <PlatformStory />
          <div id="routines"><RoutineShowcase /></div>
          <BrowserShowcase />
          <section id="integrations" className={styles.integrations} aria-labelledby="integrations-title">
            <div className={styles.integrationCopy}>
              <h2 id="integrations-title">Your apps,<br />working together.</h2>
              <p>Let one agent pull the day’s meetings from Calendar, pick out urgent emails and prepare a brief for Slack. You decide which tools it can use.</p>
              <details className={styles.permissions}>
                <summary><SlidersHorizontal size={17} aria-hidden="true" />Preview agent permissions<Plus size={18} aria-hidden="true" /></summary>
                <div>
                  <p>Sample access for a research assistant</p>
                  <ul>
                    {permissions.map(([slug, app, status, access]) => (
                      <li key={slug}>
                        <span><IntegrationBrandIcon slug={slug} size={18} />{app}</span>
                        <span>{status}</span>
                        <strong data-enabled={access === "Enabled"}>{access}</strong>
                      </li>
                    ))}
                  </ul>
                  <p>Only enabled tools with authorized accounts are available. You can disconnect an account in your workspace.</p>
                </div>
              </details>
              <Link href="/sign-up" className={styles.textLink}>Create your first agent <ArrowUpRight size={17} aria-hidden="true" /></Link>
            </div>
            <IntegrationScene />
          </section>
          <HistoryShowcase />
          <section id="questions" className={styles.questions} aria-labelledby="questions-title">
            <div><h2 id="questions-title">A few things<br />worth knowing.</h2></div>
            <div className={styles.questionList}>
              {questions.map(([question, answer]) => <details key={question}><summary>{question}<Plus size={19} aria-hidden="true" /></summary><p>{answer}</p></details>)}
            </div>
          </section>
          <section className={styles.closing} aria-labelledby="closing-title">
            <div className={styles.fold} aria-hidden="true" />
            <BrandMark className={styles.closingMark} />
            <h2 id="closing-title">What will your<br />first agent do?</h2>
            <p>Start with one task you keep doing by hand.</p>
            <SampleShortcuts />
            <Link href="/sign-up" className={styles.primary}>Create your account <ArrowUpRight size={18} aria-hidden="true" /></Link>
            <small>Continue with Google or GitHub</small>
          </section>
        </main>
      </LandingSampleProvider>
      <footer className={styles.footer}>
        <div className={styles.directory}>
          <div><Brand /><p>Personal AI agents for everyday work.</p></div>
          <nav aria-label="Product"><strong>Product</strong><a href="#agents">Personal agents</a><a href="#routines">Routines</a><a href="#browser">Browser</a><a href="#monitoring">Website monitoring</a></nav>
          <nav aria-label="Explore"><strong>Explore</strong><a href="#how-it-works">How it works</a><a href="#integrations">Integrations</a><a href="#history">Run history</a><a href="#questions">FAQ</a></nav>
          <a href="#home" aria-label="Back to top" className={styles.back}><ArrowUp size={19} aria-hidden="true" /></a>
        </div>
        <div className={styles.end}>
          <span>© {new Date().getFullYear()} Aevlo</span>
          <ThemeToggle />
          <Link href="/sign-in">Sign in <ArrowUpRight size={15} aria-hidden="true" /></Link>
        </div>
      </footer>
    </div>
  );
}
