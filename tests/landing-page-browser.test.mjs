import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { landingSamples } = loadModule("components/landing/landing-samples.ts");
const enabled = process.env.AEVLO_LANDING_BROWSER_TEST === "1";
const baseURL = process.env.AEVLO_LANDING_URL ?? "http://127.0.0.1:3000";

// DOMContentLoaded can fire while the server-rendered loading screen is still
// covering the controls and the sample editor has yet to hydrate.
async function openLanding(page, reload = false) {
  const options = { waitUntil: "domcontentloaded" };
  if (reload) await page.reload(options);
  else await page.goto(baseURL, options);
  await page.locator('[data-brand-loader="screen"]').waitFor({ state: "detached" });
}

function sameOriginRequests(requests) {
  return requests.filter((url) => {
    if (!url.startsWith("http")) return false;
    return new URL(url).origin !== new URL(baseURL).origin;
  });
}

test("landing route has one readable main story and working account/navigation controls", {
  skip: !enabled && "Set AEVLO_LANDING_BROWSER_TEST=1 with a running local app for landing browser checks.",
}, async (t) => {
  assert.ok(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH, "Set AEVLO_PLAYWRIGHT_MODULE_PATH to the installed Playwright module.");
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const requests = [];
  const pageErrors = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await openLanding(page);

  assert.equal(await page.getByRole("button", { name: /(?:play|pause) cloud animation/i }).count(), 0, "the decorative cloud background should not expose a playback control");
  assert.equal(await page.getByRole("button", { name: "Pause example" }).count(), 0, "the routine showcase should not expose a pause control");
  assert.equal(await page.locator("main").count(), 1, "the landing page should expose one main landmark");
  assert.equal(await page.locator("h1").count(), 1, "the landing page should expose one primary heading");
  const headingOrder = await page.locator("h1, h2, h3").evaluateAll((nodes) => nodes.map((node) => ({ tag: node.tagName, text: node.textContent?.trim() })));
  assert.ok(headingOrder.findIndex((heading) => heading.tag === "H1") < headingOrder.findIndex((heading) => heading.tag !== "H1"), "the h1 should precede demo headings in the document");

  const fragmentLinks = await page.locator('header a[href^="#"]').evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  assert.ok(fragmentLinks.length >= 4, "the header should expose the landing section links");
  const missingFragments = await page.locator('header a[href^="#"]').evaluateAll((links) => links
    .map((link) => link.getAttribute("href"))
    .filter((href) => href && !document.getElementById(href.slice(1))));
  assert.deepEqual(missingFragments, [], "every header fragment should resolve to a landing section");

  const skip = page.getByRole("link", { name: "Skip to content" });
  await skip.focus();
  assert.equal(await skip.isVisible(), true, "keyboard focus should reveal the skip link");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "main-content", "skip navigation should land after the header");

  const signupLinks = await page.locator('a[href="/sign-up"]').count();
  assert.ok(signupLinks >= 1, "the landing page should expose an account CTA");
  assert.ok(await page.locator('header a[href="/sign-in"]').count() >= 1, "the header should retain the sign-in route in desktop and mobile navigation");

  await page.setViewportSize({ width: 390, height: 844 });
  await openLanding(page, true);
  const menuButton = page.getByRole("button", { name: /menu/i });
  assert.equal(await menuButton.count(), 1, "mobile navigation should have one disclosure button");
  assert.equal(await menuButton.getAttribute("aria-expanded"), "false");
  await menuButton.click();
  assert.equal(await menuButton.getAttribute("aria-expanded"), "true");
  const mobileNavigation = page.locator("[data-mobile-navigation]");
  assert.equal(await mobileNavigation.isVisible(), true, "mobile navigation should open from the disclosure button");
  await page.keyboard.press("Escape");
  assert.equal(await menuButton.getAttribute("aria-expanded"), "false", "Escape should close mobile navigation");
  await menuButton.press("Enter");
  assert.equal(await menuButton.getAttribute("aria-expanded"), "true", "keyboard activation should open mobile navigation");
  await page.mouse.click(5, 500);
  assert.equal(await menuButton.getAttribute("aria-expanded"), "false", "a click outside the menu should close it");

  await menuButton.click();
  const mobileHowItWorks = page.locator('[data-mobile-navigation] a[href="#how-it-works"]');
  await mobileHowItWorks.click();
  assert.equal(new URL(page.url()).origin, new URL(baseURL).origin, "sample navigation should remain same-origin");
  assert.deepEqual(sameOriginRequests(requests), [], "sample navigation must not request an external origin");
  assert.deepEqual(pageErrors, [], "the landing page should hydrate without runtime errors");
});

