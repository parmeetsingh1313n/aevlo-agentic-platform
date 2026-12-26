import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("screen and panel loaders center on their own bounds, skip fast loads and respect reduced motion", async t => {
  const { default: PageLoading } = loadModule("app/loading.tsx");
  const { default: WorkspaceLoading } = loadModule("app/workspace/loading.tsx");
  const { BrandLoader } = loadModule("components/brand-loader.tsx");
  const css = await readFile("components/brand-loader.module.css", "utf8");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "no-preference" });

  for (const [element, label, variant] of [
    [createElement(PageLoading), "Loading Aevlo", "screen"],
    [createElement(WorkspaceLoading), "Loading workspace", "screen"],
    [createElement(BrandLoader, { label: "Loading tools", variant: "cover" }), "Loading tools", "cover"],
  ]) {
    await page.setContent(`<!doctype html><style>
      body{margin:0;--background:#f6f5f1;--foreground:#20211f;--primary:#e76840}
      main{position:relative;margin:56px 0 0 20%;height:60vh}
      ${css}</style><main>${renderToStaticMarkup(element)}</main>`);
    const status = page.locator(`[data-brand-loader="${variant}"]`);
    const timing = await status.evaluate(el => {
      const reveal = el.getAnimations()[0];
      reveal.pause();
      reveal.currentTime = 100;
      const hidden = getComputedStyle(el).visibility;
      reveal.finish();
      return [hidden, getComputedStyle(el).visibility, getComputedStyle(el).backdropFilter];
    });
    assert.deepEqual(timing, ["hidden", "visible", "blur(12px) saturate(0.85)"]);
    assert.equal(await status.textContent(), label);
    const mark = status.locator("svg");
    assert.equal(await mark.getAttribute("aria-hidden"), "true");
    for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const offset = await mark.evaluate((svg, variant) => {
        const area = variant === "cover" ? svg.closest("main").getBoundingClientRect()
          : { left: 0, top: 0, width: innerWidth, height: innerHeight };
        const bounds = svg.getBBox();
        const center = new DOMPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
          .matrixTransform(svg.getScreenCTM());
        return Math.hypot(center.x - area.left - area.width / 2, center.y - area.top - area.height / 2);
      }, variant);
      assert.ok(offset < 1, `${label} is off center by ${offset}px`);
    }
    assert.deepEqual(await mark.evaluate(svg => svg.getAnimations({ subtree: true })
      .map(a => a.effect.getTiming().delay)), [150, 150, 150, 150]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await mark.evaluate(svg => svg.getAnimations({ subtree: true }).length), 0);
    assert.equal(await status.locator("span").evaluate(el => getComputedStyle(el).clipPath), "none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
});

