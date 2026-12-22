import Link from "next/link";
import type { Metadata } from "next";
import { ArrowDown, ArrowUpRight, Check, Plus } from "lucide-react";
import { Brand, BrandMark } from "@/components/brand";
import { ThemeToggle } from "@/components/theme-toggle";
import { LandingNavigation } from "@/components/landing/landing-navigation";
import { AgentShowcase } from "@/components/landing/agent-showcase";
import { LandingSampleProvider } from "@/components/landing/landing-sample-context";
import { CloudBackdrop } from "@/components/landing/cloud-backdrop";
import { RoutineDemo } from "@/components/landing/routine-demo";
import { RoutineShowcase } from "@/components/landing/routine-showcase";
import { BrowserShowcase } from "@/components/landing/browser-showcase";
import { IntegrationScene, PlatformStory } from "@/components/landing/landing-interactions";
import styles from "@/components/landing/landing.module.css";

export const metadata: Metadata = {
  title: "Aevlo — Make room for your real work.",
  description: "Your personal AI agents, connected tools and everyday routines, together in one workspace. Explore an example and get started with Aevlo.",
};

const questions = [
  ["What is Aevlo?", "Aevlo is a workspace for personal AI agents. Give an agent a task, connect the tools it needs, and turn repeat work into a routine you can review and manage."],
  ["Does the example use my accounts?", "No. The landing-page example uses sample data and stays in your browser. Nothing is connected, saved to your account or executed. Create an account to use the workspace."],
  ["When does a routine start running?", "You review the proposed instructions and schedule before saving. New routines save inactive. Activate a saved routine explicitly to enable its schedule; you can inspect its results in History."],
  ["Which tools can I connect?", "The workspace includes Gmail, Slack, Google Calendar, Notion, GitHub, Google Docs and Reddit. Available actions depend on the permissions and tools connected to your agent."],
  ["Where does browser work happen?", "Choose Local Playwright or Cloud Steel. Local Playwright runs on the host running Aevlo; Steel provides a hosted browser with a live view. Agent SDK coordinates the conversation and the selected tools."],
  ["What if a website needs me?", "You can take over when a website needs sign-in or verification. A saved browser routine can stop with a result that needs attention; review that result before a later run."],
  ["Is Aevlo ready to explore?", "Yes, you can create an account and explore the workspace. Aevlo is an early preview and is still taking shape. This page shows examples of its current workflow."],
];

export default function Home() {
  return (
    <div className={styles.landing}>
      <a className={styles.skip} href="#main-content">Skip to content</a>
      <LandingNavigation brand={<Brand className={styles.brand} />} themeToggle={<ThemeToggle />} />
      <LandingSampleProvider>
        <main id="main-content" tabIndex={-1}>
          <section className={styles.hero} aria-labelledby="hero-title">
            <CloudBackdrop />
            <div className={styles.cloudTint} aria-hidden="true" />
            <div className={styles.heroBody}>
              <div className={styles.heroCopy}>
                <h1 id="hero-title">Make room for<br />your real work.</h1>
                <p>Create personal AI agents that work across your apps and the web. Automate everyday tasks, monitor changes, and stay in control of what happens next.</p>
                <div className={styles.actions}>
                  <Link href="/sign-up" className={styles.primary}>Create your first agent <ArrowUpRight size={18} aria-hidden="true" /></Link>
                  <a href="#how-it-works" className={styles.heroExplore}>See Aevlo in action <ArrowDown size={16} aria-hidden="true" /></a>
                </div>
              </div>
              <div className={styles.heroDemo}>
                <p className={styles.demoDisclosure}><strong>Interactive sample</strong><span>Try it without connecting an account. Nothing runs or saves on this page.</span></p>
                <RoutineDemo compact />
              </div>
            </div>
          </section>
          <AgentShowcase />
          <PlatformStory />
          <div id="routines" className={styles.routineAnchor}><RoutineShowcase /></div>
          <BrowserShowcase />
          <section id="integrations" className={styles.integrations} aria-labelledby="integrations-title">
            <div className={styles.integrationCopy}>
              <h2 id="integrations-title">Your tools.<br />A shared direction.</h2>
              <p>Your work already lives in different places. Give your agent the connections it needs, without changing where you work.</p>
              <ul className={styles.checklist}>
                <li><Check size={17} aria-hidden="true" /> Choose tools for each agent</li>
                <li><Check size={17} aria-hidden="true" /> Review instructions before saving</li>
                <li><Check size={17} aria-hidden="true" /> Keep the results in one history</li>
              </ul>
              <Link href="/sign-up" className={styles.textLink}>Bring your work together <ArrowUpRight size={17} aria-hidden="true" /></Link>
            </div>
            <IntegrationScene />
          </section>
          <section className={styles.controlSection} aria-labelledby="control-title">
            <div className={styles.controlHeading}>
              <h2 id="control-title">A little more space.<br />A lot more intention.</h2>
              <p>Hand off the repeat work. Keep the decisions that matter.</p>
            </div>
            <div className={styles.controlRows}>
              <article><span>Before it runs</span><h3>You set the direction.</h3><p>Describe the task. Answer the missing details. Review the instructions and schedule.</p></article>
              <article><span>When you are ready</span><h3>You choose to activate.</h3><p>A newly saved routine starts inactive. Enable its schedule when the plan feels right.</p></article>
              <article><span>After each run</span><h3>You see what happened.</h3><p>Find the outcome in History, including work that was blocked, failed or needs attention.</p></article>
            </div>
          </section>
          <section id="questions" className={styles.questions} aria-labelledby="questions-title">
            <div><h2 id="questions-title">A few things<br />worth knowing.</h2><p>A clearer picture before you get started.</p></div>
            <div className={styles.questionList}>
              {questions.map(([question, answer]) => <details key={question}><summary>{question}<Plus size={19} aria-hidden="true" /></summary><p>{answer}</p></details>)}
            </div>
          </section>
          <section className={styles.closing} aria-labelledby="closing-title">
            <span className={styles.closingShape} aria-hidden="true" />
            <span className={styles.closingCorner} aria-hidden="true" />
            <BrandMark className={styles.closingMark} />
            <h2 id="closing-title">Give your real work<br />a little more room.</h2>
            <Link href="/sign-up" className={styles.primary}>Create an account <ArrowUpRight size={18} aria-hidden="true" /></Link>
            <p>Your next routine starts with a task.</p>
          </section>
        </main>
      </LandingSampleProvider>
      <footer className={styles.footer}>
        <Brand />
        <p>Personal agents. Thoughtful routines.</p>
        <Link href="/sign-in">Sign in <ArrowUpRight size={14} aria-hidden="true" /></Link>
      </footer>
    </div>
  );
}
