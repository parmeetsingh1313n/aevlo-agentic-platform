import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Brand } from "@/components/brand";
import { IntegrationBrandIcon } from "@/components/custom/agent-space/integration-brand-icon";
import { landingSamples, type LandingSampleId } from "@/components/landing/landing-samples";
import { ThemeToggle } from "@/components/theme-toggle";
import { LakeScene } from "./lake-scene";
import styles from "./auth.module.css";

function RoutineExample({ id }: { id: LandingSampleId }) {
  const sample = landingSamples[id];
  return (
    <aside className={styles.caption} data-example={id} aria-label="Example routine">
      <div className={styles.exampleHeading}>
        <div className={styles.tools} aria-hidden="true">
          {sample.tools.map((tool) => (
            <span key={tool} data-tool={tool}>
              <IntegrationBrandIcon slug={tool} size={19} />
            </span>
          ))}
        </div>
        <h2>{sample.name}</h2>
      </div>
      <p>
        {id === "morning"
          ? "Ask an agent to turn your calendar, inbox and tasks into one email each morning."
          : "Ask an agent to draft a Friday update from your Slack threads, GitHub activity and Google Docs."}
      </p>
    </aside>
  );
}

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className={styles.shell}>
      <a href="#auth-content" className={styles.skipLink}>
        Skip to main content
      </a>
      <LakeScene />
      <nav className={styles.navigation} aria-label="Page navigation">
        <Brand className={styles.brand} />
        <div className={styles.actions}>
          <Link href="/" className={styles.homeLink}>
            <ArrowLeft size={16} aria-hidden="true" />
            Back home
          </Link>
          <ThemeToggle />
        </div>
      </nav>
      <main id="auth-content" className={styles.main} tabIndex={-1}>
        <div className={styles.panel}>{children}</div>
      </main>
      <RoutineExample id="morning" />
      <RoutineExample id="weekly" />
    </div>
  );
}
