"use client";

import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Keyboard, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import styles from "./desktop-panel.module.css";

/** A local noVNC client lets actual input renew the provider idle deadline. */
export function DesktopViewer({ url, agentName, onActivity }: { url: string; agentName: string; onActivity: () => void }) {
  const target = useRef<HTMLDivElement>(null);
  const [connection, setConnection] = useState("connecting");
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [text, setText] = useState("");
  const rfb = useRef<import("@novnc/novnc").default | null>(null);
  const activity = useRef(onActivity);
  useEffect(() => { activity.current = onActivity; }, [onActivity]);
  useEffect(() => {
    const surface = target.current;
    if (!surface) return;
    let cancelled = false;
    let client: import("@novnc/novnc").default | null = null;
    const input = () => { if (document.visibilityState === "visible") activity.current(); };
    const events = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"];
    events.forEach((event) => surface.addEventListener(event, input, { capture: true, passive: true }));
    void import("@novnc/novnc").then(({ default: RFB }) => {
      if (cancelled) return;
      const viewer = new URL(url);
      const socket = new URL(viewer.searchParams.get("path") || "websockify", viewer);
      socket.protocol = "wss:";
      socket.search = "";
      client = new RFB(surface, socket.href, { credentials: { password: viewer.searchParams.get("password") || "" }, shared: true });
      rfb.current = client;
      client.scaleViewport = true; client.resizeSession = false; client.background = "transparent";
      client.addEventListener("connect", () => { if (!cancelled) setConnection("connected"); });
      client.addEventListener("disconnect", () => { if (!cancelled) setConnection("disconnected"); });
      client.addEventListener("securityfailure", () => { if (!cancelled) setConnection("disconnected"); });
    }).catch(() => { if (!cancelled) setConnection("disconnected"); });
    return () => { cancelled = true; events.forEach((event) => surface.removeEventListener(event, input, true)); client?.disconnect(); rfb.current = null; };
  }, [url]);
  const paste = () => {
    if (!text || !rfb.current) return;
    activity.current(); rfb.current.clipboardPasteFrom(text); rfb.current.focus();
    rfb.current.sendKey(0xffe3, "ControlLeft", true);
    rfb.current.sendKey(0x76, "KeyV");
    rfb.current.sendKey(0xffe3, "ControlLeft", false);
    setText(""); setKeyboardOpen(false);
  };
  return <div className={styles.viewer}>
    <div ref={target} className={styles.vnc} role="application" aria-label={`${agentName} cloud desktop. Use the mouse and keyboard to operate it.`} />
    {connection !== "connected" && <div role="status" className={styles.connection}>{connection === "connecting" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <AlertCircle />}<span>{connection === "connecting" ? "Connecting to your desktop…" : "Desktop connection ended. Use Reconnect to restore the view."}</span></div>}
    {connection === "connected" && <Button className={styles.keyboard} size="sm" variant="outline" onClick={() => setKeyboardOpen(!keyboardOpen)} aria-expanded={keyboardOpen}><Keyboard />Paste text</Button>}
    {keyboardOpen && <form className={styles.keyboardForm} onSubmit={(event) => { event.preventDefault(); paste(); }}><label htmlFor="desktop-paste">Paste into the focused desktop field</label><input id="desktop-paste" autoFocus type="text" value={text} onChange={(event) => setText(event.target.value)} maxLength={4000} autoComplete="off" /><Button type="submit" size="sm" disabled={!text}>Paste</Button><Button type="button" size="sm" variant="ghost" onClick={() => { setKeyboardOpen(false); setText(""); }}>Cancel</Button></form>}
  </div>;
}
