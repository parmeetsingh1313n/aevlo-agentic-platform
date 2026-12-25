import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const skip = process.env.AEVLO_AUTH_BROWSER_TEST !== "1" &&
  "Set AEVLO_AUTH_BROWSER_TEST=1 with a running local app for auth browser checks.";
const baseURL = process.env.AEVLO_AUTH_URL ?? "http://127.0.0.1:3000";

async function openAuthPage(t, options) {
  const { chromium } = createRequire(import.meta.url)(process.env.AEVLO_PLAYWRIGHT_MODULE_PATH || "playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL, ...options });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  // Exercise the real pages without starting OAuth, even if a link regresses.
  const origin = new URL(baseURL).origin;
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || /^\/api\/auth\/(signin|callback)(\/|$)/.test(url.pathname)) {
      errors.push(`Unexpected request to ${url.origin}${url.pathname}`);
      return route.abort();
    }
    return route.continue();
  });
  t.after(() => assert.deepEqual(errors, [], "auth pages should stay local and load without errors"));
  return page;
}

async function checkForm(page, heading) {
  const main = page.getByRole("main");
  await main.getByRole("heading", { level: 1, name: heading }).waitFor();
  assert.equal(await page.locator("h1").count(), 1);
  for (const provider of ["Google", "GitHub"]) {
    const button = main.getByRole("button", { name: `Continue with ${provider}`, exact: true });
    await button.waitFor();
    assert.ok(await button.isEnabled(), `${provider} should be available for interaction`);
  }
  return main;
}

test("auth mode links preserve the workspace destination, clear errors and support keyboard navigation", { skip }, async (t) => {
  const page = await openAuthPage(t, { viewport: { width: 1440, height: 900 } });
  const callbackUrl = "/workspace/create-agent?view=setup&source=auth#instructions";
  await page.goto(`/sign-in?${new URLSearchParams({ callbackUrl, error: "AccessDenied" })}`);
  const signIn = await checkForm(page, /^Welcome back\.?$/);
  await signIn.getByRole("alert").filter({ hasText: /granted access/i }).waitFor();

  const example = page.getByRole("complementary", { name: "Example routine" });
  await example.getByRole("heading", { name: "Morning brief" }).waitFor();
  const sceneMotion = await page.evaluateHandle(() => document.getAnimations().find((animation) =>
    animation.playState === "running" && animation.effect?.getTiming().iterations === Infinity));
  assert.ok(await sceneMotion.evaluate((animation) => Boolean(animation)), "landscape should animate by default");

  const create = signIn.getByRole("link", { name: "Create an account", exact: true });
  await create.press("Enter");
  await page.waitForURL((url) => url.pathname === "/sign-up");
  const signUp = await checkForm(page, /^Create your account\.?$/);
  assert.ok(await sceneMotion.evaluate((animation) => document.getAnimations().includes(animation)),
    "the shared landscape should continue moving across the mode switch");
  const url = new URL(page.url());
  assert.equal(url.searchParams.get("callbackUrl"), callbackUrl);
  assert.equal(url.searchParams.has("error"), false);
  assert.equal(await signUp.getByRole("alert").count(), 0);

  const toggle = page.getByRole("button", { name: "Toggle color theme" });
  await toggle.press("Space");
  await page.locator("html.dark").waitFor();
  await example.getByRole("heading", { name: "Weekly recap" }).waitFor();
  await signUp.getByRole("link", { name: "Sign in", exact: true }).press("Enter");
  await page.waitForURL((current) => current.pathname === "/sign-in");
  await checkForm(page, /^Welcome back\.?$/);
  assert.equal(new URL(page.url()).searchParams.get("callbackUrl"), callbackUrl);
  assert.ok(await page.locator("html.dark").isVisible(), "navigation should retain the chosen theme");
  await toggle.press("Enter");
  await page.locator("html.light").waitFor();
});

test("mobile auth pages fit narrow screens and respect reduced motion", { skip }, async (t) => {
  const page = await openAuthPage(t, { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
  for (const [path, heading] of [["/sign-up", /^Create your account\.?$/], ["/sign-in", /^Welcome back\.?$/]]) {
    await page.goto(`${path}?error=OAuthEmailMissing`);
    const main = await checkForm(page, heading);
    await main.getByRole("alert").filter({ hasText: /email address/i }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      playingVideo: Array.from(document.querySelectorAll("video")).some((video) => !video.paused),
      loopingMotion: document.getAnimations().some((animation) =>
        animation.playState === "running" && animation.effect?.getTiming().iterations === Infinity),
    }));
    assert.equal(layout.overflow, false, `${path} should fit at 320px with an error visible`);
    assert.equal(layout.playingVideo, false, `${path} should keep video paused with reduced motion`);
    assert.equal(layout.loopingMotion, false, `${path} should avoid looping animations with reduced motion`);
  }
});

test("the routine example stays clear of the panel and landscape phones can reach both providers", { skip }, async (t) => {
  const page = await openAuthPage(t, { viewport: { width: 821, height: 600 } });
  await page.goto("/sign-in?error=OAuthEmailMissing");
  const main = await checkForm(page, /^Welcome back\.?$/);
  await page.evaluate(() => document.fonts.ready);
  const example = page.getByRole("complementary", { name: "Example routine" });
  const caption = await example.boundingBox();
  const panel = await main.locator(":scope > div").boundingBox();
  assert.ok(caption.x + caption.width < panel.x, "the caption should have its own space");

  await page.setViewportSize({ width: 740, height: 390 });
  await page.goto("/sign-up");
  const signUp = await checkForm(page, /^Create your account\.?$/);
  assert.equal(await example.count(), 0, "on a phone the account options take priority");
  const github = await signUp.getByRole("button", { name: "Continue with GitHub" }).boundingBox();
  assert.ok(github.y + github.height <= 390, "both providers should be visible without scrolling");
});
