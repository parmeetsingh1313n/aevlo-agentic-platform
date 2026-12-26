"use client";

import { cloneElement, useId, useState, type ReactElement } from "react";
import { Globe, Pencil, Play, Plus, Power, RefreshCw, Trash2 } from "lucide-react";
import { BrandLoader, LoadingMark } from "@/components/brand-loader";
import { useLoadingCycle } from "@/hooks/use-loading-cycle";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useWebsiteMonitors } from "@/hooks/use-website-monitors";
import { useAgentTools } from "@/hooks/use-agent-tools";
import { parseMonitorConfig, type MonitorConfig, type MonitorSummary, type MonitorCheckSummary } from "@/lib/website-monitor";
import type { RoutineSummary } from "@/lib/agent-routines-validation";

const control = "mt-1.5 min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50";
const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const watchLabels = { "new-records": "New records", threshold: "Number threshold", "status-transition": "Status transition", "section-change": "Section change", overdue: "Overdue date" };
const statusLabels: Record<string, string> = { queued: "Queued", running: "Checking", unchanged: "Unchanged", changed: "Changed", "could-not-check": "Could not check", "reconnection-required": "Reconnect website", cancelled: "Cancelled", failed: "Failed" };

function initialConfig(): MonitorConfig {
  return { name: "", provider: "steel", targetUrl: "", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", intervalMinutes: 60,
    activeDays: [0, 1, 2, 3, 4, 5, 6], extraction: { rootSelector: "main", recordSelector: ".record", identityField: "id", fields: [{ name: "id", selector: "[data-id]", kind: "text", attribute: "text" }] },
    watch: { type: "new-records" }, evaluation: { mode: "fixed" }, notification: { tools: [] }, limits: { timeoutSeconds: 120, maxRecords: 100 } };
}
function Field({ title, children }: { title: string; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  return <div className="min-w-0"><label htmlFor={id} className="block text-xs font-medium">{title}</label>{cloneElement(children, { id })}</div>;
}
function date(value: string | null | undefined, timezone: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return "Not scheduled";
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(value));
}

