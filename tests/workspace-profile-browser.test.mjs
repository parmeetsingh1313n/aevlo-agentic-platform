import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

test("the sidebar photo loads without sharing a referrer and retains initials when the provider image is unavailable", { timeout: 60_000 }, async t => {
  const origin = "https://workspace-profile.test";
  const avatar = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16" fill="#a54c31"/></svg>';
  const bundle = await build({ absWorkingDir: process.cwd(), bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process = { env: { NODE_ENV: 'development' } };" },
    stdin: { resolveDir: process.cwd(), loader: "tsx", sourcefile: "workspace-profile-fixture.tsx", contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { SessionProvider } from "next-auth/react";
      import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
      import { SidebarProvider } from "./components/ui/sidebar";
      import { AppSidebar } from "./components/custom/workspace/app-sidebar";
      const router = {back(){},forward(){},refresh(){},push(){},replace(){},prefetch:async()=>{}};
      const session = { user: { name: "Photo Test", email: "photo@example.test", image: "https://lh3.googleusercontent.com/test-avatar" }, expires: "2035-01-01T00:00:00.000Z" };
      createRoot(document.getElementById("fixture")).render(<SessionProvider session={session} refetchOnWindowFocus={false}><AppRouterContext.Provider value={router}><PathnameContext.Provider value="/workspace"><SidebarProvider><AppSidebar /></SidebarProvider></PathnameContext.Provider></AppRouterContext.Provider></SessionProvider>);
    ` } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  for (const imageAvailable of [true, false]) {
    await t.test(imageAvailable ? "provider photo is visible without a referrer" : "a failed provider image keeps the account usable", async sub => {
      const page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
      sub.after(() => page.close());
      page.setDefaultTimeout(5000);
      const errors = [], imageRequests = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.hostname === "lh3.googleusercontent.com") {
          const referrer = route.request().headers().referer;
          imageRequests.push(referrer ?? null);
          if (!imageAvailable || referrer) return route.fulfill({ status: 403, body: "Unavailable" });
          return route.fulfill({ contentType: "image/svg+xml", body: avatar });
        }
        assert.equal(url.origin, origin, "The fixture must never call the real application or auth service.");
        if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: javascript });
        return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>' });
      });
      const photoResponse = page.waitForResponse(response => new URL(response.url()).hostname === "lh3.googleusercontent.com");
      await page.goto(origin + "/workspace");
      await photoResponse;
      const account = page.getByRole("button", { name: "Open account menu", exact: true });
      await account.waitFor();
      if (imageAvailable) {
        const image = account.locator('[data-slot="avatar-image"]');
        await image.waitFor();
        assert.equal(await image.getAttribute("referrerpolicy"), "no-referrer");
        assert.equal(await image.evaluate(element => element.complete && element.naturalWidth > 0), true);
        assert.ok(imageRequests.length > 0);
        assert.ok(imageRequests.every(value => value === null), "The avatar preloader and visible image must both omit the referrer.");
      } else {
        await account.locator('[data-slot="avatar-fallback"]').waitFor();
        assert.match(await account.innerText(), /PT/);
        assert.equal(await account.locator('[data-slot="avatar-image"]').count(), 0);
      }
      await account.click();
      await page.getByRole("menuitem", { name: "Sign out", exact: true }).waitFor();
      assert.deepEqual(errors, []);
    });
  }
});
