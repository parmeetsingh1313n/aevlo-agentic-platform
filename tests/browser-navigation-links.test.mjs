import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { chromium } from "playwright";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { publicBrowserLinkUrl } = loadModule("lib/browser-navigation.ts");
const current = "https://student.glauniversity.in/Main/Index";

test("same-document fragment controls never become current-page navigation destinations", () => {
  for (const href of ["#!", "#", "#modal1", "#access_token=private", current, `${current}#!`, `${current}?token=private#modal1`]) {
    assert.equal(publicBrowserLinkUrl(href, current), "", `Reject same-document control: ${href}`);
  }
  assert.equal(publicBrowserLinkUrl("#modal1", `${current}?Login#old`), "");
});

test("public login routes and other documents remain navigable without exposing fragments", () => {
  assert.equal(publicBrowserLinkUrl("?Login", current), `${current}?Login=`);
  assert.equal(publicBrowserLinkUrl("?Login#private-token", current), `${current}?Login=`);
  assert.equal(publicBrowserLinkUrl("/Login/Index#private-token", current), "https://student.glauniversity.in/Login/Index");
  assert.equal(publicBrowserLinkUrl("https://example.com/help#private-token", current), "https://example.com/help");
});

test("explicit modal triggers are controls even when their href names another document", () => {
  assert.equal(publicBrowserLinkUrl("/Login/Index", current, true), "");
  assert.equal(publicBrowserLinkUrl("/Login/Index", current, false), "https://student.glauniversity.in/Login/Index");
});

test("link filtering keeps the existing public URL safety boundaries", () => {
  for (const href of [undefined, 1, "javascript:alert(1)", "file:///C:/private", "https://user:secret@example.com/", "https://example.com:9222/", "https://example.com/\nprivate", "x".repeat(2049)]) {
    assert.equal(publicBrowserLinkUrl(href, current), "");
  }
  assert.equal(publicBrowserLinkUrl("/Login/Index", "not a URL"), "");
});

test("runtime preserves a real navigation link after a modal trigger with the same href", async t => {
  const browser = await chromium.launch({ headless: true }); t.after(() => browser.close());
  const context = await browser.newContext(), page = await context.newPage();
  await context.route("https://navigation.example.test/Main/Index", route => route.fulfill({ contentType: "text/html", body:
    '<a href="/Login/Index" data-toggle="modal" data-target="#modal1">Open Login</a><a href="/Login/Index">Login page</a><a href="#!">Log In</a><a href="?Login">Legacy login</a>' }));
  await page.goto("https://navigation.example.test/Main/Index");
  const filename = resolve("lib/browser-runtime.ts"), nativeRequire = createRequire(filename), target = { exports: {} };
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  runInNewContext(compiled.outputText, {
    module: target, exports: target.exports, process, URL, Buffer, setTimeout, clearTimeout, AbortController, AbortSignal, Error,
    aevloBrowserConnections: new Map([["local-navigation-fixture", { context, metadata: {}, startedAt: new Date() }]]),
    require(name) {
      if (name === "server-only") return {};
      if (name === "@/db/agent-browsers") return { agentBrowserStore: {} };
      if (name === "@/db/browser-session-cookies") return { sessionCookieSnapshotStore: { read: async () => null, write: async () => {}, delete: async () => {} } };
      if (name.startsWith("./")) return loadModule(`lib/${name.slice(2)}.ts`);
      return nativeRequire(name);
    },
  }, { filename });
  const handle = await target.exports.localPlaywrightProvider.connect("local-navigation-fixture");
  const evidence = await handle.read();
  assert.deepEqual(JSON.parse(JSON.stringify(evidence.links)), [
    { url: "https://navigation.example.test/Login/Index", label: "Login page" },
    { url: "https://navigation.example.test/Main/Index?Login=", label: "Legacy login" },
  ]);
});
