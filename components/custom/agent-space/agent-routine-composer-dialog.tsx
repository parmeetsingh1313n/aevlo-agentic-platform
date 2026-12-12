"use client";

import { useId, useRef } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAgentRoutines } from "@/hooks/use-agent-routines";
import { useAgentTools } from "@/hooks/use-agent-tools";
import { routineDraftSchema, type RoutineBrowser, type RoutineProposal } from "@/lib/agent-routine";
import { AgentRoutineCard } from "./agent-routine-card";
import styles from "./agent-routine-composer-dialog.module.css";

function RoutineDraftFields({ agentId, draft, onDraftChange }: {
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
      <label htmlFor={`${fieldId}-instructions`}><span>Instructions</span><textarea id={`${fieldId}-instructions`} value={draft.instructions} rows={4} maxLength={4000} disabled={locked}
        placeholder="Describe the work and how to verify the result." onChange={(event) => update({ ...draft, instructions: event.target.value })} /></label>
      <label htmlFor={`${fieldId}-workflow`}><span>Workflow</span><select id={`${fieldId}-workflow`} value={draft.browser ? "browser" : "tools"} disabled={locked}
        onChange={(event) => {
          const next = { ...draft };
          if (event.target.value === "browser") next.browser = { ...browserPreference.current };
          else delete next.browser;
          update(next);
        }}><option value="tools">Connected tools</option><option value="browser">Website work</option></select></label>
    </div>
    <fieldset className={styles.tools} disabled={locked}>
      <legend>Required connected tools <span>(optional)</span></legend>
      <p className={styles.hint}>Select up to seven integrations. Enable and connect each selected tool before creating the routine.</p>
      {tools.loading ? <p className={styles.hint} role="status">Loading integrations…</p> : availableTools.length ? availableTools.map((tool) => {
        const selected = draft.tools.some((item) => item.slug === tool.slug);
        return <label key={tool.slug} className={styles.tool}><input type="checkbox" checked={selected} disabled={!selected && draft.tools.length >= 7}
          onChange={(event) => update({ ...draft, tools: event.target.checked ? [...draft.tools, { slug: tool.slug, name: tool.name,
            description: tool.description, reason: "Use this integration for the routine's reviewed instructions." }] : draft.tools.filter((item) => item.slug !== tool.slug) })} />
          <span>{tool.name}<small>{tool.enabled && tool.connected ? "Connected and enabled" : "Connection or enablement required"}</small></span></label>;
      }) : <p className={styles.hint}>No integrations are available for this agent.</p>}
      {tools.error && <p className={styles.error} role="alert">{tools.error}</p>}
    </fieldset>
    <p className={styles.hint}>Review the frequency, date and time below. New drafts start with a one-time schedule.</p>
    <AgentRoutineCard key={`${draft.id}:${Boolean(draft.browser)}`} routine={draft} agentId={agentId} saveDisabled={!valid} onDraftChange={update} />
    {!valid && !saved && <p className={styles.hint}>Complete the name, goal, instructions, schedule and any website binding before creating this routine.</p>}
  </>;
}

export function AgentRoutineComposerDialog({ agentId, draft, onDraftChange, onOpenChange }: {
  agentId: string; draft: RoutineProposal | null; onDraftChange: (draft: RoutineProposal) => void; onOpenChange: (open: boolean) => void;
}) {
  return <Dialog open={Boolean(draft)} onOpenChange={onOpenChange}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
      <DialogHeader className="pr-8">
        <DialogTitle>Schedule routine</DialogTitle>
        <DialogDescription>Customize the work and schedule. Create saves an inactive routine; activate it in Schedule when ready.</DialogDescription>
      </DialogHeader>
      {draft && <RoutineDraftFields key={draft.id} agentId={agentId} draft={draft} onDraftChange={onDraftChange} />}
    </DialogContent>
  </Dialog>;
}