test("agent showcase selection follows the shared sample catalog", {
  skip: !enabled && "Set AEVLO_LANDING_BROWSER_TEST=1 with a running local app for landing browser checks.",
}, async (t) => {
  assert.ok(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH, "Set AEVLO_PLAYWRIGHT_MODULE_PATH to the installed Playwright module.");
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await openLanding(page);
  const profile = page.locator("[data-agent-profile]");
  assert.equal(await profile.count(), 1, "the landing page should show one selectable agent profile");

  for (const id of ["morning", "weekly"]) {
    const sample = landingSamples[id];
    const option = page.locator(`[data-agent-option="${id}"]`);
    await option.click();
    assert.equal(await option.getAttribute("aria-pressed"), "true", `${id} option should be selected`);
    assert.equal(await profile.getAttribute("data-selected-sample"), id);
    const text = await profile.innerText();
    for (const value of [sample.name, sample.role, sample.prompt, sample.schedule]) {
      assert.ok(text.includes(value), `profile for ${id} should show catalog value: ${value}`);
    }
    const tools = await profile.locator("[data-sample-tool]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-sample-tool")));
    assert.deepEqual(JSON.parse(JSON.stringify(tools)), [...sample.tools], `profile for ${id} should show exactly the catalog tools`);
  }

  const morningOption = page.locator('[data-agent-option="morning"]');
  const weeklyOption = page.locator('[data-agent-option="weekly"]');
  await morningOption.focus();
  assert.equal(await weeklyOption.getAttribute("aria-pressed"), "true", "focus alone should not change selection");
  await page.keyboard.press("Enter");
  assert.equal(await morningOption.getAttribute("aria-pressed"), "true", "keyboard activation should select the focused agent");
  await weeklyOption.focus();
  await page.keyboard.press("Space");
  assert.equal(await weeklyOption.getAttribute("aria-pressed"), "true", "Space should select the focused agent");
  await weeklyOption.click();
  assert.equal(await weeklyOption.getAttribute("aria-pressed"), "true", "reselecting the selected agent should preserve selection");
  assert.match(await page.locator("body").innerText(), /Sample|Illustrative/i, "the synthetic sample disclosure should remain visible");
});

test("routine demos share edited sample drafts and preserve them when switching", {
  skip: !enabled && "Set AEVLO_LANDING_BROWSER_TEST=1 with a running local app for landing browser checks.",
}, async (t) => {
  assert.ok(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH, "Set AEVLO_PLAYWRIGHT_MODULE_PATH to the installed Playwright module.");
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await openLanding(page);

  const hero = page.locator('[data-routine-demo="hero"]');
  const prompt = hero.locator("textarea");
  assert.equal(await hero.count(), 1, "the hero routine should expose a named shared sample demo");
  await prompt.press("Control+A");
  await prompt.type("Morning draft preserved between examples.");
  await page.locator('[data-agent-option="weekly"]').click();
  assert.equal(await prompt.inputValue(), landingSamples.weekly.prompt, "switching samples should load the weekly draft");
  await prompt.press("Control+A");
  await prompt.type("Weekly draft preserved between examples.");
  await page.locator('[data-agent-option="morning"]').click();
  assert.equal(await prompt.inputValue(), "Morning draft preserved between examples.", "switching back should restore the morning draft");
  await page.locator('[data-agent-option="morning"]').click();
  assert.equal(await prompt.inputValue(), "Morning draft preserved between examples.", "reselecting an example should not reset its draft");

  const routine = page.locator('[data-routine-showcase]');
  assert.equal(await routine.count(), 1, "the routine showcase should consume the shared sample");
  await page.locator('[data-agent-option="weekly"]').click();
  assert.equal(await routine.locator('[data-routine-template="weekly"]').getAttribute("aria-pressed"), "true", "the routine showcase should follow the shared sample");
});

