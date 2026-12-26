"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { Cloud, ExternalLink, Globe, Monitor, RefreshCw, Square, X } from "lucide-react";
import { BrandLoader } from "@/components/brand-loader";
import { useLoadingCycle } from "@/hooks/use-loading-cycle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { BROWSER_IDLE_SECONDS, type BrowserProvider } from "@/lib/browser-types";
import { useBrowser } from "./browser-provider";
import styles from "./browser-panel.module.css";

const labels = { playwright: "Local Playwright", steel: "Cloud Steel" };
const statuses: Record<string, string> = { not_configured: "Setup needed", stopped: "Waiting for a task", starting: "Starting", running: "Running", expired: "Session ended", error: "Unavailable" };

export function BrowserPreview() {
  const browser = useBrowser();
  if (!browser) return null;
  return <section className={styles.preview} aria-label="Agent browsers">
    <h3>Browsers</h3>
    <p>Choose a method in chat before the agent starts a website task.</p>
    {(["playwright", "steel"] as BrowserProvider[]).map(provider => {
      const state = browser.states[provider]; const Icon = provider === "playwright" ? Monitor : Cloud;
      return <button type="button" key={provider} className={styles.providerRow} onClick={() => { browser.inspect(provider); browser.setOpen(true); }}>
        <Icon size={18} aria-hidden="true" /><span><strong>{labels[provider]}</strong><small>{provider === "playwright" ? "On the computer running this app" : "Cloud browser with live view"}</small></span>
        <span className={styles.status} data-running={state.session?.status === "running"}>{state.loading ? "Checking" : statuses[state.session?.status ?? "error"]}</span>
      </button>;
    })}
  </section>;
}

function BrowserViewport({ browser, pending, children }: {
  browser: NonNullable<ReturnType<typeof useBrowser>>; pending: string | null; children: ReactNode;
}) {
  const { agentId, agentName, frame, browser: session, provider } = browser;
  const local = provider === "playwright";
  // Keep a single animation through the request and first frame. Periodic
  // local snapshots share the session identity and never restart the loader.
  const view = !pending && session?.status === "running" ? local ? session.sessionId ?? "local" : session.viewerUrl : null;
  const [readyView, setReadyView] = useState<string | null>(null);
  const [failedFrame, setFailedFrame] = useState(-1);
  if (!view && readyView) setReadyView(null);
  if (!view && failedFrame !== -1) setFailedFrame(-1);
  const ready = () => setReadyView(view);
  const { visible, ref } = useLoadingCycle(Boolean(pending || (view && readyView !== view)));
  const label = pending ?? (!view ? "Updating browser session…" : local ? "Loading browser preview…" : "Opening cloud live view…");
  return <div className={styles.content}>
    {view && !local && <iframe key={view} src={view} inert={visible} title={`${agentName} cloud browser live view`} referrerPolicy="no-referrer" allow="clipboard-write" onLoad={ready} onError={ready} />}
    {view && local && <div className={styles.localView}>
      <p>Use the separate Playwright window on the computer running this app to sign in or take over.</p>
      {failedFrame !== frame && <Image unoptimized width={1280} height={800} src={`/api/agent/browser/preview?agentId=${encodeURIComponent(agentId)}&provider=playwright&frame=${frame}`} alt="Current local Playwright browser page" onLoad={ready} onError={() => { setFailedFrame(frame); ready(); }} />}
    </div>}
    {(!visible || pending) && children}
    {visible && <div aria-hidden={pending ? true : undefined} className="contents"><BrandLoader ref={ref} variant="cover" label={label} /></div>}
  </div>;
}

