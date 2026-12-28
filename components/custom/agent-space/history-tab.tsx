"use client";

import { useState } from "react";
import { CircleCheck, CircleX, Clock3, History, RefreshCw, TriangleAlert } from "lucide-react";
import { BrandLoader, LoadingMark } from "@/components/brand-loader";
import { useLoadingCycle } from "@/hooks/use-loading-cycle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useRoutineRuns } from "@/hooks/use-routine-runs";
import { isPendingRoutineRun } from "@/lib/routine-runs-client";
import { ROUTINE_RUN_LABELS, type RoutineRunSummary } from "@/lib/routine-run-validation";
import type { RoutineRunDetails } from "@/lib/routine-run-details";
import type { ChatArchivePage } from "@/lib/agent-chat-history";
import { AgentMarkdown } from "./agent-markdown";

type Filter = "all" | "completed" | "attention" | "pending" | "cancelled";
const time = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
const summary = (run: RoutineRunSummary) => (run.response || run.error || (run.status === "queued" ? "Waiting for the background worker." : run.status === "running" ? "Your agent is working. You can leave this page." : "This occurrence ended without a result."))
  .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[#*`_]/g, "").replace(/\s+/g, " ").trim().slice(0, 180);
const matches = (run: RoutineRunSummary, filter: Filter) => filter === "all" || filter === "completed" && run.status === "succeeded" ||
  filter === "attention" && ["blocked", "failed", "uncertain"].includes(run.status) || filter === "pending" && isPendingRoutineRun(run.status) || filter === "cancelled" && run.status === "cancelled";
const phaseLabels = { browser: "Browser", tool: "Connected tool", cleanup: "Browser cleanup", recovery: "Worker recovery" };
const recoveryLabels = { "receipt-restored": "Recorded receipt restored", interrupted: "Execution interrupted", busy: "Worker still active" };
const number = (value: number) => new Intl.NumberFormat().format(value);

function RoutineExecutionDetails({ details }: { details: RoutineRunDetails }) {
  return <div className="mt-4 space-y-5">
    {(details.steps.length > 0 || Boolean(details.omittedSteps)) && <section aria-label="Step results">
      <h5 className="font-semibold">Step results</h5>
      <ol className="mt-2 divide-y divide-border">
        {details.steps.map((step, index) => <li key={index} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2">
          <div className="min-w-0 flex-1"><p className="font-medium wrap-anywhere">{step.name.replaceAll("_", " ")}</p><p className="text-[11px] text-muted-foreground">{phaseLabels[step.phase]}</p></div>
          <span className={`text-[11px] ${step.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{ROUTINE_RUN_LABELS[step.status]}</span>
        </li>)}
      </ol>
      {!!details.omittedSteps && <p className="mt-2 text-[11px] text-muted-foreground">{number(details.omittedSteps)} additional step results were omitted from this receipt.</p>}
    </section>}
    {!!details.evidence.length && <section aria-label="Source descriptions">
      <h5 className="font-semibold">Source descriptions</h5>
      <ul className="mt-2 space-y-3">{details.evidence.map((source, index) => <li key={index}>
        <p className="wrap-anywhere">{source.detail}</p>
        <a href={source.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block min-h-11 py-2 text-[11px] text-muted-foreground underline underline-offset-4 wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2">{source.url}</a>
      </li>)}</ul>
    </section>}
    {details.usage && <section aria-label="Integration model usage">
      <h5 className="font-semibold">Integration model usage</h5>
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <dt>Model requests</dt><dd className="tabular-nums">{number(details.usage.requests)}</dd>
        <dt>Input tokens</dt><dd className="tabular-nums">{number(details.usage.inputTokens)}</dd>
        <dt>Output tokens</dt><dd className="tabular-nums">{number(details.usage.outputTokens)}</dd>
        <dt>Total tokens</dt><dd className="tabular-nums">{number(details.usage.totalTokens)}</dd>
      </dl>
      <p className="mt-2 text-[11px] text-muted-foreground">Reported for the integration and reporting model. Browser planning usage is not included.</p>
    </section>}
    {details.recovery && <section aria-label="Recovery">
      <h5 className="font-semibold">Recovery</h5>
      <p className="mt-2 font-medium">{recoveryLabels[details.recovery.status]}</p>
      <p className="mt-1 text-muted-foreground wrap-anywhere">{details.recovery.reason}</p>
    </section>}
  </div>;
}

export function RoutineHistoryList({ runs }: { runs: RoutineRunSummary[] }) {
  return <ol className="mt-4 divide-y divide-border" aria-label="Routine executions">
    {runs.map((run) => {
      const pending = isPendingRoutineRun(run.status);
      const Icon = run.status === "succeeded" ? CircleCheck : run.status === "failed" || run.status === "cancelled" ? CircleX : TriangleAlert;
      const duration = run.startedAt && run.finishedAt ? Math.max(0, Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000)) : null;
      return <li key={run.runId} data-routine-run-id={run.runId} className="py-4">
        <div className="flex items-start justify-between gap-3">
          <h4 className="min-w-0 text-[13px] font-semibold wrap-anywhere">{run.name || "Routine"}</h4>
          <span className="shrink-0 text-[11px] text-muted-foreground">{run.trigger === "manual" ? "Run now" : "Scheduled"}</span>
        </div>
        <p className="mt-2 flex items-center gap-2 text-xs font-medium">{pending ? <LoadingMark /> : <Icon size={14} aria-hidden="true" className={run.status === "failed" ? "text-destructive" : "text-muted-foreground"} />}{ROUTINE_RUN_LABELS[run.status]}</p>
        <p className="mt-1.5 flex items-center gap-2 text-[11px] leading-5 text-muted-foreground"><Clock3 size={12} aria-hidden="true" /><time dateTime={run.finishedAt || run.createdAt}>{time(run.finishedAt || run.createdAt)}</time>{duration !== null && <span>· {duration < 60 ? `${duration}s` : `${Math.floor(duration / 60)}m ${duration % 60}s`}</span>}</p>
        <p className="mt-3 text-xs leading-5 text-muted-foreground wrap-anywhere">{summary(run)}{(run.response || run.error || "").length > 180 ? "…" : ""}</p>
        <details className="mt-1 text-xs leading-5">
          <summary className="min-h-11 cursor-pointer py-3 font-medium focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2">View execution details</summary>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 border-y border-border py-3 text-[11px] text-muted-foreground">
            <dt>Queued</dt><dd><time dateTime={run.createdAt}>{time(run.createdAt)}</time></dd>
            <dt>Scheduled for</dt><dd><time dateTime={run.scheduledFor}>{time(run.scheduledFor)}</time></dd>
            <dt>Started</dt><dd>{run.startedAt ? <time dateTime={run.startedAt}>{time(run.startedAt)}</time> : "Not started"}</dd>
            <dt>Finished</dt><dd>{run.finishedAt ? <time dateTime={run.finishedAt}>{time(run.finishedAt)}</time> : "Not finished"}</dd>
          </dl>
          {run.error && <p className="mt-3 leading-5 wrap-anywhere">{run.error}</p>}
          {run.response && <div className="mt-3"><AgentMarkdown text={run.response} /></div>}
          {run.details && <RoutineExecutionDetails details={run.details} />}
          {run.status === "uncertain" && <p className="mt-3 text-muted-foreground">Check the connected service before repeating this task.</p>}
        </details>
      </li>;
    })}
  </ol>;
}

function ChatArchive({ agentId }: { agentId: string }) {
  const [archive, setArchive] = useState<ChatArchivePage>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load(cursor?: number) {
    if (loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const params = new URLSearchParams({ agentId, archive: "1" });
      if (cursor) params.set("before", String(cursor));
      const response = await fetch(`/api/agent/chat/history?${params}`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error();
      const { archive: page }: { archive: ChatArchivePage } = await response.json();
      if (!Array.isArray(page?.messages)) throw new Error();
      setArchive({ messages: cursor && archive ? [...archive.messages, ...page.messages] : page.messages, nextCursor: page.nextCursor });
    } catch { setFailed(true); }
    finally { setLoading(false); }
  }
  return <details className="mb-3 border-b border-border pb-3" onToggle={event => { if (event.currentTarget.open) void load(); }}>
    <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring">Earlier messages</summary>
    <p className="mb-3 text-xs leading-5 text-muted-foreground">Chats stay with this agent until you delete it. The agent can use earlier conversations as context.</p>
    {archive && <ol className="divide-y divide-border" aria-label="Earlier messages, newest first">
      {archive.messages.map(message => <li key={message.id} className="py-3">
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 text-xs">
          <span className="font-semibold wrap-anywhere">{message.routineName || (message.role === "user" ? "You" : "Agent")}</span>
          <time className="text-muted-foreground" dateTime={message.createdAt}>{time(message.createdAt)}</time>
        </div>
        <p className="whitespace-pre-wrap text-xs leading-5 wrap-anywhere">{message.content}</p>
      </li>)}
    </ol>}
    {loading && <p role="status" className="flex items-center gap-2 py-3 text-xs"><LoadingMark />Loading messages…</p>}
    {failed && <p role="alert" className="text-xs text-destructive">Could not load earlier messages.</p>}
    {!loading && (failed || archive?.nextCursor) && <Button variant="outline" size="sm" type="button" className="mt-2 min-h-11 w-full" onClick={() => void load(archive?.nextCursor ?? undefined)}>{failed ? "Try again" : "Load older messages"}</Button>}
    {!loading && !failed && archive?.messages.length === 0 && <p className="text-xs leading-5 text-muted-foreground">All saved messages are in the current conversation.</p>}
  </details>;
}

export function HistoryTab({ agentId, prefix }: { agentId?: string; prefix: string }) {
  const history = useRoutineRuns(agentId);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const filtered = history.runs.filter((run) => matches(run, filter) && (!query.trim() || `${run.name || "Routine"} ${run.response || ""} ${run.error || ""}`.toLowerCase().includes(query.trim().toLowerCase())));
  const { visible, ref } = useLoadingCycle(Boolean(agentId) && history.loading && !history.runs.length);
  return <div className={visible ? "relative min-h-44" : undefined}>
    {agentId && <ChatArchive key={agentId} agentId={agentId} />}
    <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-semibold">Routine history</h3><Button type="button" variant="ghost" size="icon" className="size-11" aria-label="Refresh routine history" disabled={visible || history.loading || history.loadingMore || Boolean(history.busy) || !agentId} onClick={() => void history.refresh()}><RefreshCw size={15} aria-hidden="true" /></Button></div>
    <p className="mt-1.5 text-xs leading-5 text-muted-foreground">Completed run details are kept for three days. Queued and running executions stay visible. Results in chat stay until you delete the agent.</p>
    {visible && <BrandLoader ref={ref} variant="cover" label="Loading routine history…" />}
    {!visible && <>
      {!!history.runs.length && <div className="mt-4 flex flex-col gap-2">
        <label htmlFor={`${prefix}-history-search`} className="text-xs font-medium">Find an execution</label>
        <Input id={`${prefix}-history-search`} type="search" placeholder="Search routine names or results" value={query} onChange={(event) => setQuery(event.target.value)} className="h-11 bg-background text-xs" />
        <label htmlFor={`${prefix}-history-status`} className="sr-only">Filter execution status</label>
        <select id={`${prefix}-history-status`} value={filter} onChange={(event) => setFilter(event.target.value as Filter)} className="h-11 rounded-lg border border-input bg-background px-3 text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2">
          <option value="all">All statuses</option><option value="completed">Completed</option><option value="attention">Needs attention</option><option value="pending">Queued or running</option><option value="cancelled">Cancelled</option>
        </select>
        <p className="text-[11px] text-muted-foreground">{filtered.length} of {history.runs.length} loaded executions</p>
      </div>}
      {history.error && <p role="alert" className="mt-3 text-xs leading-5 text-destructive">{history.error}</p>}
      <RoutineHistoryList runs={filtered} />
      {!history.loading && !history.error && !history.runs.length && <div className="py-7 text-center"><History size={28} className="mx-auto text-muted-foreground" strokeWidth={1.5} aria-hidden="true" /><h4 className="mt-4 text-sm font-medium">No recent executions</h4><p className="mx-auto mt-2 max-w-60 text-xs leading-5 text-muted-foreground">Run a saved routine or let its active schedule run. Its status and result will appear here.</p></div>}
      {!!history.runs.length && !filtered.length && <p role="status" className="py-5 text-xs leading-5 text-muted-foreground">No loaded executions match. Try another search or status{history.nextCursor ? ", or load more history." : "."}</p>}
      {history.nextCursor && <Button type="button" variant="outline" className="mt-3 min-h-11 w-full text-xs" disabled={history.loadingMore || Boolean(history.busy)} onClick={() => void history.loadMore()}>{history.loadingMore ? <><LoadingMark />Loading more…</> : "Load more history"}</Button>}
    </>}
  </div>;
}
