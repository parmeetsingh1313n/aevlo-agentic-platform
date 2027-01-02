"use client";

import { useId, useRef } from "react";
import { LoadingMark } from "@/components/brand-loader";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAgentRoutines } from "@/hooks/use-agent-routines";
import { useAgentTools } from "@/hooks/use-agent-tools";
import { routineDraftSchema, routineSignInNote, withRoutineSignInNote, type RoutineBrowser, type RoutineProposal } from "@/lib/agent-routine";
import { AgentRoutineCard } from "./agent-routine-card";
import styles from "./agent-routine-composer-dialog.module.css";
import type { BrowserRoutineCapture } from "@/lib/routine-capture";
import type { PrivateLogin } from "@/lib/private-login";

type LoginProps = { initialPrivateLogin?: PrivateLogin; onClearLogin?: () => void };

function RoutineDraftFields({ agentId, draft, onDraftChange, initialPrivateLogin, onClearLogin }: LoginProps & {
  agentId: string; draft: RoutineProposal; onDraftChange: (draft: RoutineProposal) => void;
}) {
  const fieldId = useId();
  const tools = useAgentTools(agentId);
  const records = useAgentRoutines(agentId);
  const browserPreference = useRef<RoutineBrowser>(draft.browser ?? { provider: "steel", maxActions: 28, timeoutSeconds: 300 });
  const saved = records.routines.some((routine) => routine.routineId === draft.id);
  const locked = saved || Boolean(records.busy);
  const update = (next: RoutineProposal) => {
    if (next.browser) browserPreference.current = next.browser;
    onDraftChange(next);
  };
  const valid = routineDraftSchema.safeParse({ name: draft.name, goal: draft.goal, instructions: draft.instructions,
    schedule: draft.schedule, tools: draft.tools.map(({ slug, reason }) => ({ slug, reason })),
    ...(draft.browser ? { browser: draft.browser } : {}) }).success;
  const availableTools = tools.state.tools.filter((tool) => tool.isActive);
  return <>
    <div className={styles.fields}>
      <label htmlFor={`${fieldId}-name`}><span>Routine name</span><input id={`${fieldId}-name`} value={draft.name} maxLength={120} disabled={locked}
        onChange={(event) => update({ ...draft, name: event.target.value })} /></label>
      <label htmlFor={`${fieldId}-goal`}><span>Goal</span><textarea id={`${fieldId}-goal`} value={draft.goal} rows={2} maxLength={1000} disabled={locked}
        placeholder="What should this routine accomplish?" onChange={(event) => update({ ...draft, goal: event.target.value })} /></label>
      <label htmlFor={`${fieldId}-instructions`}><span>Instructions</span><textarea id={`${fieldId}-instructions`} value={routineSignInNote(draft.instructions) ? withRoutineSignInNote(draft.instructions, "") : draft.instructions} rows={4} maxLength={4000} disabled={locked}
        placeholder="Describe the work and how to verify the result." onChange={(event) => update({ ...draft, instructions: event.target.value })} /></label>
      <label htmlFor={`${fieldId}-workflow`}><span>Workflow</span><select id={`${fieldId}-workflow`} value={draft.browser ? "browser" : "tools"} disabled={locked}
        onChange={(event) => {
          const next = { ...draft };
          if (event.target.value === "browser") next.browser = { ...browserPreference.current };
          else {
            delete next.browser;
            onClearLogin?.();
            if (routineSignInNote(next.instructions)) next.instructions = withRoutineSignInNote(next.instructions, "");
          }
          update(next);
        }}><option value="tools">Connected tools</option><option value="browser">Website work</option></select></label>
      {!draft.browser && !locked && <p className={styles.hint}>Choose Website work to add a sign-in note or a private login.</p>}
    </div>
    <fieldset className={styles.tools} disabled={locked}>
      <legend>Required connected tools <span>(optional)</span></legend>
      <p className={styles.hint}>Select up to seven integrations. Enable and connect each selected tool before creating the routine.</p>
      {tools.loading ? <p className={`${styles.hint} flex items-center gap-2`} role="status"><LoadingMark />Loading integrations…</p> : availableTools.length ? availableTools.map((tool) => {
        const selected = draft.tools.some((item) => item.slug === tool.slug);
        return <label key={tool.slug} className={styles.tool}><input type="checkbox" checked={selected} disabled={!selected && draft.tools.length >= 7}
          onChange={(event) => update({ ...draft, tools: event.target.checked ? [...draft.tools, { slug: tool.slug, name: tool.name,
            description: tool.description, reason: "Use this integration for the routine's reviewed instructions." }] : draft.tools.filter((item) => item.slug !== tool.slug) })} />
          <span>{tool.name}<small>{tool.enabled && tool.connected ? "Connected and enabled" : "Connection or enablement required"}</small></span></label>;
      }) : <p className={styles.hint}>No integrations are available for this agent.</p>}
      {tools.error && <p className={styles.error} role="alert">{tools.error}</p>}
    </fieldset>
    <p className={styles.hint}>Review the date, time and time zone. Open Schedule options to change them or set a repeat schedule.</p>
    <AgentRoutineCard key={`${draft.id}:${Boolean(draft.browser)}`} routine={draft} agentId={agentId} saveDisabled={!valid}
      initialPrivateLogin={initialPrivateLogin} onSaved={onClearLogin} onDraftChange={update} />
    {!valid && !saved && <p className={styles.hint}>Complete the name, goal, instructions, schedule and any website binding before creating this routine.</p>}
  </>;
}

export function AgentRoutineComposerDialog({ agentId, draft, capture, onDraftChange, onOpenChange, initialPrivateLogin, onClearLogin }: LoginProps & {
  agentId: string; draft: RoutineProposal | null; capture?: BrowserRoutineCapture | null; onDraftChange: (draft: RoutineProposal) => void; onOpenChange: (open: boolean) => void;
}) {
  return <Dialog open={Boolean(draft)} onOpenChange={onOpenChange}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
      <DialogHeader className="pr-8">
        <DialogTitle>Schedule routine</DialogTitle>
        <DialogDescription>Customize the work and schedule. Create saves an inactive routine; activate it in Schedule when ready.</DialogDescription>
      </DialogHeader>
      {capture && draft?.id === capture.id && <div className="rounded-md border border-border p-3 text-sm" data-routine-capture-review={capture.id}>
        <p className="font-medium">Review this verified browser task</p>
        <p className="mt-1 text-muted-foreground">Review the current instructions and website before reuse. Add any reusable inputs and enter the visible text that confirms success below before creating the routine.</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">{capture.evidence.map((entry, index) => <li key={`${entry.url}:${index}`}>{entry.detail} <span className="break-all">({entry.url})</span></li>)}</ul>
      </div>}
      {draft && <RoutineDraftFields key={draft.id} agentId={agentId} draft={draft} onDraftChange={onDraftChange}
        initialPrivateLogin={initialPrivateLogin} onClearLogin={onClearLogin} />}
    </DialogContent>
  </Dialog>;
}