function MonitorEditor({ agentId, monitor, routines, disabled, onSave, onCancel }: { agentId?: string; monitor?: MonitorSummary; routines: RoutineSummary[]; disabled: boolean;
  onSave: (config: MonitorConfig, conversion?: { routineId: string; expectedVersion: string }) => Promise<boolean>; onCancel: () => void }) {
  const [config, setConfig] = useState<MonitorConfig>(() => monitor?.config ?? initialConfig());
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const tools = useAgentTools(agentId);
  const browserRoutines = routines.filter(routine => routine.browser);
  const update = (patch: Partial<MonitorConfig>) => setConfig(current => ({ ...current, ...patch }));
  const extraction = (patch: Partial<MonitorConfig["extraction"]>) => update({ extraction: { ...config.extraction, ...patch } });
  const changeField = (index: number, patch: Partial<MonitorConfig["extraction"]["fields"][number]>) => extraction({ fields: config.extraction.fields.map((item, at) => at === index ? { ...item, ...patch } : item) });
  const setWatch = (type: MonitorConfig["watch"]["type"]) => {
    const field = config.extraction.fields.find(item => item.kind === (type === "overdue" ? "datetime" : type === "threshold" ? "number" : "text"))?.name || config.extraction.identityField;
    update({ watch: type === "threshold" ? { type, field, operator: "gt", value: 0 } : type === "status-transition" ? { type, field, to: "" } : type === "overdue" ? { type, field, graceMinutes: 0 } : { type } });
  };
  const save = async () => {
    const parsed = parseMonitorConfig(config);
    if (!parsed) { setError("Check the website URL, field selectors, matching field types, schedule and limits before saving."); return; }
    const routine = browserRoutines.find(item => item.routineId === source);
    if (source && !routine) { setError("Reload the saved routine before converting it."); return; }
    setError("");
    if (await onSave(parsed, routine ? { routineId: routine.routineId, expectedVersion: routine.version } : undefined)) onCancel();
  };
  const watch = config.watch;
  const notificationTools = tools.state.tools.filter(tool => (["gmail", "slack"].includes(tool.slug) && tool.isActive) || config.notification.tools.includes(tool.slug));
  const text = (title: string, value: string, onChange: (value: string) => void, required = false, type = "text") => <Field title={title}><input className={control} type={type} step={type === "number" ? "any" : undefined} required={required} value={value} onChange={event => onChange(event.target.value)} /></Field>;
  return <form aria-label={monitor ? "Edit website monitor" : "Create website monitor"} className="mt-5 border-y border-border py-5" onSubmit={event => { event.preventDefault(); void save(); }}>
    <h4 className="text-sm font-semibold">{monitor ? `Edit ${monitor.name}` : "Create website monitor"}</h4>
    <p className="mt-2 text-xs leading-5 text-muted-foreground">Save the website and condition, preview two fresh reads, then activate background checks.</p>
    <fieldset disabled={disabled} className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">
      {!monitor && <div className="sm:col-span-2"><Field title="Monitor source"><select className={control} value={source} onChange={event => {
        setSource(event.target.value); const routine = browserRoutines.find(item => item.routineId === event.target.value);
        if (routine) update({ name: routine.name, provider: routine.browser!.provider, targetUrl: routine.browser!.binding?.websiteUrl ?? "", timezone: routine.schedule.timezone });
      }}><option value="">New standalone monitor</option>{browserRoutines.map(routine => <option key={routine.routineId} value={routine.routineId}>Convert {routine.name}</option>)}</select></Field>
        {source && <p className="mt-2 text-xs leading-5 text-muted-foreground">Conversion preserves routine history, stops its old schedule and pending work, and replaces its instructions with this monitor.</p>}</div>}
      {text("Monitor name", config.name, name => update({ name }), true)}
      <Field title="Browser provider"><select className={control} value={config.provider} onChange={event => update({ provider: event.target.value as MonitorConfig["provider"] })}><option value="steel">Cloud Steel</option><option value="playwright">Local Playwright</option></select></Field>
      <div className="sm:col-span-2">{text("Website URL", config.targetUrl, targetUrl => update({ targetUrl }), true, "url")}</div>
      <Field title="Watch condition"><select className={control} value={watch.type} onChange={event => setWatch(event.target.value as MonitorConfig["watch"]["type"])}>{Object.entries(watchLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      {"field" in watch && <Field title="Condition field"><select className={control} value={watch.field} onChange={event => update({ watch: { ...watch, field: event.target.value } })}>{config.extraction.fields.map((field, index) => <option key={index} value={field.name}>{field.name || "Unnamed field"} ({field.kind})</option>)}</select></Field>}
      {watch.type === "threshold" && <><Field title="Comparison"><select className={control} value={watch.operator} onChange={event => update({ watch: { ...watch, operator: event.target.value as typeof watch.operator } })}>{[["gt", "Greater than"], ["gte", "At least"], ["lt", "Less than"], ["lte", "At most"], ["eq", "Equals"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>{text("Threshold value", String(watch.value), value => update({ watch: { ...watch, value: Number(value) } }), true, "number")}</>}
      {watch.type === "status-transition" && <>{text("Previous status (optional)", watch.from ?? "", from => update({ watch: { ...watch, from: from || undefined } }))}{text("New status", watch.to, to => update({ watch: { ...watch, to } }), true)}</>}
      {watch.type === "section-change" && text("Compared fields (comma separated, optional)", watch.fields?.join(", ") ?? "", fields => update({ watch: { ...watch, fields: fields ? fields.split(",").map(item => item.trim()) : undefined } }))}
      {watch.type === "overdue" && text("Grace period in minutes", String(watch.graceMinutes ?? 0), value => update({ watch: { ...watch, graceMinutes: Number(value) } }), true, "number")}
    </fieldset>
    <fieldset disabled={disabled} className="mt-6 min-w-0"><legend className="text-xs font-semibold">Website extraction</legend><p className="mt-2 text-xs leading-5 text-muted-foreground">CSS selectors read the page. Each record needs a unique, stable identity. A single section can omit the record selector.</p>
      <div className="mt-3 grid min-w-0 gap-4 sm:grid-cols-2">{text("Root selector", config.extraction.rootSelector, rootSelector => extraction({ rootSelector }), true)}{text("Record selector (optional)", config.extraction.recordSelector ?? "", recordSelector => extraction({ recordSelector: recordSelector || undefined }))}</div>
      <div className="mt-4 space-y-4">{config.extraction.fields.map((field, index) => <div key={index} className="grid min-w-0 gap-3 border-t border-border pt-4 sm:grid-cols-2">
        {text(`Field ${index + 1} name`, field.name, name => changeField(index, { name }), true)}
        {text(`Field ${index + 1} selector`, field.selector, selector => changeField(index, { selector }), true)}
        <Field title={`Field ${index + 1} type`}><select className={control} value={field.kind} onChange={event => changeField(index, { kind: event.target.value as typeof field.kind })}><option value="text">Text</option><option value="number">Number</option><option value="datetime">Date and time</option></select></Field>
        <Field title={`Field ${index + 1} value source`}><select className={control} value={field.attribute ?? "text"} onChange={event => changeField(index, { attribute: event.target.value as typeof field.attribute })}>{["text", "href", "datetime", "data-value", "value"].map(value => <option key={value} value={value}>{value}</option>)}</select></Field>
        <Button type="button" variant="ghost" className="min-h-11 justify-self-start text-xs" disabled={config.extraction.fields.length <= 1} onClick={() => extraction({ fields: config.extraction.fields.filter((_, at) => at !== index) })}><Trash2 size={13} aria-hidden="true" />Remove field {index + 1}</Button>
      </div>)}</div>
      <Button type="button" variant="outline" className="mt-3 min-h-11 text-xs" disabled={config.extraction.fields.length >= 16} onClick={() => extraction({ fields: [...config.extraction.fields, { name: `field${config.extraction.fields.length + 1}`, selector: "", kind: "text" }] })}><Plus size={13} aria-hidden="true" />Add field</Button>
      <div className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2"><Field title="Identity field"><select className={control} value={config.extraction.identityField} onChange={event => extraction({ identityField: event.target.value })}>{config.extraction.fields.map((field, index) => <option key={index} value={field.name}>{field.name || "Unnamed field"}</option>)}</select></Field>{text("Signed-in page text (optional)", config.extraction.authenticationText ?? "", authenticationText => extraction({ authenticationText: authenticationText || undefined }))}<div className="sm:col-span-2">{text("Confirmed empty page text (optional)", config.extraction.emptyText ?? "", emptyText => extraction({ emptyText: emptyText || undefined }))}<p className="mt-2 text-xs leading-5 text-muted-foreground">An empty result is valid only when this text is present.</p></div></div>
    </fieldset>
    <fieldset disabled={disabled} className="mt-6 min-w-0"><legend className="text-xs font-semibold">Check schedule</legend><div className="mt-3 grid min-w-0 gap-4 sm:grid-cols-2"><Field title="Interval in minutes"><input className={control} type="number" required min={5} max={10080} value={config.intervalMinutes} onChange={event => update({ intervalMinutes: Number(event.target.value) })} /></Field>{text("Time zone", config.timezone, timezone => update({ timezone }), true)}</div>
      <fieldset className="mt-4"><legend className="text-xs font-medium">Active days</legend><div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">{days.map((day, index) => <label key={day} className="flex min-h-11 cursor-pointer items-center gap-2 text-xs"><input className="size-4 accent-primary" type="checkbox" checked={config.activeDays.includes(index)} onChange={event => update({ activeDays: event.target.checked ? [...config.activeDays, index].sort() : config.activeDays.filter(value => value !== index) })} />{day}</label>)}</div></fieldset>
      <label className="mt-2 flex min-h-11 items-center gap-2 text-xs"><input className="size-4 accent-primary" type="checkbox" checked={Boolean(config.activeHours)} onChange={event => update({ activeHours: event.target.checked ? { start: "09:00", end: "17:00" } : undefined })} />Limit checks to local hours</label>
      {config.activeHours && <div className="mt-2 grid gap-4 sm:grid-cols-2">{text("Start time", config.activeHours.start, start => update({ activeHours: { ...config.activeHours!, start } }), true, "time")}{text("End time", config.activeHours.end, end => update({ activeHours: { ...config.activeHours!, end } }), true, "time")}</div>}
    </fieldset>
    <fieldset disabled={disabled} className="mt-6 min-w-0"><legend className="text-xs font-semibold">Evaluation and notifications</legend><div className="mt-3"><Field title="Evaluation"><select className={control} value={config.evaluation.mode} onChange={event => update({ evaluation: event.target.value === "ai" ? { mode: "ai", instructions: "" } : { mode: "fixed" } })}><option value="fixed">Fixed condition</option><option value="ai">Own AI model review</option></select></Field></div>
      {config.evaluation.mode === "ai" && <div className="mt-4"><Field title="AI review instructions"><textarea className={control} rows={3} required maxLength={4000} value={config.evaluation.instructions ?? ""} onChange={event => update({ evaluation: { mode: "ai", instructions: event.target.value } })} /></Field><p className="mt-2 text-xs leading-5 text-muted-foreground">Reviews valid extracted data with your model. Browser actions and connected tools are unavailable to the review.</p></div>}
      <p className="mt-4 text-xs leading-5 text-muted-foreground">Matched changes appear in chat. Optional send-only delivery supports enabled Gmail and Slack connections.</p>
      {tools.loading ? <p role="status" className="mt-2 flex items-center gap-2 text-xs"><LoadingMark />Loading notification tools…</p> : notificationTools.map(tool => <label key={tool.slug} className="mt-1 flex min-h-11 items-center gap-2 text-xs"><input className="size-4 accent-primary" type="checkbox" checked={config.notification.tools.includes(tool.slug)} onChange={event => update({ notification: { tools: event.target.checked ? [...config.notification.tools, tool.slug] : config.notification.tools.filter(value => value !== tool.slug) } })} />{tool.name}{!["gmail", "slack"].includes(tool.slug) ? " (delivery unsupported)" : !tool.isActive ? " (currently disabled)" : ""}</label>)}
      {!tools.loading && !notificationTools.length && <p className="mt-2 text-xs leading-5 text-muted-foreground">Enable and connect Gmail or Slack in Integrations to use optional delivery.</p>}
      {tools.error && <p role="alert" className="mt-2 text-xs leading-5 text-destructive">{tools.error}</p>}
      <div className="mt-4 grid gap-4 sm:grid-cols-2"><Field title="Check timeout in seconds"><input className={control} type="number" min={30} max={900} required value={config.limits.timeoutSeconds} onChange={event => update({ limits: { ...config.limits, timeoutSeconds: Number(event.target.value) } })} /></Field><Field title="Maximum records"><input className={control} type="number" min={1} max={500} required value={config.limits.maxRecords} onChange={event => update({ limits: { ...config.limits, maxRecords: Number(event.target.value) } })} /></Field></div>
    </fieldset>
    {error && <p role="alert" className="mt-4 text-xs leading-5 text-destructive">{error}</p>}
    <p className="mt-5 text-xs leading-5 text-muted-foreground">{monitor ? "Saving pauses this monitor and requires a new preview before activation." : "This monitor will be saved inactive."}</p>
    <div className="mt-3 flex flex-wrap gap-2"><Button type="submit" className="min-h-11 text-xs" disabled={disabled}>{disabled ? "Saving…" : monitor ? "Save and pause monitor" : "Save inactive monitor"}</Button><Button type="button" variant="ghost" className="min-h-11 text-xs" disabled={disabled} onClick={onCancel}>Cancel</Button></div>
  </form>;
}

function CheckHistory({ checks, timezone, load }: { checks?: MonitorCheckSummary[]; timezone: string; load: () => Promise<void> }) {
  const [loading, setLoading] = useState(false);
  return <details className="text-xs leading-5" onToggle={async event => {
    if (!event.currentTarget.open || loading) return;
    setLoading(true);
    try { await load(); }
    finally { setLoading(false); }
  }}>
    <summary className="min-h-11 cursor-pointer py-3 font-medium">View check and delivery history</summary>
    <p className="text-muted-foreground">Check metadata is kept for 30 days. The baseline remains available independently.</p>
    {!checks && loading && <p role="status" className="mt-2 flex items-center gap-2 text-xs text-muted-foreground"><LoadingMark />Loading check history…</p>}
    {checks?.length === 0 && <p className="mt-2 text-xs text-muted-foreground">No checks recorded yet.</p>}
    {!!checks?.length && <ol className="mt-2 divide-y divide-border">{checks.map(check => {
      return <li key={check.checkId} className="py-3 text-xs leading-5"><p className="font-medium">{statusLabels[check.status] ?? check.status}</p><p className="mt-1 text-muted-foreground">{date(check.scheduledFor, timezone)}</p>{check.message && <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{check.message}</p>}{check.deliveryStatus && <p className="mt-1 text-muted-foreground">Delivery: {check.deliveryStatus}</p>}{check.deliveryMessage && <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{check.deliveryMessage}</p>}</li>;
    })}</ol>}
  </details>;
}

export function WebsiteMonitors({ agentId, routines, onConverted, editDisabled = false, loadingRoutines = false }: { agentId?: string; routines: RoutineSummary[]; onConverted: () => void; editDisabled?: boolean; loadingRoutines?: boolean }) {
  const monitoring = useWebsiteMonitors(agentId);
  const [editor, setEditor] = useState<{ agentId?: string; monitor?: MonitorSummary } | null>(null);
  const [deletion, setDeletion] = useState<{ agentId?: string; monitor: MonitorSummary } | null>(null);
  const [accepted, setAccepted] = useState<{ agentId?: string; monitorId: string } | null>(null);
  const { visible, ref } = useLoadingCycle(!loadingRoutines && monitoring.loading);
  const blocked = visible || Boolean(monitoring.busy);
  const deleting = deletion && deletion.agentId === agentId ? deletion.monitor : null;
  const action = async (monitor: MonitorSummary, kind: "preview" | "activate" | "pause" | "check-now") => {
    setAccepted(null); if (await monitoring.action(monitor, kind) && kind === "check-now") { setAccepted({ agentId, monitorId: monitor.monitorId }); void monitoring.history(monitor.monitorId); }
  };
  // Load in parallel and let the routines animation finish before showing this section.
  if (loadingRoutines) return null;
  return <section aria-label="Website monitoring" className="relative mt-7 min-h-44 border-t border-border pt-6">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">Website monitoring</h3><div className="flex gap-1"><Button type="button" variant="ghost" size="icon" className="size-11" aria-label="Refresh website monitors" disabled={blocked || !agentId} onClick={() => void monitoring.refresh()}><RefreshCw size={15} aria-hidden="true" /></Button><Button type="button" variant="outline" className="min-h-11 text-xs" disabled={blocked || !agentId || editDisabled} onClick={() => setEditor({ agentId })}><Plus size={13} aria-hidden="true" />Create monitor</Button></div></div>
    <p className="mt-2 text-xs leading-5 text-muted-foreground">Watch a website for new records, thresholds, status changes, section changes or overdue dates. Checks run in the background; unchanged results stay out of chat.</p>
    {visible && <BrandLoader ref={ref} variant="cover" label="Loading website monitors…" />}
    {!visible && <>
      {monitoring.error && <p role="alert" className="mt-3 text-xs leading-5 text-destructive">{monitoring.error}</p>}
      {editor && editor.agentId === agentId && <MonitorEditor key={editor.monitor?.monitorId ?? "new"} agentId={agentId} monitor={editor.monitor} routines={routines} disabled={blocked || editDisabled} onCancel={() => setEditor(null)} onSave={async (config, conversion) => { const okay = editor.monitor ? await monitoring.edit(editor.monitor, config) : await monitoring.create(config, conversion); if (okay && conversion) onConverted(); return okay; }} />}
      {monitoring.monitors.length > 0 && <ul aria-label="Website monitors" className="mt-2 divide-y divide-border">{monitoring.monitors.map(monitor => <li key={monitor.monitorId} className="py-5">
        <div className="flex items-start justify-between gap-3"><h4 className="min-w-0 text-[13px] font-semibold wrap-anywhere">{monitor.name}</h4><p className="shrink-0 text-xs text-muted-foreground">{monitor.isActive ? "Active" : "Inactive"}</p></div>
        <p className="mt-2 text-xs leading-5 wrap-anywhere">{monitor.config.targetUrl}</p><p className="mt-2 text-xs leading-5 text-muted-foreground">{monitor.config.provider === "steel" ? "Cloud Steel" : "Local Playwright"} · {watchLabels[monitor.config.watch.type]} · Every {monitor.config.intervalMinutes} minutes</p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{monitor.config.activeDays.map(day => days[day]).join(", ")}{monitor.config.activeHours && ` · ${monitor.config.activeHours.start}–${monitor.config.activeHours.end}`} · {monitor.config.timezone}<br />Next check: {date(monitor.nextCheckAt, monitor.config.timezone)}</p>
        <p className="mt-3 text-xs font-medium">{monitor.previewReady ? "Ready to activate" : "Preview required before activation"}</p>{monitor.lastCheck && <p className="mt-1 text-xs leading-5 text-muted-foreground">Last check: {statusLabels[monitor.lastCheck.status] ?? monitor.lastCheck.status}</p>}
        {accepted && accepted.agentId === agentId && accepted.monitorId === monitor.monitorId && <p role="status" className="mt-2 text-xs leading-5">Check queued. You can leave this page and review its result in history.</p>}
        {monitoring.busy === monitor.monitorId && <p role="status" className="mt-2 flex items-center gap-2 text-xs"><LoadingMark />Updating monitor…</p>}
        <details className="mt-2 text-xs leading-5"><summary className="min-h-11 cursor-pointer py-3 font-medium">View baseline</summary>{(monitor.previewSnapshot ?? monitor.baseline) ? <><p className="text-muted-foreground">{(monitor.previewSnapshot ?? monitor.baseline)!.records.length} records · {date((monitor.previewSnapshot ?? monitor.baseline)!.observedAt, monitor.config.timezone)}</p><ul className="mt-2 space-y-2">{(monitor.previewSnapshot ?? monitor.baseline)!.records.slice(0, 5).map(record => <li key={record.id} className="wrap-anywhere"><span className="font-medium">{record.id}</span><p>{Object.entries(record.values).map(([key, value]) => `${key}: ${value}`).join(" · ")}</p></li>)}</ul>{(monitor.previewSnapshot ?? monitor.baseline)!.records.length > 5 && <p className="mt-2 text-muted-foreground">Showing the first five records.</p>}</> : <p className="text-muted-foreground">No validated baseline yet. Preview this monitor to collect it.</p>}</details>
        <CheckHistory checks={monitoring.checks[monitor.monitorId]} timezone={monitor.config.timezone} load={() => monitoring.history(monitor.monitorId)} />
        <div className="mt-2 flex flex-wrap gap-2"><Button type="button" variant="outline" className="min-h-11 text-xs" aria-label={`Preview ${monitor.name}`} disabled={blocked || editDisabled || monitor.isActive} onClick={() => void action(monitor, "preview")}><Globe size={13} aria-hidden="true" />Preview</Button><Button type="button" variant="outline" className="min-h-11 text-xs" aria-label={`${monitor.isActive ? "Pause" : "Activate"} ${monitor.name}`} disabled={blocked || editDisabled || !monitor.isActive && !monitor.previewReady} onClick={() => void action(monitor, monitor.isActive ? "pause" : "activate")}><Power size={13} aria-hidden="true" />{monitor.isActive ? "Pause" : "Activate"}</Button><Button type="button" variant="outline" className="min-h-11 text-xs" aria-label={`Check ${monitor.name} now`} disabled={blocked || !monitor.isActive} onClick={() => void action(monitor, "check-now")}><Play size={13} aria-hidden="true" />Check now</Button><Button type="button" variant="outline" className="min-h-11 text-xs" aria-label={`Edit ${monitor.name}`} disabled={blocked || editDisabled} onClick={() => setEditor({ agentId, monitor })}><Pencil size={13} aria-hidden="true" />Edit</Button><Button type="button" variant="ghost" className="min-h-11 text-xs text-destructive" aria-label={`Delete ${monitor.name}`} disabled={blocked} onClick={() => setDeletion({ agentId, monitor })}><Trash2 size={13} aria-hidden="true" />Delete</Button></div>
      </li>)}</ul>}
      {!monitoring.error && !monitoring.monitors.length && !(editor && editor.agentId === agentId) && <p className="py-6 text-xs leading-5 text-muted-foreground">No website monitors yet</p>}
    </>}
    <AlertDialog open={Boolean(deleting)} onOpenChange={open => { if (!open && !monitoring.busy) setDeletion(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle><AlertDialogDescription>This removes the monitor and cancels pending checks. Existing routine history remains available. This cannot be undone.</AlertDialogDescription></AlertDialogHeader>{monitoring.error && <p role="alert" className="text-xs text-destructive">{monitoring.error}</p>}<AlertDialogFooter><AlertDialogCancel className="min-h-11" disabled={Boolean(monitoring.busy)}>Cancel</AlertDialogCancel><Button type="button" variant="destructive" className="min-h-11" disabled={Boolean(monitoring.busy)} onClick={async () => { if (deleting && await monitoring.remove(deleting)) setDeletion(null); }}>{monitoring.busy ? "Deleting…" : "Delete monitor"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </section>;
}
