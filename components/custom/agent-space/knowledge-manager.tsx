"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, BookOpen, FileText, LoaderCircle, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

type Source = { documentId: string; title: string; sourceType: string; metadata: { pageCount?: number } };
type Answer = { answer: string; citations: { title: string; quote: string; page?: number; chunkIndex: number }[] };
type Review = { status: "waiting_approval"; runId: string; revision: number; expiresAt: string;
  sources: { title: string; page?: number; chunkIndex: number }[] };
const api = "/api/agent/knowledge";
const json = { "content-type": "application/json" };
const reviewMessages = {
  running: "Answer in progress. Check again shortly.",
  succeeded: "Answer completed. Ask again for a new answer.",
  cancelled: "Review cancelled.",
  uncertain: "The run was interrupted. Its outcome is unknown. A new review is required.",
  failed: "The answer could not be verified. A new review is required.",
};

async function send<T>(url: string, signal: AbortSignal, options: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...options, cache: "no-store", signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not load knowledge.");
  return data;
}

function Library({ agentId }: { agentId: string }) {
  const url = api + "?agentId=" + agentId;
  const file = useRef<HTMLInputElement>(null);
  const ongoing = useRef<AbortController | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [busy, setBusy] = useState("Loading documents...");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState("");
  const [answer, setAnswer] = useState<Answer>();
  const [question, setQuestion] = useState("");
  const [review, setReview] = useState<Review>();
  const [pending, setPending] = useState("");
  const storageKey = "knowledge-review:" + agentId;

  function remember(id: string) {
    setPending(id);
    try {
      if (id) sessionStorage.setItem(storageKey, id);
      else sessionStorage.removeItem(storageKey);
    } catch { /* The current dialog still works without browser storage. */ }
  }

  useEffect(() => {
    const controller = new AbortController();
    send<Source[]>(url, controller.signal).then(items => {
      if (controller.signal.aborted) return;
      setSources(items);
      try { setPending(sessionStorage.getItem(storageKey) || ""); } catch { /* private browsing */ }
    }).catch(() => {
      if (!controller.signal.aborted) setNotice("Could not load documents. Reopen Knowledge to retry.");
    }).finally(() => { if (!controller.signal.aborted) setBusy(""); });
    return () => { controller.abort(); ongoing.current?.abort(); };
  }, [url, storageKey]);

  async function run(label: string, operation: (signal: AbortSignal) => Promise<void>) {
    if (ongoing.current) return;
    const controller = new AbortController();
    ongoing.current = controller;
    setBusy(label);
    setNotice("");
    setAnswer(undefined);
    setConfirm("");
    try { await operation(controller.signal); }
    catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : "Please try again.");
    } finally { ongoing.current = null; setBusy(""); }
  }

  function ask(action?: "approve" | "cancel" | "status") {
    void run(action === "approve" ? "Verifying answer..." : "Checking sources...", async signal => {
      const body = action ? {agentId, question, action, runId: review?.runId ?? pending,
        revision:review?.revision ?? 0} : {agentId, question};
      setReview(undefined);
      const result = await send<Answer | Review | {status:keyof typeof reviewMessages}>(api, signal, {
        method:"PATCH", headers:json, body:JSON.stringify(body),
      });
      if ("status" in result && result.status === "waiting_approval") {
        remember(result.runId);
        setReview(result);
      } else if ("answer" in result) {
        remember("");
        setAnswer(result);
      } else {
        if (result.status !== "running") remember("");
        setNotice(reviewMessages[result.status]);
      }
    });
  }

  function upload(item: File) {
    if (!item.size || item.size > 8 * 1024 * 1024) return setNotice("Choose a non-empty file up to 8 MB.");
    const type = /\.pdf$/i.test(item.name) ? "application/pdf" : /\.(md|markdown)$/i.test(item.name) ? "text/markdown" : "text/plain";
    void run("Reading document...", async signal => {
      const result = await send<{ created: boolean }>(url, signal, { method: "POST", body: item,
        headers: { "content-type": type, "x-file-name": encodeURIComponent(item.name) } });
      setSources(await send<Source[]>(url, signal));
      setNotice(result.created ? "Document added." : "This document is already in the library.");
    });
  }

  return <div className="grid min-w-0 gap-4 text-sm">
    <p className="text-xs leading-relaxed text-muted-foreground">
      Ask in the main chat after uploading. Use <code>/docs</code> before a question to answer only from these files.
      Relevant passages go to the answer provider. Answers and cited quotes stay in chat history.
    </p>
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-medium">Documents ({sources.length})</h3>
      <input hidden type="file" ref={file} accept=".txt,.pdf,.md,.markdown" onChange={e => {
        const item = e.target.files?.[0];
        e.target.value = "";
        if (item) upload(item);
      }} />
      <Button disabled={!!busy || !!review} variant="outline" size="sm" onClick={() => file.current?.click()}><Upload />Upload file</Button>
    </div>
    <ul className="max-h-[26dvh] divide-y overflow-y-auto border-y">
      {!sources.length && !busy && <li className="py-6 text-center text-muted-foreground">No documents yet</li>}
      {sources.map(source => <li className="flex min-w-0 items-center gap-2 py-2" key={source.documentId}>
        <FileText className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium" title={source.title}>{source.title}</div>
          <div className="text-xs text-muted-foreground">{source.sourceType.toUpperCase()}
            {source.metadata.pageCount ? " / " + source.metadata.pageCount + " pages" : ""}</div>
        </div>
        {confirm === source.documentId ? <>
          <Button size="sm" variant="ghost" onClick={() => setConfirm("")}>Cancel</Button>
          <Button size="sm" variant="destructive" onClick={() => void run("Deleting...", async signal => {
            await send(api, signal, { method: "DELETE", headers: json, body: JSON.stringify({ agentId, documentId: source.documentId }) });
            setSources(items => items.filter(item => item.documentId !== source.documentId));
            setNotice("Document removed.");
          })}>Delete</Button>
        </> : <Button size="icon-sm" variant="ghost" disabled={!!busy || !!review} aria-label={"Delete " + source.title} title="Delete document"
          onClick={() => setConfirm(source.documentId)}><Trash2 /></Button>}
      </li>)}
    </ul>
    <form className="flex items-center gap-2 rounded-lg border p-1.5 focus-within:ring-1 focus-within:ring-ring" onSubmit={e => {
      e.preventDefault();
      if (!question.trim() || busy || !sources.length || review) return;
      ask();
    }}>
      <input className="min-w-0 flex-1 bg-transparent px-2 outline-none" aria-label="Ask your documents" placeholder="Ask your documents"
        maxLength={500} value={question} disabled={!!busy || !sources.length || !!review} onChange={e => { setQuestion(e.target.value); setAnswer(undefined); }} />
      <Button type="submit" size="icon-sm" title="Ask" aria-label="Ask" disabled={!!busy || !!review || !sources.length || !question.trim()}><ArrowUp /></Button>
    </form>
    {pending && !review && !busy && <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">Enter the original question to reopen a pending review.</span>
      <Button size="sm" variant="outline" disabled={!question.trim()} onClick={() => ask("status")}>Reopen review</Button>
      <Button size="sm" variant="ghost" onClick={() => remember("")}>Dismiss</Button>
    </div>}
    {review && <section aria-label="Review sources" className="grid min-w-0 gap-2 [overflow-wrap:anywhere]">
      <h3 className="font-medium">Send this question and these passages to Omni?</h3>
      <p>{question}</p>
      <ul className="max-h-32 overflow-y-auto text-xs text-muted-foreground">
        {review.sources.map((item,i) => <li key={i}>{item.title} / {item.page ? "Page " + item.page : "Passage " + (item.chunkIndex+1)}</li>)}
      </ul>
      <span className="text-xs text-muted-foreground">Expires at {new Date(review.expiresAt).toLocaleTimeString()}</span>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => ask("cancel")}>Cancel</Button>
        <Button size="sm" disabled={!!busy} onClick={() => ask("approve")}>Approve and ask</Button>
      </div>
    </section>}
    <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground empty:hidden">
      {busy && <LoaderCircle className="size-4 animate-spin" />}{busy || notice}
    </div>
    {answer && <section className="space-y-3 [overflow-wrap:anywhere]" aria-live="polite">
      <p className="whitespace-pre-wrap leading-relaxed">{answer.answer || "No supporting passage found."}</p>
      {answer.citations.map((citation, i) => <blockquote key={i} className="border-l-2 pl-3 text-muted-foreground">
        <p>{citation.quote}</p>
        <footer className="mt-1 text-xs font-medium text-foreground">{citation.title} / {citation.page ? "Page " + citation.page : "Passage " + (citation.chunkIndex + 1)}</footer>
      </blockquote>)}
    </section>}
  </div>;
}

export function KnowledgeManager({ agentId, name }: { agentId: string; name: string }) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger render={<Button variant="ghost" size="icon-lg" aria-label="Knowledge" title="Knowledge" />}>
      <BookOpen />
    </DialogTrigger>
    <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-xl">
      <header className="min-w-0 pr-6">
        <DialogTitle className="font-heading text-2xl font-semibold">Knowledge</DialogTitle>
        <DialogDescription className="truncate">{name}</DialogDescription>
      </header>
      {open && <Library key={agentId} agentId={agentId} />}
    </DialogContent>
  </Dialog>;
}
