"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { Cloud, ExternalLink, Globe, Minus, Monitor, RefreshCw, Square, X } from "lucide-react";
import { BrandLoader } from "@/components/brand-loader";
import { useLoadingCycle } from "@/hooks/use-loading-cycle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { BROWSER_IDLE_SECONDS, type BrowserProvider } from "@/lib/browser-types";
import { useBrowser } from "./browser-provider";
import { SavedSignIns } from "./saved-sign-ins";
import styles from "./browser-panel.module.css";

const labels = { playwright: "Local Playwright", steel: "Cloud Steel" };
const statuses: Record<string, string> = { not_configured: "Setup needed", stopped: "Waiting for a task", starting: "Starting", running: "Running", expired: "Session ended", error: "Unavailable" };

export function BrowserPreview() {
  const browser = useBrowser();
  if (!browser) return null;
  return <section className={styles.preview} aria-label="Agent browsers">
    <h3>Browsers</h3>
    <p>Watch a session or choose a browser for your next task.</p>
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
  // A new image is requested only after the previous frame settles. Taking
  // a preview uses the read-only endpoint and never extends the idle timer.
  const [snapshot, setSnapshot] = useState(0);
  const [settled, setSettled] = useState(-1);
  const currentFrame = Math.max(frame, snapshot);
  useEffect(() => {
    if (!view || !local || readyView !== view || !browser.open || settled !== currentFrame) return;
    const timer = window.setTimeout(() => {
      if (!document.hidden) setSnapshot(Date.now());
    }, failedFrame === currentFrame ? 2500 : 1050);
    return () => window.clearTimeout(timer);
  }, [view, local, readyView, browser.open, currentFrame, failedFrame, settled]);
  if (!view && readyView) setReadyView(null);
  if (!view && failedFrame !== -1) setFailedFrame(-1);
  const ready = () => { setReadyView(view); setSettled(currentFrame); };
  const { visible, ref } = useLoadingCycle(Boolean(pending || (view && readyView !== view)));
  const label = pending ?? (!view ? "Updating browser session…" : local ? "Loading browser preview…" : "Opening cloud live view…");
  return <div className={styles.content}>
    {view && !local && <iframe key={view} src={view} inert={visible} title={`${agentName} cloud browser live view`} referrerPolicy="no-referrer" allow="clipboard-write" onLoad={ready} onError={ready} />}
    {view && local && <div className={styles.localView}>
      <p>Use the separate Playwright window on the computer running this app to sign in or take over.</p>
      {failedFrame === currentFrame ? <p role="status">Preview unavailable. Trying again…</p> : <Image unoptimized width={1280} height={800} src={`/api/agent/browser/preview?agentId=${encodeURIComponent(agentId)}&provider=playwright&frame=${currentFrame}`} alt="Current local Playwright browser page" onLoad={ready} onError={() => { setFailedFrame(currentFrame); ready(); }} />}
    </div>}
    {(!visible || pending) && children}
    {visible && <div aria-hidden={pending ? true : undefined} className="contents"><BrandLoader ref={ref} variant="cover" label={label} /></div>}
  </div>;
}

