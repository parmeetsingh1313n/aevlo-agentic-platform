import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("theme bootstrap stays executable on the server and inert on client mounts without breaking theme updates", {
  skip: process.env.AEVLO_THEME_BROWSER_TEST !== "1" && "Set AEVLO_THEME_BROWSER_TEST=1 and AEVLO_PLAYWRIGHT_MODULE_PATH for isolated browser checks.",
}, async (t) => {
  assert.ok(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH, "Point AEVLO_PLAYWRIGHT_MODULE_PATH at the installed Playwright module.");
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const esbuild = require("esbuild");
  const React = require("react");
  const { renderToString } = require("react-dom/server");
  const { loadModule } = await import("./helpers/load-ts-module.mjs");
  const { ThemeProvider } = loadModule("components/theme-provider.tsx");
  const serverControls = React.createElement("div", null,
    ...["dark", "light", "system"].map((theme) => React.createElement("button", { key: theme, id: theme, type: "button" }, theme)),
    React.createElement("output", { id: "theme", "data-theme": "", "data-resolved": "" }, "Pending"));
  const serverMarkup = renderToString(React.createElement(ThemeProvider, null, serverControls));
  assert.match(serverMarkup, /<script[^>]*type="text\/javascript"/);

  const bundle = await esbuild.build({ absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
    stdin: { sourcefile: "theme-provider-browser-fixture.tsx", loader: "tsx", resolveDir: fileURLToPath(new URL("..", import.meta.url)), contents: `
      import React, { useEffect, useState } from "react";
      import { createRoot, hydrateRoot } from "react-dom/client";
      import { ThemeProvider as LegacyProvider, useTheme } from "next-themes";
      import { ThemeProvider } from "./components/theme-provider";
      function Controls() {
        const { theme, resolvedTheme, setTheme } = useTheme();
        const [mounted, setMounted] = useState(false);
        useEffect(() => { setMounted(true); }, []);
        return <div>{["dark", "light", "system"].map(value =>
          <button key={value} id={value} type="button" onClick={() => setTheme(value)}>{value}</button>)}
          <output id="theme" data-theme={mounted ? theme ?? "" : ""} data-resolved={mounted ? resolvedTheme ?? "" : ""}>
            {mounted ? theme + ":" + resolvedTheme : "Pending"}
          </output></div>;
      }
      function OldWrapper({ children }) {
        return <LegacyProvider attribute="class" defaultTheme="light" enableSystem disableTransitionOnChange>{children}</LegacyProvider>;
      }
      window.recoverableErrors = [];
      window.startFixture = (mode) => {
        const Provider = mode === "legacy" ? OldWrapper : ThemeProvider;
        const tree = <React.StrictMode><Provider><Controls /></Provider></React.StrictMode>;
        const target = document.getElementById("fixture");
        if (mode === "hydrate") hydrateRoot(target, tree, { onRecoverableError: error => window.recoverableErrors.push(error.message) });
        else createRoot(target).render(tree);
      };
      window.fixtureLoaded = true;
    ` }, bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process = { env: { NODE_ENV: 'development' } };" } });
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  t.after(() => browser.close());
  const origin = "http://theme-qa.test";
  const scriptWarning = /Encountered a script tag while rendering React component/;
  const currentTheme = (page) => page.evaluate(() => ({
    className: document.documentElement.className, colorScheme: document.documentElement.style.colorScheme,
    theme: document.getElementById("theme").dataset.theme, resolved: document.getElementById("theme").dataset.resolved,
    storage: localStorage.getItem("theme"), errors: window.recoverableErrors,
  }));
  async function open({ ssr = false, saved = null, preference = "light" } = {}) {
    const context = await browser.newContext({ colorScheme: preference });
    await context.addInitScript((theme) => {
      if (theme === null) localStorage.removeItem("theme"); else localStorage.setItem("theme", theme);
    }, saved);
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text });
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body:
        `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="fixture">${ssr ? serverMarkup : ""}</div><script src="/fixture.js"></script></body></html>` });
      return route.fulfill({ status: 404, body: "Unknown local fixture" });
    });
    const page = await context.newPage();
    const errors = [], warnings = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (scriptWarning.test(message.text())) warnings.push(message.text());
      else if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(origin);
    await page.waitForFunction(() => window.fixtureLoaded === true);
    return { context, page, errors, warnings };
  }
  async function expectTheme(page, theme, resolved) {
    await page.waitForFunction(({ theme, resolved }) => {
      const output = document.getElementById("theme");
      return output?.dataset.theme === theme && output.dataset.resolved === resolved && document.documentElement.classList.contains(resolved);
    }, { theme, resolved });
    const result = await currentTheme(page);
    assert.equal(result.colorScheme, resolved);
    assert.deepEqual(result.errors, []);
  }

  const legacy = await open({ saved: "dark" });
  await legacy.page.evaluate(() => window.startFixture("legacy"));
  await expectTheme(legacy.page, "dark", "dark");
  await legacy.page.waitForFunction(() => document.querySelector("#fixture script"));
  assert.ok(legacy.warnings.length > 0, "The old wrapper must reproduce the React development warning.");
  assert.deepEqual(legacy.errors, []);
  await legacy.context.close();
  t.diagnostic("Old client mount reproduced the inline-script warning.");

  const mounted = await open({ saved: "dark" });
  await mounted.page.evaluate(() => window.startFixture("mount"));
  await expectTheme(mounted.page, "dark", "dark");
  assert.equal(await mounted.page.locator("#fixture script").getAttribute("type"), "text/plain");
  assert.deepEqual(mounted.warnings, []);
  assert.deepEqual(mounted.errors, []);
  await mounted.context.close();
  t.diagnostic("Shipping provider client mount stays warning-free and restores dark mode.");

  for (const scenario of [
    { saved: "dark", preference: "light", expected: "dark" },
    { saved: "system", preference: "dark", expected: "dark" },
    { saved: "system", preference: "light", expected: "light" },
    { saved: null, preference: "dark", expected: "light" },
  ]) {
    const fixture = await open({ ssr: true, ...scenario });
    const { page, context } = fixture;
    assert.equal(await page.locator("#fixture script").getAttribute("type"), "text/javascript");
    assert.equal(await page.locator("#theme").textContent(), "Pending", "React has not hydrated yet.");
    assert.equal(await page.evaluate(() => document.documentElement.className), scenario.expected,
      "The parser-executed server bootstrap must apply the saved/system theme before hydration.");
    assert.equal(await page.evaluate(() => document.documentElement.style.colorScheme), scenario.expected);
    await page.evaluate(() => window.startFixture("hydrate"));
    await expectTheme(page, scenario.saved ?? "light", scenario.expected);
    assert.deepEqual(fixture.warnings, []);
    assert.deepEqual(fixture.errors, []);

    if (scenario.saved === "dark") {
      await page.getByRole("button", { name: "light", exact: true }).click();
      await expectTheme(page, "light", "light");
      assert.equal((await currentTheme(page)).storage, "light");
      await page.getByRole("button", { name: "dark", exact: true }).click();
      await expectTheme(page, "dark", "dark");
      assert.equal((await currentTheme(page)).storage, "dark");
      await page.getByRole("button", { name: "system", exact: true }).click();
      await expectTheme(page, "system", "light");
      assert.equal((await currentTheme(page)).storage, "system");
      await page.emulateMedia({ colorScheme: "dark" });
      await expectTheme(page, "system", "dark");
      await page.emulateMedia({ colorScheme: "light" });
      await expectTheme(page, "system", "light");

      // A second same-origin tab generates real browser storage events.
      const otherTab = await context.newPage();
      await otherTab.goto(origin);
      await otherTab.evaluate(() => localStorage.setItem("theme", "dark"));
      await expectTheme(page, "dark", "dark");
      await otherTab.evaluate(() => localStorage.setItem("theme", "light"));
      await expectTheme(page, "light", "light");
      await otherTab.evaluate(() => localStorage.setItem("theme", "system"));
      await expectTheme(page, "system", "light");
      await page.emulateMedia({ colorScheme: "dark" });
      await expectTheme(page, "system", "dark");
      await otherTab.evaluate(() => localStorage.removeItem("theme"));
      await expectTheme(page, "light", "light");
      assert.equal((await currentTheme(page)).storage, "light");
      assert.deepEqual(fixture.warnings, []);
      assert.deepEqual(fixture.errors, []);
      await otherTab.close();
    }
    await context.close();
    t.diagnostic(`Server bootstrap and hydration passed for saved=${scenario.saved ?? "unset"}, system=${scenario.preference}.`);
  }
});
