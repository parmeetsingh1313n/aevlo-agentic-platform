"use client";

import { useEffect, useRef, useState } from "react";
import { BookOpen, FileText, LoaderCircle, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { knowledgeAccept } from "@/lib/knowledge-files";
import { uploadKnowledgeFile } from "./knowledge-upload";

type Source = { documentId: string; title: string; sourceType: string; metadata: { pageCount?: number } };
const api = "/api/agent/knowledge";
const json = { "content-type": "application/json" };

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

  useEffect(() => {
    const controller = new AbortController();
    send<Source[]>(url, controller.signal).then(items => {
      if (controller.signal.aborted) return;
      setSources(items);
    }).catch(() => {
      if (!controller.signal.aborted) setNotice("Could not load documents. Reopen Knowledge to retry.");
    }).finally(() => { if (!controller.signal.aborted) setBusy(""); });
    return () => { controller.abort(); ongoing.current?.abort(); };
  }, [url]);

  async function run(label: string, operation: (signal: AbortSignal) => Promise<void>) {
    if (ongoing.current) return;
    const controller = new AbortController();
    ongoing.current = controller;
    setBusy(label);
    setNotice("");
    setConfirm("");
    try { await operation(controller.signal); }
    catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : "Please try again.");
    } finally { ongoing.current = null; setBusy(""); }
  }

  function upload(item: File) {
    void run("Reading document...", async signal => {
      const result = await uploadKnowledgeFile(agentId, item, signal);
      setSources(await send<Source[]>(url, signal));
      setNotice(result.created ? "Document added." : "This document is already in the library.");
    });
  }

  return <div className="grid min-w-0 gap-4 text-sm">
    <p className="text-xs leading-relaxed text-muted-foreground">
      Ask in the main chat. Start with <code>/docs</code> to use only this library.
      Relevant passages go to the answer provider. Replies and quotes stay in chat history.
    </p>
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-medium">Documents ({sources.length})</h3>
      <input hidden type="file" ref={file} accept={knowledgeAccept} onChange={e => {
        const item = e.target.files?.[0];
        e.target.value = "";
        if (item) upload(item);
      }} />
      <Button disabled={!!busy} variant="outline" size="sm" onClick={() => file.current?.click()}><Upload />Upload file</Button>
    </div>
    <p className="-mt-2 text-xs text-muted-foreground">PDF, DOCX, XLSX, PPTX, text files and images with readable text · 25 MB per file</p>
    <ul className="max-h-[26dvh] divide-y overflow-y-auto border-y">
      {!sources.length && !busy && <li className="py-6 text-center text-muted-foreground">No documents yet</li>}
      {sources.map(source => <li className="flex min-w-0 items-center gap-2 py-2" key={source.documentId}>
        <FileText className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium" title={source.title}>{source.title}</div>
          <div className="text-xs text-muted-foreground">{source.sourceType === "text" && /\.[a-z0-9]{1,10}$/i.test(source.title)
            ? source.title.split(".").at(-1)?.toUpperCase() : source.sourceType.toUpperCase()}
            {source.metadata.pageCount ? ` · ${source.metadata.pageCount} ${source.metadata.pageCount === 1 ? "page" : "pages"}` : ""}</div>
        </div>
        {confirm === source.documentId ? <>
          <Button size="sm" variant="ghost" onClick={() => setConfirm("")}>Cancel</Button>
          <Button size="sm" variant="destructive" onClick={() => void run("Deleting...", async signal => {
            await send(api, signal, { method: "DELETE", headers: json, body: JSON.stringify({ agentId, documentId: source.documentId }) });
            setSources(items => items.filter(item => item.documentId !== source.documentId));
            setNotice("Document removed.");
          })}>Delete</Button>
        </> : <Button size="icon-sm" variant="ghost" disabled={!!busy} aria-label={"Delete " + source.title} title="Delete document"
          onClick={() => setConfirm(source.documentId)}><Trash2 /></Button>}
      </li>)}
    </ul>
    <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground empty:hidden">
      {busy && <LoaderCircle className="size-4 animate-spin" />}{busy || notice}
    </div>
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
