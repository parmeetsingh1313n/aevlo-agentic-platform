import type { BrowserContext } from "playwright";
import type { MonitorConfig } from "./website-monitor";
import { extractMonitorDom, monitorRequestAllowed } from "./website-monitor-dom";
import { MonitorCollectionError } from "./website-monitor-collector";

/** Fixed preload code runs in every new document and child frame before site code. */
function blockMonitorServiceWorkerRegistration() {
  if (typeof ServiceWorkerContainer === "undefined") return;
  const blocked = Object.freeze(function monitorServiceWorkerRegistrationBlocked() {
    return Promise.reject(new DOMException("Service-worker registration is unavailable during monitoring.", "NotAllowedError"));
  });
  Object.defineProperty(ServiceWorkerContainer.prototype, "register", { value: blocked, writable: false, configurable: false });
}

/** Do not invoke a potentially native register method to test whether it is blocked. */
function monitorServiceWorkerGuardInstalled(): boolean {
  if (!("serviceWorker" in navigator)) return true;
  if (typeof ServiceWorkerContainer === "undefined") return false;
  const descriptor = Object.getOwnPropertyDescriptor(ServiceWorkerContainer.prototype, "register");
  return descriptor?.value?.name === "monitorServiceWorkerRegistrationBlocked" &&
    descriptor.writable === false && descriptor.configurable === false && Object.isFrozen(descriptor.value);
}

/** A fresh page on an exclusively leased browser, using fixed DOM code only. */
export async function observeMonitorDocument(context: BrowserContext, config: MonitorConfig, signal: AbortSignal,
  validate: (url: string) => Promise<string>) {
  const check = () => { if (signal.aborted) throw new MonitorCollectionError("The monitor was stopped.", "MONITOR_CANCELLED"); };
  const workerUnsupported = () => new MonitorCollectionError("The browser's service-worker state could not be isolated for a read-only monitor. Its baseline was preserved.", "MONITOR_SERVICE_WORKER_UNSUPPORTED");
  const assertNoWorkers = () => {
    check();
    try { if (context.serviceWorkers().length === 0) return; } catch { /* Introspection must be available. */ }
    throw workerUnsupported();
  };
  check();
  await validate(config.targetUrl); check();
  assertNoWorkers();
  let unsupported = false;
  // Keep these guards in place through provider shutdown. Removing them after
  // extraction would expose background requests while session cleanup runs.
  await context.route("**/*", async route => {
    const request = route.request();
    try {
      check();
      if (!monitorRequestAllowed({ method: request.method(), url: request.url(), resourceType: request.resourceType() }, config)) throw new Error("MONITOR_REQUEST_BLOCKED");
      await validate(request.url()); check(); await route.continue();
    } catch { unsupported = true; await route.abort("blockedbyclient").catch(() => {}); }
  });
  await context.routeWebSocket("**/*", socket => { unsupported = true; socket.close(); });
  try { await context.addInitScript(blockMonitorServiceWorkerRegistration); }
  catch { check(); throw workerUnsupported(); }
  check();
  for (const old of context.pages()) await old.close({ runBeforeUnload: false });
  const page = await context.newPage();
  const abort = () => { void page.close({ runBeforeUnload: false }).catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    check();
    try {
      const cdp = await context.newCDPSession(page);
      try {
        // Dormant registrations can wake independently of page requests. Clear
        // only this website's workers; its login cookies and other storage survive.
        await cdp.send("Storage.clearDataForOrigin", { origin: new URL(config.targetUrl).origin, storageTypes: "service_workers" });
        await cdp.send("Network.enable");
        await cdp.send("Network.setBypassServiceWorker", { bypass: true });
      } finally { await cdp.detach(); }
      if (!await page.evaluate(monitorServiceWorkerGuardInstalled)) throw workerUnsupported();
    } catch { check(); throw workerUnsupported(); }
    assertNoWorkers();
    check();
    await page.goto(config.targetUrl, { waitUntil: "networkidle", timeout: config.limits.timeoutSeconds * 1000 });
    check();
    assertNoWorkers();
    if (!await page.evaluate(monitorServiceWorkerGuardInstalled)) throw workerUnsupported();
    const snapshot = await page.locator("body").evaluate(extractMonitorDom, config, { timeout: 10_000, signal });
    check();
    assertNoWorkers();
    if (unsupported) throw new MonitorCollectionError("This website requires a request outside the reviewed read-only collection. Its baseline was preserved.", "MONITOR_UNSUPPORTED_REQUEST");
    return snapshot;
  } finally {
    signal.removeEventListener("abort", abort);
    await page.close({ runBeforeUnload: false });
  }
}
