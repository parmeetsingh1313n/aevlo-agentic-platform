"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronUp, House, LogOut, Plus, Search, Store, X } from "lucide-react";
import { signOut, useSession } from "next-auth/react";
import { BrandMark } from "@/components/brand";
import { LoadingMark } from "@/components/brand-loader";
import { ScreenLoading } from "@/components/loading-layer";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup,
  DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup,
  SidebarGroupLabel, SidebarHeader, SidebarSeparator, useSidebar,
} from "@/components/ui/sidebar";
import { AgentList } from "./agent-list";
import { waitForAuthRedirect } from "@/lib/auth-ui";
import { brand } from "@/lib/brand";
import { getProfileInitials } from "@/lib/workspace-ui";
import type { AgentListEntry } from "@/lib/workspace-ui";
import styles from "./workspace-shell.module.css";

export function AppSidebar({ agents = [], activeAgentId }: { agents?: AgentListEntry[]; activeAgentId?: string }) {
  const { data, status } = useSession();
  const { setOpenMobile, setOpen, isMobile, open } = useSidebar();
  const pathname = usePathname();
  const [search, setSearch] = useState("");
  const searchField = useRef<HTMLInputElement>(null);
  const agentGroup = useRef<HTMLDivElement>(null);
  const [signOutState, setSignOutState] = useState<"idle" | "pending" | "failed">("idle");
  const signingOut = signOutState === "pending";
  const user = data?.user;

  function navigate() {
    setSearch("");
    setOpenMobile(false);
  }

  useEffect(() => {
    let frame = 0;
    function focusSearch(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
        !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k" ||
        document.querySelector('dialog[open], [role="alertdialog"], [role="dialog"]')) return;
      event.preventDefault();
      if (isMobile) setOpenMobile(true);
      else if (!open) setOpen(true);
      frame = requestAnimationFrame(() => {
        searchField.current?.focus();
        searchField.current?.select();
      });
    }
    window.addEventListener("keydown", focusSearch);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", focusSearch);
    };
  }, [isMobile, open, setOpen, setOpenMobile]);

  async function handleSignOut() {
    if (signingOut) return;
    setSignOutState("pending");
    try {
      const response = await signOut({ callbackUrl: "/sign-in" });
      if (response === undefined) await waitForAuthRedirect();
      setSignOutState("idle");
    } catch {
      setSignOutState("failed");
    }
  }

  return (
    <>
    {signingOut && <ScreenLoading label="Signing out…" />}
    <Sidebar collapsible="offcanvas" aria-label="Workspace navigation" inert={!isMobile && !open}>
      <SidebarHeader className="gap-2 px-3 pt-3 pb-0">
        <div className="mb-2 flex items-center justify-between px-1.5">
          <Link href="/workspace" onClick={navigate} aria-label="Aevlo workspace" className={styles.brand}>
            <BrandMark className="size-9 text-primary" />
            <span>{brand.name.toLowerCase()}</span>
          </Link>
          {isMobile && <button type="button" className={styles.closeSidebar} aria-label="Close sidebar" onClick={() => setOpenMobile(false)}>
            <X size={18} aria-hidden="true" />
          </button>}
        </div>
        <Link href="/workspace/create-agent" onClick={navigate} aria-current={pathname === "/workspace/create-agent" ? "page" : undefined}
          className={styles.create}>
          <Plus size={17} aria-hidden="true" /> Create new agent
        </Link>
        <Link href="/workspace" onClick={navigate} className={styles.overview} aria-current={pathname === "/workspace" ? "page" : undefined}>
          <House size={17} aria-hidden="true" /> Overview
        </Link>
        <div className={styles.search}>
          <Search size={17} aria-hidden="true" />
          <input type="search" aria-label="Search agents" placeholder="Search agents" aria-keyshortcuts="Control+K Meta+K"
            autoComplete="off" ref={searchField} value={search} onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape" && search) {
                event.stopPropagation();
                setSearch("");
              }
              if (event.key !== "Enter" && event.key !== "ArrowDown") return;
              const first = agentGroup.current?.querySelector<HTMLAnchorElement>("ul a");
              if (!first) return;
              event.preventDefault();
              if (event.key === "ArrowDown") first.focus();
              else first.click();
            }} />
          {!search && <kbd aria-hidden="true">Ctrl K</kbd>}
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup ref={agentGroup} className="px-3 pt-4">
          <SidebarGroupLabel className="mb-1 justify-between px-2.5 text-xs font-semibold">
            Your agents <span className="tabular-nums">{agents.length}</span>
          </SidebarGroupLabel>
          <AgentList agents={agents} query={search} activeAgentId={activeAgentId} onNavigate={navigate} />
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="gap-2 px-4 pb-4">
        <div className="flex items-center gap-2.5 px-1 py-2 text-sm text-muted-foreground" aria-label="Marketplace, coming soon">
          <Store size={17} aria-hidden="true" />
          <span>Marketplace</span><span className="ml-auto text-xs">Coming soon</span>
        </div>
        <SidebarSeparator className="mx-0 w-full" />
        {signOutState === "failed" && <p role="alert" className="text-sm text-destructive">Couldn’t sign out. Try again.</p>}
        {status === "loading" ? (
          <div role="status" className="flex min-h-12 items-center gap-2 text-sm text-muted-foreground"><LoadingMark />Loading your profile…</div>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Open account menu"
              className="flex w-full items-center gap-2.5 rounded-xl p-1.5 text-left transition-colors hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none">
              <Avatar>
                {user?.image && <AvatarImage src={user.image} alt="" referrerPolicy="no-referrer" />}
                <AvatarFallback>{getProfileInitials(user?.name, user?.email)}</AvatarFallback>
              </Avatar>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{user?.name || "Your account"}</span>
                <span className="block truncate text-xs text-muted-foreground">{user?.email || "Signed in"}</span>
              </span>
              <ChevronUp size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="min-w-56">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Account</DropdownMenuLabel>
                <DropdownMenuItem disabled={signingOut} onClick={handleSignOut}>
                  <LogOut aria-hidden="true" /> {signingOut ? "Signing out…" : "Sign out"}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </SidebarFooter>
    </Sidebar>
    </>
  );
}
