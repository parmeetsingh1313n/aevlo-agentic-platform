"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { BookOpen, Brain, Check, CircleAlert, Pencil, Pin, PinOff, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type { AgentMemoryItem, AgentMemorySnapshot, MemoryAction, MemoryCategory } from "@/lib/agent-memory-profile";
import { memoryMatchTerms } from "@/lib/memory-match-terms";
import styles from "./memory-manager.module.css";

const categories: Record<MemoryCategory, string> = {
  preference: "Preference", fact: "Fact", goal: "Goal", constraint: "Constraint",
};
type Page = "Saved" | "Review" | "Chat context" | "Settings";
type Editor = { item?: AgentMemoryItem; text: string; category: MemoryCategory; pinned: boolean; replaceId?: string };
type Confirmation = { label: string; detail: string; action: MemoryAction };
const date = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });

type MemoryProps = { agentId: string; onReview?: (pending: boolean) => void };

function RemoveMemory({ item, disabled, busy, cancel, save }: {
  item: AgentMemoryItem; disabled: boolean; busy: boolean; cancel: () => void;
  save: (action: MemoryAction, notice: string) => void;
}) {
  const [forget, setForget] = useState(false);
  const [other, setOther] = useState("");
  const aliases = other.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const invalid = aliases.length > 5 || aliases.some(text => text.length < 3 || text.length > 80 || !memoryMatchTerms(text).length);
  const options = [
    ["Delete memory only", "Remove this entry. Older chats and recaps can still influence replies."],
    ["Forget everywhere", "Keep matching details from old chats, recaps and browser summaries out of this agent’s future replies and memory suggestions."],
  ];
  return <div className={styles.confirm}>
    <h3>Remove this memory?</h3>
    <blockquote>{item.text}</blockquote>
    <fieldset className={styles.removal} disabled={disabled}>
      <legend className="sr-only">How should this agent handle older mentions?</legend>
      {options.map(([label, hint], i) => <label key={label}>
        <input type="radio" name="removal" aria-label={label} aria-describedby={"removal-hint-" + i}
          checked={forget === Boolean(i)} onChange={() => setForget(Boolean(i))} />
        <span><strong>{label}</strong><span id={"removal-hint-" + i}>{hint}</span></span>
      </label>)}
    </fieldset>
    {forget && <div className={styles.wording}>
      <p>Match these words together<span className={styles.terms}>{memoryMatchTerms(item.text).join(" · ")}</span></p>
      <label htmlFor="forget-aliases">Other wording <span>(optional)</span></label>
      <textarea id="forget-aliases" aria-label="Other wording" aria-describedby="alias-hint" rows={2} maxLength={404}
        value={other} readOnly={disabled} onChange={event => setOther(event.target.value)} />
      <p id="alias-hint" aria-live="polite">{invalid ? "Use up to 5 lines of 3–80 characters each." :
        "Add up to 5 alternate phrases, one per line. Different wording may otherwise be missed."}</p>
    </div>}
    <p>Original messages stay visible to you.{forget && " This filter also blocks saving matches again. A new message can still use the detail for that turn. Replies in progress may use earlier context."}</p>
    <div className={styles.actions}>
      <Button variant="outline" disabled={busy} onClick={cancel}>Cancel</Button>
      <Button variant="destructive" disabled={disabled || forget && invalid} onClick={() => forget
        ? save({ action: "forget", id: item.id, aliases }, "Memory removed. Matching details are excluded from future chat context.")
        : save({ action: "delete", id: item.id }, "Removed.")}>
        {forget ? "Forget everywhere" : "Delete memory only"}
      </Button>
    </div>
  </div>;
}

