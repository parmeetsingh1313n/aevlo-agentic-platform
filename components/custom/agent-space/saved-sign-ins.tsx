"use client";

import { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { privateLoginOrigin } from "@/lib/private-login";

const endpoint = "/api/agent/browser/logins";

// Mounted only while the dialog is open. Fetch a fresh list on every visit.
function SavedOrigins({ agentId }: { agentId: string }) {
  const [origins, setOrigins] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState("");
  const [forgetting, setForgetting] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`${endpoint}?agentId=${encodeURIComponent(agentId)}`, {
          signal: controller.signal, cache: "no-store",
        });
        if (!response.ok) throw new Error();
        const { origins } = await response.json();
        if (!Array.isArray(origins) || !origins.every(origin => typeof origin === "string" && privateLoginOrigin(origin) === origin)) throw new Error();
        if (!controller.signal.aborted) setOrigins(origins);
      } catch {
        if (!controller.signal.aborted) setError("Couldn’t load saved sign-ins.");
      }
    }
    void load();
    return () => controller.abort();
  }, [agentId, attempt]);

  async function forget(origin: string) {
    if (forgetting || confirm !== origin) return;
    setError("");
    setForgetting(true);
    try {
      const response = await fetch(endpoint, {
        method: "DELETE", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId, origin }),
      });
      if (!response.ok || (await response.json()).forgotten !== true) throw new Error();
      setOrigins(items => items?.filter(item => item !== origin) ?? null);
      setConfirm("");
    } catch {
      setError("Couldn’t confirm removal. Try again or reopen saved sign-ins to check.");
    } finally { setForgetting(false); }
  }

  return <>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!origins ? error
      ? <Button variant="outline" onClick={() => { setError(""); setAttempt(value => value + 1); }}>Try again</Button>
      : <p role="status">Loading sign-ins…</p>
      : origins.length === 0 ? <p role="status">No saved sign-ins for this agent.</p>
      : <ul className="divide-y divide-border border-y border-border">
        {origins.map(origin => <li key={origin} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{origin}</span>
          {confirm === origin ? <div className="flex gap-1">
            <Button variant="outline" disabled={forgetting} onClick={() => { setConfirm(""); setError(""); }}>Keep</Button>
            <Button variant="destructive" disabled={forgetting} onClick={() => void forget(origin)}>
              {forgetting ? "Forgetting…" : "Confirm removal"}
            </Button>
          </div> : <Button variant="outline" aria-label={`Forget ${origin}`} disabled={forgetting}
            onClick={() => { setConfirm(origin); setError(""); }}>Forget</Button>}
        </li>)}
      </ul>}
  </>;
}

export function SavedSignIns({ agentId, disabled }: { agentId: string; disabled: boolean }) {
  return <Dialog>
    <DialogTrigger disabled={disabled}><KeyRound size={14} aria-hidden="true" />Saved sign-ins</DialogTrigger>
    <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
      <DialogTitle>Saved sign-ins</DialogTitle>
      <DialogDescription>Cloud Steel reuses this agent’s cookies between sessions. Each saved sign-in below works only on the exact website shown.</DialogDescription>
      <SavedOrigins agentId={agentId} />
      <p className="text-xs leading-relaxed text-muted-foreground">Forgetting a sign-in leaves cookies and private routine sign-ins in place. To clear this agent’s cookies and all its saved sign-ins, choose Use fresh login profile.</p>
    </DialogContent>
  </Dialog>;
}
