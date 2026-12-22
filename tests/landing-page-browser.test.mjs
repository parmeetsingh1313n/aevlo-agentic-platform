import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { landingSamples } = loadModule("components/landing/landing-samples.ts");
const enabled = process.env.AEVLO_LANDING_BROWSER_TEST === "1";
const baseURL = process.env.AEVLO_LANDING_URL ?? "http://127.0.0.1:3000";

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
  page.on("request", (request) => requests.push(request.url()));
  await page.goto(baseURL, { waitUntil: "domcontentloaded" });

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
  await page.reload({ waitUntil: "domcontentloaded" });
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
});

test("agent showcase selection follows the shared sample catalog", {
  skip: !enabled && "Set AEVLO_LANDING_BROWSER_TEST=1 with a running local app for landing browser checks.",
}, async (t) => {
  assert.ok(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH, "Set AEVLO_PLAYWRIGHT_MODULE_PATH to the installed Playwright module.");
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(baseURL, { waitUntil: "domcontentloaded" });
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
  await page.goto(baseURL, { waitUntil: "domcontentloaded" });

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

test("routine results remain directly reachable with reduced motion", {
  skip: !enabled && "Set AEVLO_LANDING_BROWSER_TEST=1 with a running local app for landing browser checks.",
}, async (t) => {
  assert.ok(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH, "Set AEVLO_PLAYWRIGHT_MODULE_PATH to the installed Playwright module.");
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(baseURL, { waitUntil: "domcontentloaded" });

  const routine = page.locator('[data-routine-showcase]');
  await routine.getByRole("button", { name: "Show sample result" }).click();
  assert.match(await routine.innerText(), /Sample result ready|Synthetic sample/i, "the completed sample should be reachable directly");
  assert.doesNotMatch(await routine.innerText(), /Watch the sample reach its result/i, "reduced motion should not leave a watch-only dead end");
});
