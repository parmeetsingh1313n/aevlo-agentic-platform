"use client";

import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import styles from "./cloud-backdrop.module.css";

type NetworkConnection = EventTarget & { saveData?: boolean; effectiveType?: string };

const HANDOFF_SECONDS = 1.2;
const FADE_MS = 500;

export function CloudBackdrop() {
  const backdropRef = useRef<HTMLDivElement>(null);
  const firstVideoRef = useRef<HTMLVideoElement>(null);
  const secondVideoRef = useRef<HTMLVideoElement>(null);
  const [hasFrame, setHasFrame] = useState(false);

  const [paused, setPaused] = useState(false);
  const userPaused = useRef(false);
  const syncPlayback = useRef<(() => void) | null>(null);

  useEffect(() => {
    const backdrop = backdropRef.current;
    const first = firstVideoRef.current;
    const second = secondVideoRef.current;
    if (!backdrop || !first || !second) return;

    const videos = [first, second];
    const hero = backdrop.parentElement ?? backdrop;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const reducedData = window.matchMedia("(prefers-reduced-data: reduce)");
    const mobile = window.matchMedia("(max-width: 820px)");
    const connection = (navigator as Navigator & { connection?: NetworkConnection }).connection;
    let visible = false;
    let disposed = false;
    let failed = false;
    let active = 0;
    let incoming: number | null = null;
    let retiring: number | null = null;
    let generation = 0;
    let pending = false;
    let frameId: number | undefined;
    let frameVideo: HTMLVideoElement | undefined;
    let standbyFrameId: number | undefined;
    let standbyFrameVideo: HTMLVideoElement | undefined;
    let fadeTimer: number | undefined;
    let sourceKey = "";
    let objectUrl: string | undefined;
    let loading: AbortController | undefined;

    const motionAllowed = () => !reducedMotion.matches && !reducedData.matches &&
      !connection?.saveData && connection?.effectiveType !== "slow-2g" && connection?.effectiveType !== "2g";
    const shouldPlay = () => !disposed && !failed && visible && !userPaused.current && !document.hidden && motionAllowed();

    const cancelFrame = () => {
      if (frameId !== undefined) frameVideo?.cancelVideoFrameCallback(frameId);
      frameId = undefined;
      frameVideo = undefined;
    };
    const retire = () => {
      if (fadeTimer !== undefined) window.clearTimeout(fadeTimer);
      fadeTimer = undefined;
      if (retiring !== null) {
        const video = videos[retiring];
        // Hide first, then seek. The incoming layer stays fully opaque above it.
        videos[active].dataset.layer = "front";
        video.dataset.layer = "standby";
        video.pause();
        if (video.readyState >= 1) video.currentTime = 0;
      }
      retiring = null;
    };
    const pause = () => {
      generation++;
      if (loading) { loading.abort(); loading = undefined; sourceKey = ""; }
      pending = false;
      incoming = null;
      cancelFrame();
      if (standbyFrameId !== undefined) standbyFrameVideo?.cancelVideoFrameCallback(standbyFrameId);
      standbyFrameId = undefined;
      standbyFrameVideo = undefined;
      retire();
      videos.forEach(video => video.pause());
    };

    const unload = () => {
      videos.forEach(video => {
        if (video.hasAttribute("src")) { video.removeAttribute("src"); video.load(); }
      });
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = undefined;
      sourceKey = "";
    };

    const loadSource = async (source: string) => {
      const controller = new AbortController();
      const version = generation;
      loading = controller;
      sourceKey = source;
      try {
        // One download feeds both decoders, including in development where
        // static responses otherwise trigger two concurrent range requests.
        const response = await fetch(source, { signal: controller.signal, cache: "force-cache" });
        if (!response.ok) throw new Error("Cloud media unavailable");
        const blob = await response.blob();
        if (disposed || version !== generation || loading !== controller) return;
        objectUrl = URL.createObjectURL(blob);
        videos.forEach(video => { video.src = objectUrl!; video.load(); });
        if (shouldPlay()) play(active);
      } catch {
        if (disposed || version !== generation || controller.signal.aborted) return;
        failed = true;
        sync();
      } finally {
        if (loading === controller) loading = undefined;
      }
    };

    const reveal = (index: number, version: number) => {
      if (version !== generation || !shouldPlay() || incoming !== index) return;
      standbyFrameId = undefined;
      standbyFrameVideo = undefined;
      cancelFrame();
      retiring = active;
      active = index;
      incoming = null;
      // Fade only the upper incoming layer; keep the outgoing layer opaque.
      videos[index].dataset.layer = "incoming";
      backdrop.dataset.cloudFront = String(index);
      fadeTimer = window.setTimeout(() => {
        if (version === generation && shouldPlay()) retire();
      }, FADE_MS + 80);
      watch();
    };

    const play = (index: number) => {
      if (!shouldPlay()) return;
      const version = generation;
      if (index === active) pending = true;
      void videos[index].play().then(() => {
        if (disposed || version !== generation) return;
        if (index === active) pending = false;
        if (!shouldPlay()) { pause(); return; }
        if (index === active) watch();
      }).catch((error: unknown) => {
        if (disposed || version !== generation) return;
        if (index === active) pending = false;
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          failed = true;
          sync();
        } else if (incoming === index) incoming = null;
      });
    };

    const checkHandoff = () => {
      const video = videos[active];
      if (!shouldPlay() || incoming !== null || retiring !== null || !Number.isFinite(video.duration)) return;
      if (video.currentTime >= video.duration - HANDOFF_SECONDS) {
        const next = 1 - active;
        if (videos[next].readyState >= 2 && !videos[next].seeking) {
          incoming = next;
          play(next);
        }
      }
    };

    // One frame callback reads time from the front layer. React only changes
    // when the initial frame appears; CSS performs each half-second handoff.
    const watch = () => {
      cancelFrame();
      const video = videos[active];
      if (!shouldPlay() || video.paused || !video.requestVideoFrameCallback) return;
      const version = generation;
      frameVideo = video;
      frameId = video.requestVideoFrameCallback(() => {
        frameId = undefined;
        if (version !== generation || !shouldPlay()) return;
        checkHandoff();
        watch();
      });
    };

    const sync = () => {
      if (disposed) return;
      if (!motionAllowed() || failed) {
        pause();
        unload();
        setHasFrame(false);
        return;
      }
      if (!shouldPlay()) { pause(); return; }
      const source = mobile.matches ? "/landing/clouds-mobile.mp4?v=2" : "/landing/clouds-desktop.mp4?v=2";
      if (sourceKey !== source) {
        pause();
        unload();
        active = 0;
        backdrop.dataset.cloudFront = "0";
        setHasFrame(false);
        videos.forEach((video, index) => {
          video.dataset.layer = index === 0 ? "front" : "standby";
        });
        void loadSource(source);
        return;
      }
      if (videos[active].hasAttribute("src") && videos[active].paused && !pending) play(active);
    };

    const playingHandlers = videos.map((video, index) => () => {
      if (!shouldPlay()) { pause(); return; }
      if (index === incoming) {
        const version = generation;
        if (video.requestVideoFrameCallback) {
          standbyFrameVideo = video;
          standbyFrameId = video.requestVideoFrameCallback(() => reveal(index, version));
        } else reveal(index, version);
      } else if (index === active) {
        setHasFrame(true);
        watch();
      } else if (index !== retiring) video.pause();
    });
    const timeHandlers = videos.map((video, index) => () => {
      if (index === active && !video.requestVideoFrameCallback) checkHandoff();
    });
    const endedHandlers = videos.map((video, index) => () => {
      if (index !== active) { video.pause(); return; }
      // A failed/stalled standby must never leave a frozen final frame visible.
      failed = true;
      sync();
    });
    const errorHandler = () => { failed = true; sync(); };
    videos.forEach((video, index) => {
      video.addEventListener("playing", playingHandlers[index]);
      video.addEventListener("timeupdate", timeHandlers[index]);
      video.addEventListener("ended", endedHandlers[index]);
      video.addEventListener("error", errorHandler);
    });
    document.addEventListener("visibilitychange", sync);
    reducedMotion.addEventListener("change", sync);
    reducedData.addEventListener("change", sync);
    mobile.addEventListener("change", sync);
    connection?.addEventListener("change", sync);

    syncPlayback.current = sync;
    const observer = new IntersectionObserver(([entry]) => {
      if (disposed || !entry) return;
      visible = entry.isIntersecting && entry.intersectionRatio > 0;
      sync();
    });
    observer.observe(hero);

    return () => {
      disposed = true;
      syncPlayback.current = null;
      pause();
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      reducedMotion.removeEventListener("change", sync);
      reducedData.removeEventListener("change", sync);
      mobile.removeEventListener("change", sync);
      connection?.removeEventListener("change", sync);
      videos.forEach((video, index) => {
        video.removeEventListener("playing", playingHandlers[index]);
        video.removeEventListener("timeupdate", timeHandlers[index]);
        video.removeEventListener("ended", endedHandlers[index]);
        video.removeEventListener("error", errorHandler);
      });
      unload();
    };
  }, []);

  return (
    <>
    <div ref={backdropRef} className={styles.backdrop} data-frame={hasFrame} data-cloud-front="0">
      <video ref={firstVideoRef} className={styles.video} data-layer="front"
        width={1280} height={720} poster="/landing/cloud-poster.webp" preload="auto"
        muted playsInline disablePictureInPicture aria-hidden="true" tabIndex={-1} />
      <video ref={secondVideoRef} className={styles.video} data-layer="standby"
        width={1280} height={720} poster="/landing/cloud-poster.webp" preload="auto"
        muted playsInline disablePictureInPicture aria-hidden="true" tabIndex={-1} />
    </div>
    {hasFrame && (
      <button className={styles.playback} type="button" aria-label={paused ? "Play cloud animation" : "Pause cloud animation"}
        onClick={() => {
          userPaused.current = !userPaused.current;
          setPaused(userPaused.current);
          syncPlayback.current?.();
        }}>
        {paused ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}
      </button>
    )}
    </>
  );
}