test("integrations keep cycling after workflow selection, tool clicks, hover and focus", {
  skip: !enabled && "Set AEVLO_LANDING_BROWSER_TEST=1 with a running local app for landing browser checks.",
}, async (t) => {
  assert.ok(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH, "Set AEVLO_PLAYWRIGHT_MODULE_PATH to the installed Playwright module.");
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });
  await page.clock.install();
  await page.goto(baseURL);
  const scene = page.locator("[data-integration-scene]");
  await page.locator('[data-agent-option="weekly"]').click();
  const weeklyTools = await scene.locator('[data-integration-tool][data-participating="true"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-integration-tool")));
  assert.deepEqual(JSON.parse(JSON.stringify(weeklyTools)), ["slack", "github", "googledocs"], "weekly sample tools should be highlighted");

  await scene.scrollIntoViewIfNeeded();
  await scene.locator('[data-running="true"]').waitFor();
  assert.equal(await scene.getByRole("button", { name: /pause|resume/i }).count(), 0);
  const github = scene.locator('[data-integration-tool="github"]');
  await github.click();
  assert.equal(await github.getAttribute("aria-pressed"), "true");
  const gmail = scene.locator('[data-integration-tool="gmail"]');
  await gmail.hover();
  await gmail.focus();
  assert.equal(await github.getAttribute("aria-pressed"), "true", "hover and focus do not select another tool");
  for (const slug of ["googledocs", "slack", "github"]) {
    await page.clock.fastForward(4200);
    await scene.locator(`[data-integration-tool="${slug}"][aria-pressed="true"]`).waitFor({ timeout: 3000 });
  }
  await scene.getByRole("button", { name: "Morning brief" }).click();
  await page.clock.fastForward(4200);
  await scene.locator('[data-integration-tool="googlecalendar"][aria-pressed="true"]').waitFor({ timeout: 3000 });
  assert.equal(await scene.getByRole("button", { name: /pause|resume/i }).count(), 0);
});

test("history showcase exposes honest completed and needs-attention receipts", {
  skip: !enabled && "Set AEVLO_LANDING_BROWSER_TEST=1 with a running local app for landing browser checks.",
}, async (t) => {
  assert.ok(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH, "Set AEVLO_PLAYWRIGHT_MODULE_PATH to the installed Playwright module.");
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  await openLanding(page);
  const history = page.locator("[data-history-showcase]");
  assert.equal(await history.count(), 1, "the landing page should include a history showcase");
  const completed = history.getByRole("button", { name: /completed/i });
  const attention = history.getByRole("button", { name: /needs attention/i });
  await completed.click();
  assert.equal(await completed.getAttribute("aria-pressed"), "true");
  assert.match(await history.innerText(), /Sample|Illustrative/i);
  assert.match(await history.innerText(), /Morning brief|Weekly recap/i);
  await attention.press("Enter");
  assert.equal(await attention.getAttribute("aria-pressed"), "true");
  assert.match(await history.innerText(), /Needs attention/i);
  assert.match(await history.innerText(), /No dependent notification was sent/i);
  assert.match(await history.innerText(), /synthetic|illustrative/i);
  assert.ok(await history.locator('a[href="/sign-up"]').count() >= 1, "history should link to the existing signup route");
});

test("browser sample distinguishes providers from orchestration and stays synthetic", {
  skip: !enabled && "Set AEVLO_LANDING_BROWSER_TEST=1 with a running local app for landing browser checks.",
}, async (t) => {
  assert.ok(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH, "Set AEVLO_PLAYWRIGHT_MODULE_PATH to the installed Playwright module.");
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const requests = [];
  page.on("request", (request) => requests.push(request.url()));
  await openLanding(page);
  const showcase = page.locator("[data-browser-showcase]");
  assert.equal(await showcase.count(), 1, "the browser sample should have one identified showcase");
  const providers = showcase.locator('[aria-label="Browser showcase modes"] [role="tab"]');
  assert.deepEqual(await providers.allTextContents(), ["Local Playwright", "Cloud Steel"], "only the actual browser providers belong in the selector");
  assert.equal(await showcase.getByRole("button", { name: "Agent SDK" }).count(), 0, "the SDK should not be presented as a browser provider");
  assert.equal(await showcase.locator("details summary").count(), 1, "technical orchestration should be an optional disclosure");
  assert.match(await showcase.locator("details summary").innerText(), /technical|orchestration/i);
  const disclosureBeforeExample = await showcase.evaluate((root) => {
    const disclosure = root.querySelector("[data-sample-disclosure]");
    const workbench = root.querySelector("[data-browser-workbench]");
    return Boolean(disclosure && workbench && (disclosure.compareDocumentPosition(workbench) & 4));
  });
  assert.equal(disclosureBeforeExample, true, "the synthetic-data notice should appear before the interactive sample");
  await providers.nth(1).click();
  await showcase.getByRole("tab", { name: "Sources" }).click();
  await showcase.getByRole("tab", { name: "History" }).click();
  assert.deepEqual(sameOriginRequests(requests), [], "changing browser samples and views must not visit external sites");
});