export function BrowserOverlay({ children, working = false, signingIn = false, onStop }: {
  children?: ReactNode;
  working?: boolean;
  signingIn?: boolean;
  onStop?: () => Promise<boolean>;
} = {}) {
  const browser = useBrowser();
  const [mobileTab, setMobileTab] = useState<"screen" | "chat">("screen");
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState("");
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
  const resetDisabled = Boolean(busy) || closePending || working || signingIn || ending || session?.status === "starting";
  const pending = busy === "reconnect" ? "Reconnecting cloud live view…" : loading ? "Checking browser status…" : busy ? "Updating browser session…" : null;
  const end = async () => {
    if (ending || busy || signingIn || loading) return;
    setReset(false);
    setEndError("");
    if (!canClose) { browser.setOpen(false); return; }
    setEnding(true);
    try {
      if (working && !(await onStop?.())) {
        setEndError("The agent is still stopping. Wait for the task to stop, then close the browser.");
        return;
      }
      const closed = await browser.act("close", provider, session?.sessionId ?? undefined);
      if (closed) {
        setAddress("");
        if (running) browser.setOpen(false);
      }
    } finally { setEnding(false); }
  };
  const hasView = running && (local || Boolean(session.viewerUrl));
  return <Dialog open={browser.open} onOpenChange={open => { browser.setOpen(open); setReset(false); setMobileTab("screen"); }}>
    <DialogContent layout="viewport" className={styles.dialog} showCloseButton={false} data-browser-dialog="">
      <header className={styles.toolbar}>
        <div className={styles.identity}><Globe size={22} aria-hidden="true" /><div><DialogTitle>{running ? labels[provider] : "Browser"}</DialogTitle><p>{browser.agentName}</p></div></div>
        <div className={styles.controls}>
          <label className={styles.providerLabel}>Method<select aria-label="Browser method" value={provider} disabled={Boolean(busy) || ending || working} onChange={event => { setEndError(""); setMobileTab("screen"); browser.inspect(event.target.value as BrowserProvider); setAddress(""); setReset(false); }}>
            <option value="playwright">Local Playwright</option><option value="steel">Cloud Steel</option>
          </select></label>
          <Button variant="outline" size="sm" aria-label="Stop browser" disabled={!canClose || loading || Boolean(busy) || ending || signingIn} onClick={() => void end()}><Square />{ending ? "Closing…" : "Stop browser"}</Button>
          {running && <Button variant="ghost" size="icon-lg" aria-label="Minimize browser" title="Keep running in the background" disabled={ending} onClick={() => browser.setOpen(false)}><Minus /></Button>}
          <Button ref={closeButtonRef} variant="ghost" size="icon-lg" aria-label={running ? "End browser session and save summary" : "Close browser panel"} title={running ? "End session and save summary" : "Close browser panel"} disabled={ending || Boolean(busy) || signingIn || loading} onClick={() => running ? void end() : browser.setOpen(false)}><X /></Button>
        </div>
      </header>
      <DialogDescription className="sr-only">Watch your agent, take over on the website or send a new instruction in the browser chat. Minimize to keep working or close to save a summary.</DialogDescription>
      {(browser.error || endError) && <p className={styles.error} role="alert">{endError || browser.error}</p>}
      {children && <div className={styles.viewModes} role="group" aria-label="Browser layout">
        <button type="button" aria-pressed={mobileTab === "screen"} onClick={() => setMobileTab("screen")}>Live view</button>
        <button type="button" aria-pressed={mobileTab === "chat"} onClick={() => setMobileTab("chat")}>Browser chat</button>
      </div>}
      <div className={styles.split} data-chat={Boolean(children)} data-tab={mobileTab}>
      <section className={styles.screen} aria-label="Browser view">
      <div className={styles.info} role="status">{pending ?? session?.message ?? "Browser status is unavailable. Refresh to check again."}</div>

      {running && <form className={styles.address} onSubmit={event => { event.preventDefault(); void browser.navigate(address); }}>
        <label htmlFor="agent-browser-address">Website</label><Input id="agent-browser-address" type="url" placeholder="https://example.com" value={address} onChange={event => setAddress(event.target.value)} disabled={Boolean(busy) || working || ending} maxLength={2048} required />
        <Button type="submit" variant="outline" disabled={!address.trim() || Boolean(busy) || working || ending}>Open page</Button>
      </form>}
      <BrowserViewport key={provider} browser={browser} pending={pending}>
        {!hasView && !loading && <div className={styles.empty}>
          {local ? <Monitor size={36} aria-hidden="true" /> : <Cloud size={36} aria-hidden="true" />}
          <h3>{closePending ? "Finish closing this browser" : !configured ? `${labels[provider]} needs setup` : running ? "Reconnect the cloud live view" : "Assign a website task in chat"}</h3>
          <p>{closePending ? "Choose Stop browser to retry the pending close before assigning another website task or using a fresh profile." : !configured ? local ? "Run this app on your PC, enable local Playwright in server setup, and install Chromium. The browser opens in a separate window on that computer." : "Add your Steel API key in server setup, then refresh status here." : running ? "Restore the live view for this browser session, then sign in on the website if needed." : `Choose ${labels[provider]} for a task in chat. Your agent starts the browser when website work is needed. Website logins are saved separately for this agent and method.`}</p>
          <Button variant="outline" disabled={Boolean(busy) || loading} onClick={() => void (canReconnect ? browser.act("reconnect") : browser.refresh())}><RefreshCw />{canReconnect ? "Reconnect live view" : "Refresh status"}</Button>
        </div>}
      </BrowserViewport>
      </section>
      {children && <section className={styles.thread} aria-label="Browser conversation">
        <div className={styles.threadTitle}><h3>Browser chat</h3>
          <span>{working ? "Working" : "Live"}</span>
        </div>
        {children}
      </section>}
      </div>
      {reset && <div id={resetId} className={styles.reset} role="group" aria-labelledby={`${resetId}-title`} aria-describedby={`${resetId}-description`}>
        <p role="alert"><strong id={`${resetId}-title`}>{local ? `Reset ${labels[provider]}?` : "Use a fresh Steel login profile?"}</strong> <span id={`${resetId}-description`}>{local ? "This removes this agent’s saved website logins for this method." : "This clears this agent’s Steel cookies and saved sign-ins. Private sign-ins saved separately for individual routines stay in place."}</span></p>
        <div><Button ref={keepProfileRef} variant="outline" disabled={Boolean(busy)} onClick={() => { setReset(false); resetTriggerRef.current?.focus(); }}>Keep profile</Button>
          <Button variant="destructive" disabled={resetDisabled} onClick={() => { setReset(false); closeButtonRef.current?.focus(); void browser.act("reset"); }}>{local ? "Reset profile" : "Use fresh profile"}</Button></div>
      </div>}
      <footer className={styles.footer}><span>{local ? `Closes after ${BROWSER_IDLE_SECONDS / 60} idle minutes. Keep passwords and codes out of chat.` : `Closes after ${BROWSER_IDLE_SECONDS / 60} idle minutes or at the session deadline. Steel reuses this agent’s browser profile.`}</span><div>
        {!local && browser.open && <SavedSignIns key={browser.agentId} agentId={browser.agentId} disabled={resetDisabled || reset} />}
        {running && session?.viewerUrl && <a href={session.viewerUrl} target="_blank" rel="noopener noreferrer">Open live view<ExternalLink size={13} aria-hidden="true" /></a>}
        {canReconnect && session.viewerUrl && <button type="button" onClick={() => void browser.act("reconnect")} disabled={Boolean(busy) || loading}>Reconnect live view</button>}
        <button type="button" onClick={() => void browser.refresh()} disabled={Boolean(busy)}>Refresh status</button>
        {configured && <button ref={resetTriggerRef} type="button" aria-expanded={reset} aria-controls={resetId} onClick={() => setReset(true)} disabled={resetDisabled}>{local ? "Reset profile" : "Use fresh login profile"}</button>}
      </div></footer>
    </DialogContent>
  </Dialog>;
}
