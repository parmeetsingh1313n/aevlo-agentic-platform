"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LoaderCircle, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { loadAgentForRename, removeAgent, renameAgent, type RenameAgentProfile } from "@/lib/agent-management-client";
import { MAX_AGENT_NAME_LENGTH } from "@/lib/agent-validation";
import { getProfileInitials } from "@/lib/workspace-ui";
import type { AgentListEntry } from "@/lib/workspace-ui";

export function AgentList({ agents, activeAgentId, onNavigate }: { agents: AgentListEntry[]; activeAgentId?: string; onNavigate?: () => void }) {
  const router = useRouter();
  const [action, setAction] = useState<{ kind: "rename" | "delete"; agent: AgentListEntry } | null>(null);
  const [baseline, setBaseline] = useState<RenameAgentProfile | null>(null);
  const [name, setName] = useState("");
  const [phase, setPhase] = useState<"idle" | "loading" | "saving">("idle");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [removed, setRemoved] = useState<string[]>([]);
  const [renamed, setRenamed] = useState<Record<string, { from: string; to: string }>>({});
  const request = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  useEffect(() => () => request.current?.abort(), []);
  const shown = agents.filter((agent) => !removed.includes(agent.agentId)).map((agent) => ({ ...agent,
    name: renamed[agent.agentId]?.from === agent.name ? renamed[agent.agentId].to : agent.name }));

  function close() {
    if (inFlight.current) return;
    request.current?.abort();
    setAction(null); setBaseline(null); setPhase("idle"); setError("");
  }

  async function loadRename(agent: AgentListEntry, preserveName = false) {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    setPhase("loading"); setBaseline(null); setError("");
    try {
      const saved = await loadAgentForRename(agent.agentId, controller.signal);
      if (controller.signal.aborted) return;
      setBaseline(saved);
      if (!preserveName) setName(saved.name);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Couldn’t load this agent. Try again.");
    } finally { if (!controller.signal.aborted) setPhase("idle"); }
  }

  function open(kind: "rename" | "delete", agent: AgentListEntry) {
    setAction({ kind, agent }); setName(agent.name); setBaseline(null); setError(""); setNotice("");
    if (kind === "rename") void loadRename(agent);
  }

  async function save() {
    if (!action || inFlight.current || phase === "loading") return;
    if (action.kind === "rename" && !baseline) return;
    if (action.kind === "rename" && (!name.trim() || name.trim().length > MAX_AGENT_NAME_LENGTH)) {
      setError("Use an agent name between 1 and 80 characters."); return;
    }
    const controller = new AbortController(); request.current = controller;
    inFlight.current = true; setPhase("saving"); setError("");
    try {
      if (action.kind === "rename" && baseline) {
        const saved = await renameAgent(baseline, name, controller.signal);
        if (controller.signal.aborted) return;
        const source = agents.find((agent) => agent.agentId === saved.agentId);
        setRenamed((current) => ({ ...current, [saved.agentId]: { from: source?.name ?? action.agent.name, to: saved.name } }));
        setNotice(`Agent renamed to ${saved.name}.`);
      } else {
        await removeAgent(action.agent.agentId, controller.signal);
        if (controller.signal.aborted) return;
        setRemoved((current) => [...current, action.agent.agentId]);
        setNotice(`${action.agent.name} and its routines were deleted.`);
        if (activeAgentId === action.agent.agentId) { onNavigate?.(); router.replace("/workspace"); }
      }
      setAction(null); setBaseline(null); router.refresh();
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Couldn’t save this change. Try again.");
    } finally { inFlight.current = false; if (!controller.signal.aborted) setPhase("idle"); }
  }

  if (shown.length === 0 && !action) {
    return <><p className="px-0 py-2 text-sm text-muted-foreground">No agents yet.</p><p className="sr-only" role="status">{notice}</p></>;
  }

  return (
    <>
    <ul aria-label="Your agents" className="flex flex-col gap-0.5">
      {shown.map((agent) => (
        <li key={agent.agentId} className={`flex min-w-0 items-center rounded-md hover:bg-sidebar-accent ${activeAgentId === agent.agentId ? "bg-sidebar-accent" : ""}`}>
          <Link
            href={`/workspace/${agent.agentId}`}
            onClick={onNavigate}
            aria-current={activeAgentId === agent.agentId ? "page" : undefined}
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-2.5 text-sm transition-colors aria-[current=page]:font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
          >
            <Avatar size="sm">
              <AvatarImage src={agent.agentImage} alt="" />
              <AvatarFallback>{getProfileInitials(agent.name)}</AvatarFallback>
            </Avatar>
            <span className="min-w-0 flex-1 truncate">{agent.name}</span>
          </Link>
          <DropdownMenu>
            <DropdownMenuTrigger aria-label={`Actions for ${agent.name}`} disabled={phase === "saving"}
              className="mr-0.5 flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50">
              <MoreHorizontal size={17} aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="start" className="min-w-40">
              <DropdownMenuItem onClick={() => open("rename", agent)}><Pencil aria-hidden="true" />Rename agent</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={() => open("delete", agent)}><Trash2 aria-hidden="true" />Delete agent</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </li>
      ))}
    </ul>
    <p className="sr-only" role="status" aria-live="polite">{notice}</p>
    <Dialog open={action?.kind === "rename"} onOpenChange={(value) => { if (!value) close(); }}>
      <DialogContent showCloseButton={phase !== "saving"}>
        <DialogHeader><DialogTitle>Rename agent</DialogTitle><DialogDescription>Change the name shown in your workspace. Your settings, conversations and routines stay with this agent.</DialogDescription></DialogHeader>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <Label htmlFor="sidebar-agent-name">Agent name</Label>
          <Input id="sidebar-agent-name" value={name} onChange={(event) => { setName(event.target.value); setError(""); }} maxLength={MAX_AGENT_NAME_LENGTH}
            disabled={phase !== "idle"} aria-invalid={Boolean(error)} aria-describedby={error ? "sidebar-agent-action-error" : undefined} className="mt-2 h-11" autoFocus />
          {phase === "loading" && <p role="status" className="mt-2 text-sm text-muted-foreground">Loading saved details…</p>}
          {error && <p id="sidebar-agent-action-error" role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
          {error && action && phase === "idle" && <Button type="button" variant="link" className="mt-1 px-0" onClick={() => void loadRename(action.agent, true)}>Reload saved details</Button>}
          <DialogFooter className="mt-5">
            <Button type="button" variant="outline" disabled={phase === "saving"} onClick={close}>Cancel</Button>
            <Button type="submit" disabled={phase !== "idle" || !baseline || !name.trim()}>{phase === "saving" && <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}{phase === "saving" ? "Saving…" : "Save name"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <AlertDialog open={action?.kind === "delete"} onOpenChange={(value) => { if (!value) close(); }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Delete {action?.agent.name}?</AlertDialogTitle>
          <AlertDialogDescription>This permanently removes this agent, its conversations and all of its routines. Future scheduled runs are removed. This cannot be undone.</AlertDialogDescription></AlertDialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={phase === "saving"}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={phase === "saving"} onClick={() => void save()}>{phase === "saving" && <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}{phase === "saving" ? "Deleting…" : "Delete agent"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}