test("website monitor switches synthetic conditions without fetching or notifying", {
  skip: !enabled && "Set AEVLO_LANDING_BROWSER_TEST=1 with a running local app for landing browser checks.",
}, async (t) => {
  assert.ok(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH, "Set AEVLO_PLAYWRIGHT_MODULE_PATH to the installed Playwright module.");
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const requests = [];
  page.on("request", (request) => requests.push(request.url()));
  await openLanding(page);
  const monitor = page.locator("[data-website-monitor]");
  assert.equal(await monitor.count(), 1, "the page should include one synthetic monitor example");
  assert.match(await monitor.innerText(), /Sample|Illustrative/i, "the monitor sample should be disclosed");

  const availability = monitor.locator('[data-monitor-condition="availability"]');
  await availability.click();
  assert.equal(await availability.getAttribute("aria-pressed"), "true");
  assert.equal(await monitor.getAttribute("data-selected-condition"), "availability");
  assert.match(await monitor.locator("[data-monitor-before]").innerText(), /Out of stock/i);
  assert.match(await monitor.locator("[data-monitor-after]").innerText(), /In stock/i);
  assert.match(await monitor.innerText(), /Change detected|Condition matched/i);

  const jobs = monitor.locator('[data-monitor-condition="new-listing"]');
  await jobs.focus();
  await page.keyboard.press("Enter");
  assert.equal(await jobs.getAttribute("aria-pressed"), "true", "keyboard selection should change the example condition");
  assert.equal(await monitor.getAttribute("data-selected-condition"), "new-listing");
  assert.deepEqual(sameOriginRequests(requests), [], "monitor controls must not fetch websites or dispatch notifications");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "the monitor should not cause mobile overflow");
});

test("routine shows the email for five seconds at the delivery step, then loops without resizing", {
  skip: !enabled && "Set AEVLO_LANDING_BROWSER_TEST=1 with a running local app for landing browser checks.",
}, async (t) => {
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" });
  await page.clock.install();
  await page.goto(baseURL);
  await page.evaluate(() => document.fonts.ready);
  await page.clock.pauseAt(new Date(Date.now() + 60_000));

  const routine = page.locator("[data-routine-showcase]");
  const steps = routine.getByRole("list", { name: "Sample workflow" });
  const email = routine.locator('[data-delivery="gmail"]');
  await steps.evaluate((list) => list.scrollIntoView({ block: "center", behavior: "instant" }));
  await routine.locator('[data-playing="true"]').waitFor();
  const initialHeight = await routine.evaluate((section) => section.offsetHeight);

  for (let i = 0; i < landingSamples.morning.tools.length; i++) {
    assert.equal(await email.isVisible(), false, "keep the email hidden during collection");
    await page.clock.fastForward(900);
    await steps.locator(`li:nth-child(${i + 2})[aria-current="step"]`).waitFor();
  }
  assert.equal(await steps.locator('[aria-current="step"]').innerText(), "Prepare an email");
  assert.equal(await email.isVisible(), true);
  for (const { title } of landingSamples.morning.resultItems) {
    assert.equal(await email.getByText(title, { exact: true }).isVisible(), true);
  }
  assert.equal(await routine.evaluate((section) => section.offsetHeight), initialHeight);
  await page.clock.fastForward(4999);
  assert.equal(await email.isVisible(), true);
  await page.clock.fastForward(1);
  await steps.locator('li:first-child[aria-current="step"]').waitFor();
  assert.equal(await email.isVisible(), false);
  assert.equal(await routine.evaluate((section) => section.offsetHeight), initialHeight);
});

test("routine results remain directly reachable with reduced motion", {
  skip: !enabled && "Set AEVLO_LANDING_BROWSER_TEST=1 with a running local app for landing browser checks.",
}, async (t) => {
  assert.ok(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH, "Set AEVLO_PLAYWRIGHT_MODULE_PATH to the installed Playwright module.");
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  await openLanding(page);

  const routine = page.locator('[data-routine-showcase]');
  await routine.getByRole("button", { name: "Show sample result" }).click();
  assert.equal(await routine.locator('[data-delivery="gmail"]').isVisible(), true);
  assert.match(await routine.innerText(), /Sample result ready|Synthetic sample/i, "the completed sample should be reachable directly");
  assert.doesNotMatch(await routine.innerText(), /Watch the sample reach its result/i, "reduced motion should not leave a watch-only dead end");
});