export function BrowserOverlay() {
  const browser = useBrowser();
  const [address, setAddress] = useState("");
  const [reset, setReset] = useState(false);
  const resetId = useId();
  const keepProfileRef = useRef<HTMLButtonElement>(null);
  const resetTriggerRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (reset && browser?.open) keepProfileRef.current?.focus();
  }, [reset, browser?.open]);
  if (!browser) return null;
  const { provider, browser: session, busy, loading } = browser;
  const local = provider === "playwright";
  const running = session?.status === "running";
  const closePending = session?.status === "error" && Boolean(session.sessionId);
  const canClose = running || closePending;
  const canReconnect = running && !local;
  const configured = Boolean(session && session.status !== "not_configured");
  const pending = busy === "reconnect" ? "Reconnecting cloud live view…" : loading ? "Checking browser status…" : busy ? "Updating browser session…" : null;
  const hasView = running && (local || Boolean(session.viewerUrl));
  return <Dialog open={browser.open} onOpenChange={open => { browser.setOpen(open); setReset(false); }}>
    <DialogContent layout="viewport" className={styles.dialog} showCloseButton={false}>
      <header className={styles.toolbar}>
        <div className={styles.identity}><Globe size={22} aria-hidden="true" /><div><DialogTitle>Browser</DialogTitle><p>{browser.agentName}</p></div></div>
        <div className={styles.controls}>
          <label className={styles.providerLabel}>Method<select aria-label="Browser method" value={provider} disabled={Boolean(busy)} onChange={event => { browser.inspect(event.target.value as BrowserProvider); setAddress(""); setReset(false); }}>
            <option value="playwright">Local Playwright</option><option value="steel">Cloud Steel</option>
          </select></label>
          <Button variant="outline" size="sm" disabled={!canClose || loading || Boolean(busy)} onClick={() => void browser.act("close")}><Square />Stop browser</Button>
          <Button ref={closeButtonRef} variant="ghost" size="icon-lg" aria-label="Close browser panel" onClick={() => { setReset(false); browser.setOpen(false); }}><X /></Button>
        </div>
      </header>
      <DialogDescription className="sr-only">Inspect your agent&apos;s selected browser. Complete website login in its local window or cloud live view, then return to chat to continue.</DialogDescription>
      <div className={styles.info} role="status">{pending ?? session?.message ?? "Browser status is unavailable. Refresh to check again."}</div>
      {browser.error && <p className={styles.error} role="alert">{browser.error}</p>}
      {running && <form className={styles.address} onSubmit={event => { event.preventDefault(); void browser.navigate(address); }}>
        <label htmlFor="agent-browser-address">Website</label><Input id="agent-browser-address" type="url" placeholder="https://example.com" value={address} onChange={event => setAddress(event.target.value)} disabled={Boolean(busy)} maxLength={2048} required />
        <Button type="submit" variant="outline" disabled={!address.trim() || Boolean(busy)}>Open page</Button>
      </form>}
      <BrowserViewport key={provider} browser={browser} pending={pending}>
        {!hasView && !loading && <div className={styles.empty}>
          {local ? <Monitor size={36} aria-hidden="true" /> : <Cloud size={36} aria-hidden="true" />}
          <h3>{closePending ? "Finish closing this browser" : !configured ? `${labels[provider]} needs setup` : running ? "Reconnect the cloud live view" : "Assign a website task in chat"}</h3>
          <p>{closePending ? "Choose Stop browser to retry the pending close before assigning another website task or using a fresh profile." : !configured ? local ? "Run this app on your PC, enable local Playwright in server setup, and install Chromium. The browser opens in a separate window on that computer." : "Add your Steel API key in server setup, then refresh status here." : running ? "Restore the live view for this browser session, then sign in on the website if needed." : `Choose ${labels[provider]} for a task in chat. Your agent starts the browser when website work is needed. Website logins are saved separately for this agent and method.`}</p>
          <Button variant="outline" disabled={Boolean(busy) || loading} onClick={() => void (canReconnect ? browser.act("reconnect") : browser.refresh())}><RefreshCw />{canReconnect ? "Reconnect live view" : "Refresh status"}</Button>
        </div>}
      </BrowserViewport>
      {reset && <div id={resetId} className={styles.reset} role="group" aria-labelledby={`${resetId}-title`} aria-describedby={`${resetId}-description`}>
        <p role="alert"><strong id={`${resetId}-title`}>{local ? `Reset ${labels[provider]}?` : "Use a fresh Steel login profile?"}</strong> <span id={`${resetId}-description`}>{local ? "This removes this agent’s saved website logins for this method." : "This agent will stop using its saved logins and start with a fresh profile."}</span></p>
        <div><Button ref={keepProfileRef} variant="outline" disabled={Boolean(busy)} onClick={() => { setReset(false); resetTriggerRef.current?.focus(); }}>Keep profile</Button>
          <Button variant="destructive" disabled={Boolean(busy) || closePending} onClick={() => { setReset(false); closeButtonRef.current?.focus(); void browser.act("reset"); }}>{local ? "Reset profile" : "Use fresh profile"}</Button></div>
      </div>}
      <footer className={styles.footer}><span>{local ? `Closes after ${BROWSER_IDLE_SECONDS / 60} idle minutes.` : `Closes after ${BROWSER_IDLE_SECONDS / 60} idle minutes or at its fixed session deadline. Routine cleanup can close it earlier, except during a secure sign-in handoff.`} Enter passwords and verification codes on the website.</span><div>
        {running && session?.viewerUrl && <a href={session.viewerUrl} target="_blank" rel="noopener noreferrer">Open live view<ExternalLink size={13} aria-hidden="true" /></a>}
        {canReconnect && session.viewerUrl && <button type="button" onClick={() => void browser.act("reconnect")} disabled={Boolean(busy) || loading}>Reconnect live view</button>}
        <button type="button" onClick={() => void browser.refresh()} disabled={Boolean(busy)}>Refresh status</button>
        {configured && <button ref={resetTriggerRef} type="button" aria-expanded={reset} aria-controls={resetId} onClick={() => setReset(true)} disabled={Boolean(busy) || closePending}>{local ? "Reset profile" : "Use fresh login profile"}</button>}
      </div></footer>
    </DialogContent>
  </Dialog>;
}
