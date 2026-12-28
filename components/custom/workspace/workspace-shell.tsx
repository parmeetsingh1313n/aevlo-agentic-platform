"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import type { AgentListEntry } from "@/lib/workspace-ui";
import { AppSidebar } from "./app-sidebar";
import { NavigationHistoryTracker } from "@/components/custom/agent-space/agent-navigation-guard";
import styles from "./workspace-shell.module.css";

export function WorkspaceShell({
  children,
  agents = [],
}: {
  children: React.ReactNode;
  agents?: AgentListEntry[];
}) {
  const pathname = usePathname();
  const creatingAgent = pathname === "/workspace/create-agent";
  const selectedAgent = agents.find((agent) => pathname === `/workspace/${agent.agentId}`);

  return (
    <SidebarProvider data-aevlo-workspace="" className={`${styles.shell} h-dvh min-h-0 overflow-hidden`}>
      <NavigationHistoryTracker />
      <a href="#workspace-content" className="sr-only fixed top-3 left-3 z-50 rounded-md bg-background px-4 py-2 focus:not-sr-only">Skip to content</a>
      <AppSidebar agents={agents} activeAgentId={selectedAgent?.agentId} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <header className={styles.topbar}>
          <nav className="flex min-w-0 items-center gap-2 text-[13px] font-medium" aria-label="Breadcrumb">
            <SidebarTrigger className="size-10 text-muted-foreground motion-reduce:transition-none" title="Toggle sidebar (Ctrl or ⌘ + B)" aria-keyshortcuts="Control+B Meta+B" />
            <Link href="/workspace" className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              aria-current={creatingAgent || selectedAgent ? undefined : "page"}>Workspace</Link>
            {creatingAgent && <><ChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" /><span aria-current="page" className="truncate">New agent</span></>}
            {selectedAgent && <><ChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" /><span aria-current="page" className="truncate">{selectedAgent.name}</span></>}
          </nav>
          <ThemeToggle />
        </header>
        <main id="workspace-content" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain outline-none">{children}</main>
      </div>
    </SidebarProvider>
  );
}