function MemoryPanel({ agentId, onReview }: MemoryProps) {
  const [snapshot, setSnapshot] = useState<AgentMemorySnapshot>();
  const [page, setPage] = useState<Page>("Saved");
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<Editor>();
  const [recap, setRecap] = useState<string>();
  const [recovery, setRecovery] = useState<{ latest?: string; canResume: boolean }>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const flight = useRef<AbortController | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  function reset() {
    setEdit(undefined);
    setRecovery(undefined);
    setConfirmation(undefined);
    setRecap(undefined);
    setError("");
    setNotice("");
  }

  async function request(action?: MemoryAction, success = "") {
    if (flight.current || action && (!snapshot || stale)) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/agent/memory" + (action ? "" : "?agentId=" + encodeURIComponent(agentId)), {
        method: action ? "PATCH" : "GET", cache: "no-store",
        ...(action ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId, revision: snapshot?.revision, ...action }) } : {}),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]),
      });
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) {
        if (response.status === 409) setStale(true);
        setError(typeof result?.error === "string" ? result.error : "Could not update memory.");
        return;
      }
      if (!Array.isArray(result?.items) || !Number.isInteger(result.revision)) throw new Error();
      setSnapshot(result);
      onReview?.(result.items.some((item: AgentMemoryItem) => item.status === "pending"));
      setStale(false);
      // A conflict refresh replaces the server snapshot, never the user's
      // unsaved text. Recheck the target before allowing an explicit retry.
      if (!action && stale && (edit || recap !== undefined)) {
        const latest: AgentMemorySnapshot = result;
        if (edit) {
          const item = latest.items.find(row => row.id === edit.item?.id);
          const canResume = !edit.item || item?.status === edit.item.status;
          setRecovery({ latest: item?.text, canResume });
          // A replacement is destructive. Make the user choose it again.
          setEdit({ ...edit, item, replaceId: undefined });
        } else {
          const canResume = !!latest.recap && latest.recap.head === snapshot?.recap?.head
            && !latest.updating && !latest.contextUnavailable;
          setRecovery({ latest: canResume ? latest.recap?.text : undefined, canResume });
        }
        scroll.current?.scrollTo(0, 0);
        return;
      }
      reset();
      setNotice(success);
      if (action?.action === "add" || action?.action === "edit") setSearch("");
      if (action?.action === "add") scroll.current?.scrollTo(0, 0);
    } catch {
      if (!controller.signal.aborted) {
        if (action) setStale(true);
        setError(action ? "Could not confirm this change. Refresh to check the saved version." : "Could not load memory. Please try again.");
      }
    } finally {
      if (flight.current === controller) {
        flight.current = null;
        setBusy(false);
      }
    }
  }

  const openPanel = useEffectEvent(() => { void request(); });
  useEffect(() => {
    // The panel is keyed by agent and unmounted on close. No personal text
    // persists in browser storage or carries across account changes.
    let active = true;
    queueMicrotask(() => { if (active) openPanel(); });
    return () => { active = false; flight.current?.abort(); flight.current = null; };
  }, []);
  const editing = Boolean(edit) || recap !== undefined;
  useEffect(() => {
    if (editing && !recovery) editor.current?.focus();
  }, [editing, recovery]);

  if (!snapshot) return <div className={styles.empty}>
    {error ? <><p role="alert">{error}</p><Button variant="outline" onClick={() => void request()}>Try again</Button></>
      : <p role="status">Loading memories…</p>}
  </div>;

  const saved = snapshot.items.filter(item => item.status === "saved");
  const pending = snapshot.items.filter(item => item.status === "pending");
  const reviewing = page === "Review";
  const visible = (reviewing ? pending : saved).filter(item =>
    (item.text + " " + item.category).toLowerCase().includes(search.trim().toLowerCase())
  ).sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const disabled = busy || stale;
  const setting = (key: "enabled" | "historyEnabled" | "suggestionsEnabled", title: string, hint: string) =>
    <div className={styles.setting}>
      <div><strong>{title}</strong><p>{hint}</p></div>
      <Switch checked={snapshot[key]} aria-label={title} disabled={disabled}
        onCheckedChange={value => void request({ action: "settings", [key]: value }, title + (value ? " on" : " off"))} />
    </div>;
  const changePage = (next: Page) => {
    reset(); setSearch(""); setPage(next); scroll.current?.scrollTo(0, 0);
  };
  const removalAction = confirmation?.action;
  const removal = removalAction?.action === "delete" ? saved.find(item => item.id === removalAction.id) : undefined;
  return <>
    <nav aria-label="Memory views" className={styles.tabs}>
      {(["Saved", "Review", "Chat context", "Settings"] as const).map(tab =>
        <button key={tab} aria-pressed={tab === page} disabled={busy || editing || !!confirmation || stale}
          onClick={() => changePage(tab)}>{tab}{tab === "Saved" ? <span>{saved.length}</span> : tab === "Review" && pending.length ? <span>{pending.length}</span> : null}</button>)}
    </nav>
    {error && <div className={styles.alert} role="alert"><CircleAlert size={16} />{error}
      {stale && <Button variant="outline" disabled={busy} onClick={() => void request()}>Refresh</Button>}</div>}
    {notice && <p className={styles.notice} role="status">{notice}</p>}
    <div ref={scroll} className={styles.body} aria-busy={busy}>
      {recovery ? <div className={styles.confirm}>
        <h3>Review your draft</h3>
        <p role="status">{recovery.canResume
          ? "Check your draft before saving. Nothing will be sent until you save again."
          : "The original entry is no longer available to edit. You can copy your draft before discarding it."}</p>
        {recovery.latest && <><h4>Latest saved version</h4><blockquote>{recovery.latest}</blockquote></>}
        <h4>Your draft</h4>
        <blockquote>{edit?.text ?? recap}</blockquote>
        <div className={styles.actions}>
          <Button variant="outline" onClick={reset}>Discard draft</Button>
          {recovery.canResume && <Button onClick={() => setRecovery(undefined)}>Continue editing</Button>}
        </div>
      </div> : removal ? <RemoveMemory item={removal} disabled={disabled} busy={busy} save={request} cancel={reset} />
      : confirmation ? <div className={styles.confirm}>
        <h3>{confirmation.label}?</h3>
        <p>{confirmation.detail}</p>
        <div className={styles.actions}>
          <Button variant="outline" disabled={busy} onClick={reset}>Cancel</Button>
          <Button variant="destructive" disabled={disabled} onClick={() => void request(confirmation.action, "Removed.")}>{confirmation.label}</Button>
        </div>
      </div> : edit ? <form className={styles.editor} onSubmit={event => {
        event.preventDefault();
        const fields = { category: edit.category, text: edit.text.trim(), pinned: edit.pinned };
        void request(edit.item ? { action: "edit", id: edit.item.id, replaceId: edit.replaceId, ...fields } : { action: "add", ...fields }, "Memory saved.");
      }}>
        <h3>{edit.item ? reviewing ? "Review suggestion" : "Edit memory" : "New memory"}</h3>
        <div className={styles.row}>
          <select aria-label="Category" disabled={busy} value={edit.category} onChange={event => setEdit({ ...edit, category: event.target.value as MemoryCategory })}>
            {Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <label className={styles.row}><input type="checkbox" disabled={busy} checked={edit.pinned}
            onChange={event => setEdit({ ...edit, pinned: event.target.checked })} />Pin for every chat</label>
        </div>
        <textarea aria-label="Memory text" readOnly={busy} ref={editor} rows={4} maxLength={280} placeholder="I prefer concise answers in Hinglish."
          value={edit.text} onChange={event => setEdit({ ...edit, text: event.target.value.replace(/[\r\n]+/g, " ") })} />
        <div className={styles.row}><p>Keep it to one idea. Leave out private details and credentials.</p><small>{edit.text.length}/280</small></div>
        {reviewing && saved.length > 0 && <label className={styles.replace}>
          Replace an older memory
          <select disabled={busy} value={edit.replaceId ?? ""} onChange={event => {
            const target = saved.find(item => item.id === event.target.value);
            setEdit({ ...edit, replaceId: target?.id, pinned: target?.pinned ?? false });
          }}>
            <option value="">Keep existing memories</option>
            {saved.map(item => <option key={item.id} value={item.id}>{item.text}</option>)}
          </select>
          {edit.replaceId && <blockquote>{saved.find(item => item.id === edit.replaceId)?.text}</blockquote>}
        </label>}
        <div className={styles.actions}>
          <Button type="button" variant="outline" onClick={reset} disabled={busy}>Cancel</Button>
          <Button type="submit" disabled={disabled || edit.text.trim().length < 3}>{edit.replaceId ? "Replace and approve" : reviewing ? "Approve changes" : "Save memory"}</Button>
        </div>
      </form> : page === "Settings" ? <>
        {setting("enabled", "Use saved memories", "Use up to 12 reviewed entries per chat request. Pinned memories always take priority.")}
        {setting("suggestionsEnabled", "Suggest memories", "Propose details from your new messages for review. Existing suggestions stay in Review.")}
        {setting("historyEnabled", "Use chat context", "Include earlier recaps and archived browser results. Turning this off keeps the current conversation available. Recaps still update.")}
        <div className={styles.setting}><p>Remove all saved memories and suggestions for this agent.</p>
          <Button variant="destructive" disabled={disabled || !snapshot.items.length} onClick={() => setConfirmation({
            label: "Clear all", detail: "This permanently removes all saved and pending memories for this agent. Chat context, original messages and settings stay unchanged.",
            action: { action: "clear" },
          })}>Clear all</Button>
        </div>
      </> : page === "Chat context" ? <div className={styles.context}>
        <p>{snapshot.historyEnabled ? "Earlier context is on." : "Earlier context is off."} This recap follows the current conversation. Editing it affects chats that share this recap. Original messages, titles and other checkpoints stay unchanged.</p>
        {snapshot.contextUnavailable ? <p role="alert">The preview could not load. Refresh to try again.</p> : <>
          {snapshot.updating && <p role="status">Recap in progress. Refresh when the response is ready.</p>}
          {snapshot.recap && <>
            <h3>Current recap</h3>
            {recap !== undefined ? <>
              <textarea aria-label="Recap text" readOnly={busy} ref={editor} rows={9} maxLength={9000} value={recap} onChange={event => setRecap(event.target.value)} />
              <div className={styles.actions}>
                <Button variant="outline" onClick={reset} disabled={busy}>Cancel</Button>
                <Button disabled={disabled || !recap.trim()} onClick={() => void request({ action: "recap", head: snapshot.recap!.head, text: recap }, "Recap updated.")}>Save recap</Button>
              </div>
            </> : <>
              <blockquote>{snapshot.recap.text}</blockquote>
              <div className={styles.actions}>
                <Button variant="ghost" disabled={disabled || snapshot.updating} onClick={() => setConfirmation({
                  label: "Clear recap", detail: "This removes the current recap from future replies that use it. Original messages, other checkpoints, saved memories and browser results stay available.",
                  action: { action: "recap", head: snapshot.recap!.head, text: "" },
                })}>Clear recap</Button>
                <Button variant="outline" disabled={disabled || snapshot.updating} onClick={() => setRecap(snapshot.recap!.text)}><Pencil /> Edit recap</Button>
              </div>
            </>}
          </>}
          {snapshot.context && <><h3>Additional context</h3><blockquote>{snapshot.context}</blockquote></>}
          {!snapshot.context && !snapshot.recap && !snapshot.updating && <p>No earlier chat context yet.</p>}
        </>}
      </div> : <>
        <div className={styles.tools}>
          <label><Search size={16} /><input type="search" aria-label="Search memories" placeholder="Search memories" value={search}
            onChange={event => setSearch(event.target.value)} /></label>
          {!reviewing && <Button disabled={disabled} onClick={() => { reset(); setEdit({ text: "", category: "preference", pinned: false }); }}>
            <Plus /> Add memory</Button>}
        </div>
        {reviewing ? <p className={styles.hint}>Review quotes from your chats before saving them.{saved.length > 0 && " Choose Edit to replace an outdated memory."}</p>
          : !snapshot.enabled && <p className={styles.hint}>Saved memories are paused. Turn them on in Settings.</p>}
        {!visible.length ? <div className={styles.empty}>
          <BookOpen size={24} />
          <h3>{search ? "No matches" : reviewing ? "Nothing to review" : "No saved memories yet"}</h3>
          <p>{search ? "Try a different word or category." : reviewing ? "New suggestions will appear here." : "Add a preference, goal or fact you want this agent to remember."}</p>
        </div> : <ul className={styles.list}>
          {visible.map(item => <li key={item.id}>
            <div className={styles.meta}>
              <strong>{categories[item.category]}</strong>
              <span>{snapshot.excludedIds?.includes(item.id) ? "Excluded from replies" : item.source === "chat" ? "From chat" : "Added by you"}</span>
              <time dateTime={item.updatedAt}>{date.format(new Date(item.updatedAt))}</time>
            </div>
            <div className={styles.entry}>
              <div>{item.text}</div>
              <div className={styles.actions}>
                {reviewing ? <Button size="sm" variant="outline" disabled={disabled} onClick={() => void request({ action: "approve", id: item.id }, "Memory saved.")}>
                  <Check />Approve</Button>
                  : !snapshot.excludedIds?.includes(item.id) && <Button size="icon" variant="ghost" aria-label={item.pinned ? "Unpin memory" : "Pin memory"} title={item.pinned ? "Unpin memory" : "Pin for every chat"}
                    aria-pressed={item.pinned} disabled={disabled} onClick={() => void request({ action: "edit", id: item.id, text: item.text,
                      category: item.category, pinned: !item.pinned }, item.pinned ? "Memory unpinned." : "Memory pinned.")}>
                    {item.pinned ? <PinOff /> : <Pin />}</Button>}
                <Button size="icon" variant="ghost" aria-label="Edit memory" title="Edit memory" disabled={disabled}
                  onClick={() => { reset(); setEdit({ item, text: item.text, pinned: item.pinned, category: item.category }); }}><Pencil /></Button>
                <Button size="icon" variant="ghost" aria-label={reviewing ? "Dismiss suggestion" : "Delete memory"}
                  title={reviewing ? "Dismiss suggestion" : "Delete memory"} disabled={disabled}
                  onClick={() => {
                    if (reviewing) return void request({ action: "delete", id: item.id }, "Suggestion dismissed.");
                    reset();
                    scroll.current?.scrollTo(0, 0);
                    setConfirmation({ label: "Delete memory", detail: "", action: { action: "delete", id: item.id } });
                  }}>
                  {reviewing ? <X /> : <Trash2 />}</Button>
              </div>
            </div>
          </li>)}
        </ul>}
      </>}
    </div>
    <footer className={styles.footer}>
      <span>Only this agent · {saved.filter(item => item.pinned).length}/5 pinned</span>
      <Button size="sm" variant="ghost" disabled={busy || editing || !!confirmation} onClick={() => void request(undefined, "Up to date.")}>
        <RefreshCw />Refresh</Button>
    </footer>
  </>;
}

export function MemoryManager({ agentId, name, className, pending, onReview }: MemoryProps & { name: string; className?: string; pending?: boolean }) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger render={<Button variant="ghost" size="icon-lg" className={className} data-review={pending} aria-label="Memory Manager"
      aria-description={pending ? "New suggestions to review" : undefined} title={pending ? "Memory Manager · Suggestions to review" : "Memory Manager"} />}>
      <Brain /><span>Memory</span>
    </DialogTrigger>
    <DialogContent className={styles.dialog}>
      <header>
        <DialogTitle className="font-heading text-2xl font-semibold tracking-tight">Memory Manager</DialogTitle>
        <DialogDescription className="truncate text-sm text-muted-foreground" title={name}>{name} · All chats</DialogDescription>
      </header>
      {open && <MemoryPanel key={agentId} agentId={agentId} onReview={onReview} />}
    </DialogContent>
  </Dialog>;
}