async function openFixture(t) {
  const bundle = await build({
    bundle: true, write: false, outdir: "out", jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"development"' },
    banner: { js: "var process = { env: { NODE_ENV: 'development' } };" },
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import { StrictMode, startTransition, useState } from "react";
      import { createRoot } from "react-dom/client";
      import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
      import { LoadingLayer, ScreenLoading } from "./components/loading-layer";
      import { onRouterTransitionStart } from "./instrumentation-client";
      function Fixture() {
        const [requests, setRequests] = useState([]);
        window.requests = setRequests;
        window.begin = href => startTransition(async () => {
          onRouterTransitionStart(href);
          await new Promise(resolve => { window.finish = resolve; });
        });
        return <PathnameContext.Provider value="/workspace">
          <LoadingLayer>
            <main style={{backdropFilter:"blur(1px)",width:250,height:180}}>
              {requests.map(label => <ScreenLoading label={label} key={label} />)}
              <button>Continue</button>
            </main>
          </LoadingLayer>
        </PathnameContext.Provider>;
      }
      createRoot(document.getElementById("app")).render(<StrictMode><Fixture /></StrictMode>);
    ` },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.route("https://loader.test/**", route => route.fulfill({
    contentType: "text/html", body: '<!doctype html><div id="app"></div>',
  }));
  await page.goto("https://loader.test/workspace");
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  page.setDefaultTimeout(5000);
  const loader = page.locator('[data-brand-loader="screen"]');
  await page.getByText("Continue").waitFor();
  t.after(() => assert.deepEqual(errors, []));
  return { page, loader };
}

test("overlapping foreground requests share a single dismissible screen through navigation", async t => {
  const { page, loader } = await openFixture(t);
  await page.evaluate(() => { window.begin("/workspace#routines"); });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await loader.count(), 0);
  await page.evaluate(() => window.finish());
  await page.evaluate(() => { window.begin("/workspace/agent"); });
  await loader.waitFor();
  assert.equal(await loader.textContent(), "Loading Aevlo");
  assert.deepEqual(await loader.boundingBox(), { x: 0, y: 0, ...page.viewportSize() });
  const original = await loader.elementHandle();
  await page.evaluate(() => window.requests(["History", "Tools"]));
  await loader.filter({ hasText: "Tools" }).waitFor();
  await page.evaluate(() => { window.finish(); window.requests(["History"]); });
  await loader.filter({ hasText: "History" }).waitFor();
  assert.equal(await loader.count(), 1);
  assert.equal(await original.evaluate(el => el.isConnected), true, "no restart during a handoff");
  await page.keyboard.press("Escape");
  await loader.waitFor({ state: "detached" });
  assert.equal(await page.getByRole("status").textContent(), "History");
  await page.evaluate(() => window.requests([]));
  await page.getByRole("status").waitFor({ state: "detached" });
  await page.evaluate(() => window.requests(["Retry"]));
  await loader.waitFor();
  await page.getByText("Hide loading screen").evaluate(button => button.getAnimations()[0].finish());
  await page.getByText("Hide loading screen").click();
  await loader.waitFor({ state: "detached" });
  await page.evaluate(() => window.requests([]));
  await page.getByRole("status").waitFor({ state: "detached" });
});

test("the screen finishes the current two-second loop after fast and slow responses", async t => {
  const { page, loader } = await openFixture(t);
  for (const iteration of [1, 2]) {
    await page.evaluate(() => window.requests(["Loading tools"]));
    await loader.waitFor();
    await loader.evaluate(el => {
      window.cycles = [];
      const svg = el.querySelector("svg");
      const [clock] = svg.getAnimations({ subtree: true });
      svg.addEventListener("animationiteration", event => {
        if (event.animationName === clock.animationName) window.cycles.push(event.elapsedTime);
      });
    });
    // Let Chromium run the real CSS animation and resolve midway through a loop.
    await page.waitForFunction(n => {
      const svg = document.querySelector("[data-brand-loader] svg");
      const timing = svg.getAnimations({ subtree: true })[0].effect.getComputedTiming();
      return timing.currentIteration === n - 1 && timing.progress > 0.35;
    }, iteration);
    await page.evaluate(() => window.requests([]));
    await page.getByText("Hide loading screen").waitFor({ state: "detached" });
    assert.equal(await loader.isVisible(), true, "ready content must stay covered mid-loop");
    await loader.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => window.cycles), iteration === 1 ? [2] : [2, 4]);
  }
});

test("a new request during the fade resumes the same A and finishes the next loop", async t => {
  const { page, loader } = await openFixture(t);
  await page.evaluate(() => window.requests(["Opening"]));
  await loader.waitFor();
  const original = await loader.elementHandle();
  await loader.evaluate(el => {
    const svg = el.querySelector("svg");
    // The iteration bubbles from the SVG to the backdrop after the fade starts.
    el.addEventListener("animationiteration", () => {
      window.fading = el.getAnimations().some(a => a.effect.getTiming().duration === 140);
      window.requests(["More"]);
    }, { once: true });
    window.cycles = [];
    const [clock] = svg.getAnimations({ subtree: true });
    svg.addEventListener("animationiteration", event => {
      if (event.animationName === clock.animationName) window.cycles.push(event.elapsedTime);
    });
    window.requests([]);
  });
  await loader.filter({ hasText: "More" }).waitFor();
  assert.equal(await page.evaluate(() => window.fading), true);
  await page.waitForFunction(() => {
    const svg = document.querySelector("[data-brand-loader] svg");
    const clock = svg.getAnimations({ subtree: true })[0];
    return clock.playState === "running" && clock.effect.getComputedTiming().progress > 0.2;
  });
  assert.equal(await original.evaluate(el => el.isConnected), true);
  await page.evaluate(() => window.requests([]));
  await loader.waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => window.cycles), [2, 4]);
});

test("a hidden or motion-free mark never holds ready content for a loop", async t => {
  const { page, loader } = await openFixture(t);
  // Extend the reveal delay so a slow test host cannot accidentally start the logo.
  await page.addStyleTag({ content: "[data-brand-loader] { --reveal-delay: 10s !important }" });
  await page.evaluate(() => window.requests(["Fast"]));
  await loader.waitFor({ state: "attached" });
  assert.equal(await loader.isVisible(), false);
  await page.evaluate(() => window.requests([]));
  await loader.waitFor({ state: "detached", timeout: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addStyleTag({ content: "[data-brand-loader] { --reveal-delay: 0s !important }" });
  await page.evaluate(() => window.requests(["Reduced motion"]));
  await loader.waitFor();
  await page.evaluate(() => window.requests([]));
  await loader.waitFor({ state: "detached", timeout: 1000 });
});
