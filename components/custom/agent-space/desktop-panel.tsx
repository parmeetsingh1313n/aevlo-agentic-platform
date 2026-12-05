"use client";

import { useRef, useState } from "react";
import { ExternalLink, LoaderCircle, Maximize2, Monitor, Pause, Play, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useDesktop } from "./desktop-provider";
import { DesktopViewer } from "./desktop-viewer";
import styles from "./desktop-panel.module.css";
import Image from "next/image";

const statusNames: Record<string, string> = { not_configured: "Setup needed", stopped: "Ready to start", starting: "Starting", running: "Active", paused: "Paused", expired: "Session ended", error: "Unavailable" };

export function DesktopPreview() {
  const vm = useDesktop();
  const [failedFrame, setFailedFrame] = useState(-1);
  if (!vm) return null;
  const { desktop, loading, busy, frame } = vm;
  const running = desktop?.status === "running";
  const setup = desktop?.status === "not_configured";
  return <section className={styles.preview} aria-label="Agent VM desktop">
    <div className={styles.heading}><h3><Monitor size={15} aria-hidden="true" />VM desktop</h3><span className={styles.status} data-running={running}>{loading ? "Checking" : statusNames[desktop?.status ?? "error"]}</span></div>
    <button type="button" className={styles.screen} onClick={() => vm.setOpen(true)} aria-label="Open VM desktop">
      {running && failedFrame !== frame ? <Image unoptimized width={1280} height={800} src={`/api/agent/desktop/preview?agentId=${encodeURIComponent(vm.agentId)}&frame=${frame}`} alt="Current agent desktop" onError={() => setFailedFrame(frame)} /> : <><Monitor aria-hidden="true" /><span>{loading ? "Checking your desktop…" : running ? "Open your active desktop" : desktop?.status === "paused" ? "Pick up where you left off" : "A computer for your agent"}</span></>}
      <span className={styles.expand}><Maximize2 aria-hidden="true" /></span>
    </button>
    <p className={styles.copy}>{setup ? "Connect E2B to open a cloud desktop for this agent." : "Browser, files and terminal. Pauses after 2 idle minutes."}</p>
    <div className={styles.actions}>
      <Button size="sm" variant={running ? "outline" : "default"} disabled={loading || Boolean(busy)} onClick={() => { vm.setOpen(true); if (!setup && !running && desktop?.status !== "expired") void vm.act("start"); }}>
        {busy ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : running ? <Maximize2 /> : <Play />}{setup ? "Set up desktop" : running ? "Open desktop" : desktop?.status === "paused" ? "Resume desktop" : "Start desktop"}
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label="Refresh desktop status" disabled={Boolean(busy)} onClick={() => void vm.refresh()}><RefreshCw size={14} /></Button>
    </div>
    {vm.error && <p role="alert" className={styles.error}>{vm.error}</p>}
  </section>;
}

export function DesktopOverlay() {
  const vm = useDesktop();
  const [reset, setReset] = useState(false);
  const activityAt = useRef(0);
  if (!vm) return null;
  const { desktop, loading, busy, open } = vm;
  const running = desktop?.status === "running";
  const setup = desktop?.status === "not_configured";
  const expired = desktop?.status === "expired";
  return <Dialog open={open} onOpenChange={(value) => { vm.setOpen(value); if (!value) setReset(false); }}>
    <DialogContent className={styles.dialog} showCloseButton={false}>
      <header className={styles.toolbar}>
        <div className={styles.identity}><Monitor aria-hidden="true" /><div><DialogTitle>VM desktop</DialogTitle><p>{vm.agentName}</p></div><span className={styles.status} data-running={running}>{busy ? "Working" : loading ? "Checking" : statusNames[desktop?.status ?? "error"]}</span></div>
        <div className={styles.controls}>
          <Button variant="outline" size="sm" disabled={!running || Boolean(busy)} onClick={() => void vm.act("reconnect")}><RefreshCw />Reconnect</Button>
          <Button variant="outline" size="sm" disabled={setup || expired || loading || Boolean(busy)} onClick={() => void vm.act(running ? "pause" : "start")}>{running ? <Pause /> : <Play />}{running ? "Pause" : "Resume"}</Button>
          <Button variant="ghost" size="icon-lg" aria-label="Close VM desktop" onClick={() => { vm.setOpen(false); setReset(false); }}><X /></Button>
        </div>
      </header>
      <DialogDescription className="sr-only">Your agent’s persistent cloud computer. Log in to websites directly here, then return to chat to continue the task.</DialogDescription>
      {vm.error && <p role="alert" className={styles.notice}>{vm.error} <button className="underline underline-offset-4" onClick={() => void vm.refresh()}>Refresh status</button></p>}
      <div className={styles.content}>
        {running && desktop.viewerUrl && !busy ? <DesktopViewer key={desktop.viewerUrl} url={desktop.viewerUrl} agentName={vm.agentName} onActivity={() => { if (Date.now() - activityAt.current >= 30_000) { activityAt.current = Date.now(); void vm.act("heartbeat"); } }} /> : <div className={styles.empty}>
          {busy || loading ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Monitor aria-hidden="true" />}
          <h3>{busy ? busy === "pause" ? "Pausing your desktop" : "Connecting your desktop" : loading ? "Checking your desktop" : setup ? "Your cloud desktop starts here" : expired ? "This desktop session has ended" : desktop?.status === "paused" ? "Everything right where you left it" : "A separate computer for this agent"}</h3>
          <p>{busy || loading ? "We’re checking the cloud session. Your saved agent and conversation are still here." : setup ? "Create a free E2B Hobby account, then add E2B_API_KEY to the project’s .env.local. E2B includes $100 in one-time usage credits. No credit card is required." : expired ? "The provider no longer has this session. Start a new desktop to continue; the old desktop’s files and website sessions cannot be recovered." : desktop?.status === "paused" ? "Resume the same Linux desktop, with your browser and files preserved. Sign in to websites here, then tell the agent to continue in chat." : "Use a browser, manage files and open the terminal. Starting enables desktop tasks for this agent and uses your E2B credits."}</p>
          {!busy && !loading && <div className={styles.actions}>{setup ? <><Button render={<a href="https://console.e2b.dev/sign-up" target="_blank" rel="noopener noreferrer" />}><ExternalLink />Get free E2B credits</Button><Button variant="outline" onClick={() => void vm.refresh()}><RefreshCw />Check connection</Button></> : expired ? <Button onClick={() => setReset(true)}><Play />Start a new desktop</Button> : <Button onClick={() => void vm.act("start")}><Play />{desktop?.status === "paused" ? "Resume desktop" : "Start desktop"}</Button>}</div>}
        </div>}
      </div>
      {reset && <div className={styles.reset}><p><strong>Reset this desktop?</strong> This permanently removes its files and website logins. Your agent and saved conversation stay available.</p><div className={styles.actions}><Button variant="outline" disabled={Boolean(busy)} onClick={() => setReset(false)}>Keep desktop</Button><Button variant="destructive" disabled={Boolean(busy)} onClick={() => { setReset(false); void vm.act("reset"); }}>Reset desktop</Button></div></div>}
      <footer className={styles.footer}><span>Automatically pauses after 2 idle minutes. Website passwords belong in the desktop.</span>{desktop?.sessionId && <button type="button" disabled={Boolean(busy)} onClick={() => setReset(true)}>Reset desktop</button>}</footer>
    </DialogContent>
  </Dialog>;
}
