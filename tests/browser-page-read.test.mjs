import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { chromium } from "playwright";
import { loadModule } from "./helpers/load-ts-module.mjs";

// Exercise the real browser adapter with real documents. The hook injects
// navigation at the read boundary so the execution-context race is repeatable.
async function fixture(t, hook = async (_page, _call, read) => read()) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext(), page = await context.newPage();
  await context.route("https://read.example.test/**", route => {
    const name = new URL(route.request().url()).pathname.slice(1) || "first";
    return route.fulfill({ contentType: "text/html", body: `<title>${name}</title><body>${name} document <a href="/${name}-link">${name} link</a></body>` });
  });
  await page.goto("https://read.example.test/first");
  let evaluations = 0, creations = 0;
  const wrapPage = actual => new Proxy(actual, {
    get(target, property) {
      if (property === "locator") return (...args) => {
        const locator = target.locator(...args);
        return new Proxy(locator, { get(inner, method) {
          if (method === "evaluate" || method === "evaluateAll") return (...values) => hook(target, ++evaluations, () => inner[method](...values));
          const value = inner[method]; return typeof value === "function" ? value.bind(inner) : value;
        } });
      };
      const value = target[property]; return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const entry = { browser, context: {
    pages: () => context.pages().map(wrapPage), browser: () => browser,
    newPage: async () => { creations++; return wrapPage(await context.newPage()); },
  }, metadata: {}, startedAt: new Date() };
  const filename = resolve("lib/browser-runtime.ts"), nativeRequire = createRequire(filename), target = { exports: {} };
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  runInNewContext(compiled.outputText, {
    module: target, exports: target.exports, process, URL, Buffer, setTimeout, clearTimeout, AbortController, AbortSignal, Error,
    aevloBrowserConnections: new Map([["local-read-fixture", entry]]),
    require(name) {
      if (name === "server-only") return {};
      if (name === "@/db/agent-browsers") return { agentBrowserStore: {} };
      if (name === "@/db/browser-session-cookies") return { sessionCookieSnapshotStore: { read: async () => null, write: async () => {}, delete: async () => {} } };
      if (name.startsWith("./")) return loadModule(`lib/${name.slice(2)}.ts`);
      return nativeRequire(name);
    },
  }, { filename });
  return { handle: await target.exports.localPlaywrightProvider.connect("local-read-fixture"), page, context, browser,
    evaluations: () => evaluations, creations: () => creations };
}

test("page evidence comes from one document even if navigation follows DOM extraction", async t => {
  const f = await fixture(t, async (page, call, read) => {
    const result = await read();
    if (call === 1) await page.goto("https://read.example.test/second");
    return result;
  });
  const evidence = await f.handle.read();
  assert.equal(evidence.url, "https://read.example.test/first");
  assert.equal(evidence.title, "first");
  assert.match(evidence.text, /^first document/);
  assert.deepEqual(JSON.parse(JSON.stringify(evidence.links)), [{ url: "https://read.example.test/first-link", label: "first link" }]);
  assert.equal(f.evaluations(), 1);
});

test("confirmation compares the complete document URL without returning query data", async t => {
  const f = await fixture(t);
  const exactUrl = "https://read.example.test/first?date=2027-01-02&token=private-token";
  await f.page.goto(exactUrl);
  const binding = { websiteUrl: exactUrl, allowedOrigins: ["https://read.example.test"], scope: "Read the scheduled report", inputs: {},
    confirmation: { text: "FIRST   document", url: exactUrl } };
  const verified = await f.handle.read(undefined, binding);
  assert.equal(verified.confirmationVerified, true);
  assert.equal(verified.url, "https://read.example.test/first");
  assert.doesNotMatch(JSON.stringify(verified), /date=|2027-01-02|private-token/);
  const wrongDate = await f.handle.read(undefined, { ...binding, confirmation: { ...binding.confirmation, url: exactUrl.replace("2027-01-02", "2027-01-03") } });
  assert.equal(wrongDate.confirmationVerified, false);
  const wrongOrigin = await f.handle.read(undefined, { ...binding, allowedOrigins: ["https://other.example.test"] });
  assert.equal(wrongOrigin.confirmationVerified, false);
  const wrongText = await f.handle.read(undefined, { ...binding, confirmation: { text: "Missing confirmation", url: exactUrl } });
  assert.equal(wrongText.confirmationVerified, false);
  const ordinaryRead = await f.handle.read();
  assert.equal(Object.hasOwn(ordinaryRead, "confirmationVerified"), false);
  assert.equal(ordinaryRead.url, "https://read.example.test/first");
});

test("Ctrl+W preserves the final browser page for sign-in and outcome verification", async t => {
  const f = await fixture(t);
  await assert.rejects(f.handle.action({ type: "press_key", key: "ctrl+w" }), error => {
    assert.equal(error.code, "BROWSER_LAST_TAB_REQUIRED");
    assert.match(error.message, /Stop browser/);
    return true;
  });
  assert.equal(f.page.isClosed(), false);
  assert.equal(f.context.pages().length, 1);
  assert.equal((await f.handle.read()).title, "first");
  assert.equal(f.creations(), 0, "The existing page remains in place rather than a new blank tab.");
});

test("Ctrl+W can close an extra tab while retaining another page in the same browser", async t => {
  const f = await fixture(t);
  const extra = await f.context.newPage();
  await extra.goto("https://read.example.test/second");
  await f.handle.action({ type: "press_key", key: "ctrl+w" });
  assert.equal(extra.isClosed(), true);
  assert.equal(f.page.isClosed(), false);
  assert.equal((await f.handle.read()).title, "first");
});

test("a destroyed navigation context is read again from the settled document", async t => {
  const f = await fixture(t, async (page, call, read) => {
    if (call === 1) return page.evaluate(async () => {
      location.assign("https://read.example.test/second");
      await new Promise(() => {});
    });
    return read();
  });
  const evidence = await f.handle.read();
  assert.equal(evidence.url, "https://read.example.test/second");
  assert.equal(evidence.title, "second");
  assert.match(evidence.text, /^second document/);
  assert.equal(f.evaluations(), 2);
  assert.equal(f.creations(), 0);
});

test("a closed page is replaced only by an already-open page in the same browser", async t => {
  let context;
  const f = await fixture(t, async (page, call, read) => {
    if (call === 1) {
      const replacement = await context.newPage();
      await replacement.goto("https://read.example.test/second");
      await page.close();
    }
    return read();
  });
  context = f.context;
  const evidence = await f.handle.read();
  assert.equal(evidence.title, "second");
  assert.equal(f.evaluations(), 2);
  assert.equal(f.creations(), 0, "Read recovery never creates another page.");
});

test("persistent context destruction is bounded to three snapshot attempts", async t => {
  const f = await fixture(t, async () => { throw new Error("Execution context was destroyed, most likely because of a navigation"); });
  await assert.rejects(f.handle.read(), /Execution context was destroyed/);
  assert.equal(f.evaluations(), 3);
  assert.equal(f.creations(), 0);
});

test("unrelated read errors and a closed browser are never retried or relaunched", async t => {
  const f = await fixture(t, async () => { throw new Error("Read failed for another reason"); });
  await assert.rejects(f.handle.read(), /another reason/);
  assert.equal(f.evaluations(), 1);
  await f.browser.close();
  await assert.rejects(f.handle.read());
  assert.equal(f.creations(), 0);
});

test("snapshot cancellation stops before reading and during navigation backoff", async t => {
  const stopped = new AbortController();
  const f = await fixture(t, async () => {
    setTimeout(() => stopped.abort(), 10);
    throw new Error("Execution context was destroyed, most likely because of a navigation");
  });
  const alreadyStopped = new AbortController(); alreadyStopped.abort();
  await assert.rejects(f.handle.read(alreadyStopped.signal), error => error.code === "BROWSER_CANCELLED");
  assert.equal(f.evaluations(), 0);
  await assert.rejects(f.handle.read(stopped.signal), error => error.code === "BROWSER_CANCELLED");
  assert.equal(f.evaluations(), 1, "Cancellation prevents another snapshot attempt.");
});

test("cancellation releases an in-flight read without waiting for its DOM response", async t => {
  let started, finish;
  const ready = new Promise(resolve => { started = resolve; }), pending = new Promise(resolve => { finish = resolve; });
  const f = await fixture(t, async (_page, _call, read) => { started(); await pending; return read(); });
  const stopped = new AbortController();
  const result = f.handle.read(stopped.signal).then(value => ({ value }), error => ({ error }));
  await ready; stopped.abort();
  const outcome = await Promise.race([result, new Promise(resolve => setTimeout(() => resolve({ timedOut: true }), 200))]);
  finish(); await result;
  assert.equal(outcome.error?.code, "BROWSER_CANCELLED");
  assert.equal(f.evaluations(), 1);
});
