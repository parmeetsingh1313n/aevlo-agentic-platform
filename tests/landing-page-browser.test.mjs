import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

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
