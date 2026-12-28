import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, Plus } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { getProfileInitials, type AgentListEntry } from "@/lib/workspace-ui";
import styles from "./workspace-home.module.css";

function WorkspaceHeading({ agentCount }: { agentCount: number }) {
  return <header className={styles.welcome}>
    <div className={styles.landscape} aria-hidden="true" />
    <h1>{agentCount ? "Your workspace" : "Start with your first agent."}</h1>
    <p>{agentCount
      ? `${agentCount} ${agentCount === 1 ? "agent" : "agents"}. Open a chat or review your scheduled work.`
      : "Give your agent a name and describe what you need. You can connect apps, browse the web and schedule routines together."}</p>
    <Link href="/workspace/create-agent" className={styles.primaryAction}>
      <Plus size={17} aria-hidden="true" /> Create new agent
    </Link>
  </header>;
}

export function WorkspaceEmptyState({ agentCount }: { agentCount: number }) {
  return <section className={`${styles.home} ${styles.empty}`}>
    <WorkspaceHeading agentCount={agentCount} />
  </section>;
}

export function WorkspaceHome({ agents, children }: { agents: AgentListEntry[]; children: ReactNode }) {
  return <section className={styles.home}>
    <WorkspaceHeading agentCount={agents.length} />
    <section className={styles.shortcuts} aria-labelledby="workspace-agents-heading">
      <h2 id="workspace-agents-heading">{agents.length > 4 ? "Newest agents" : "Your agents"}</h2>
      <ul>
        {agents.slice(0, 4).map(agent => <li key={agent.agentId}>
          <Link href={`/workspace/${agent.agentId}`} title={agent.name} aria-label={`Chat with ${agent.name}`}>
            <Avatar className="size-10 rounded-xl bg-muted after:rounded-xl [&>span]:rounded-xl [&>img]:rounded-xl">
              <AvatarImage src={agent.agentImage} alt="" />
              <AvatarFallback>{getProfileInitials(agent.name)}</AvatarFallback>
            </Avatar>
            <span className="min-w-0 flex-1 truncate">{agent.name}</span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        </li>)}
      </ul>
    </section>
    {children}
  </section>;
}
