import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium } from "playwright";

test("question steps advance on Enter, preserve edits and submit once with a highlighted Submit tab", { timeout: 120_000 }, async t => {
  const root = process.cwd();
  const origin = "https://question-stepper.test";
  const interaction = { id: "question-stepper-fixture", questions: [
    { id: "brief", prompt: "What should the brief say?", mode: "single", options: [], inputType: "textarea" },
    { id: "email", prompt: "Who should receive the brief?", mode: "single", options: [], inputType: "email" },
    { id: "style", prompt: "Which level of detail?", mode: "single", options: [{ id: "short", label: "Short summary" }, { id: "custom", label: "Specific details", requiresText: true }] },
  ] };
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process = { env: { NODE_ENV: 'development' } };" },
    stdin: { resolveDir: root, loader: "tsx", sourcefile: "question-stepper-fixture.tsx", contents: `
      import React, { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { AgentQuestionCard } from "./components/custom/agent-space/agent-question-card";
      const fixture = window.questionFixture = { calls: [], accept: false, setDisabled: null };
      const interaction = ${JSON.stringify(interaction)};
      if (location.pathname === "/multi") interaction.questions[2].mode = "multiple";
      function Fixture() {
        const [disabled, setDisabled] = useState(false);
        fixture.setDisabled = setDisabled;
        return <main><AgentQuestionCard interaction={interaction} docked={location.pathname !== "/inline"} disabled={disabled}
          onSubmit={message => { fixture.calls.push(message); return fixture.accept; }} /></main>;
      }
      createRoot(document.getElementById("fixture")).render(<Fixture />);
    ` } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const componentCss = bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
  const globalCss = (await postcss([tailwind({ base: root })]).process(await readFile("app/globals.css", "utf8"), { from: resolve("app/globals.css") })).css;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  async function open(width = 1440, dark = false, inline = false, multiple = false) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin, "This test must not call an app or external provider.");
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: javascript });
      if (url.pathname === "/fixture.css") return route.fulfill({ contentType: "text/css", body: globalCss + componentCss });
      if (url.pathname === "/Manrope.ttf") return route.fulfill({ contentType: "font/ttf", body: await readFile(resolve(root, "fonts/Manrope.ttf")) });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en" class="${dark ? "dark" : ""}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>@font-face{font-family:Manrope;src:url('/Manrope.ttf')}body{margin:0;background:var(--background);color:var(--foreground);font-family:Manrope,sans-serif}main{box-sizing:border-box;max-width:700px;margin:40px auto;padding:12px}</style></head><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>` });
    });
    await page.goto(origin + (multiple ? "/multi" : inline ? "/inline" : "/"));
    await page.getByRole("textbox", { name: "What should the brief say?" }).waitFor();
    return { page, errors };
  }
  const f = await open();
  const currentStep = () => f.page.locator('nav button[aria-current="step"]').innerText();
  const first = f.page.getByRole("textbox", { name: "What should the brief say?" });
  await first.fill("First line");
  await first.press("Shift+Enter");
  await first.pressSequentially("Second line");
  assert.equal(await first.inputValue(), "First line\nSecond line");
  assert.equal(await currentStep(), "Question 1");
  await first.evaluate(element => element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true })));
  assert.equal(await currentStep(), "Question 1", "Composing Enter must not advance a question.");
  await first.press("Enter");
  assert.equal(await currentStep(), "Question 2", "Plain Enter advances a completed multiline answer.");
  assert.equal(await f.page.locator("fieldset:visible").count(), 1);
  const email = f.page.getByRole("textbox", { name: "Who should receive the brief?" });
  await email.fill("not-an-email");
  await email.press("Enter");
  assert.equal(await currentStep(), "Question 2");
  assert.equal(await f.page.evaluate(() => window.questionFixture.calls.length), 0);
  await email.fill("recipient@example.com");
  await email.press("Enter");
  assert.equal(await currentStep(), "Question 3");
  await f.page.getByRole("radio", { name: "Short summary" }).check();
  await f.page.getByRole("radio", { name: "Short summary" }).press("ArrowDown");
  assert.equal(await f.page.getByRole("radio", { name: "Specific details" }).isChecked(), true);
  assert.equal(await f.page.evaluate(() => document.activeElement?.getAttribute("type")), "radio", "Native radio arrows must keep focus in their group.");
  const details = f.page.getByRole("textbox", { name: "Which level of detail? Your details" });
  await details.fill("Include risks and next steps.");
  await details.press("Enter");
  assert.equal(await currentStep(), "Submit", "The final Enter submits immediately and highlights Submit.");
  assert.equal(await f.page.evaluate(() => window.questionFixture.calls.length), 1);
  assert.match(await f.page.getByRole("alert").innerText(), /weren.t sent/);
  assert.equal(await details.inputValue(), "Include risks and next steps.");
  await f.page.getByRole("button", { name: "Question 1", exact: false }).click();
  assert.equal(await first.inputValue(), "First line\nSecond line");
  await first.fill("Updated brief.");
  await f.page.getByRole("button", { name: "Next", exact: true }).click();
  assert.equal(await email.inputValue(), "recipient@example.com");
  await email.press("Enter");
  await f.page.evaluate(() => { window.questionFixture.accept = true; });
  await details.evaluate(element => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  assert.equal(await f.page.evaluate(() => window.questionFixture.calls.length), 2, "The accepted retry must submit once despite repeated Enter.");
  const sent = await f.page.evaluate(() => window.questionFixture.calls[1]);
  assert.match(sent, /Updated brief\./);
  assert.match(sent, /recipient@example.com/);
  assert.match(sent, /Selected: Specific details/);
  assert.match(sent, /Include risks and next steps\./);
  assert.equal(await f.page.getByRole("form").count(), 0);
  assert.match(await f.page.locator("main").innerText(), /Details provided/);
  assert.deepEqual(f.errors, []);

  const evidence = resolve(root, "output/playwright/question-stepper-review");
  await mkdir(evidence, { recursive: true });
  const report = { scope: "Actual AgentQuestionCard and current source CSS in an isolated browser; no app, model, or provider sessions.", checks: ["Enter progression", "Shift+Enter newline", "IME Enter guard", "native radio arrows", "validation", "backward edits", "rejected-send Submit highlight", "once-only accepted send"], captures: [] };
  for (const [width, dark, inline, filename] of [[1440, false, false, "desktop-light.png"], [320, true, true, "mobile-dark.png"]]) {
    const g = await open(width, dark, inline);
    assert.equal(await g.page.locator("fieldset:visible").count(), 1, "Both docked and ordinary cards must show one question at a time.");
    assert.equal(await g.page.getByRole("button", { name: "Submit", exact: true }).count(), 1);
    assert.equal(await g.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (width === 320) {
      const heights = await g.page.locator("nav button").evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height));
      assert.ok(heights.every(height => height >= 44), "Mobile tabs must provide 44px touch targets.");
    }
    await g.page.evaluate(() => window.questionFixture.setDisabled(true));
    await g.page.waitForFunction(() => document.querySelector("fieldset:not([hidden])").disabled);
    await g.page.locator("textarea:visible").evaluate(element => element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    assert.equal(await g.page.evaluate(() => window.questionFixture.calls.length), 0);
    assert.match(await g.page.locator('nav button[aria-current="step"]').innerText(), /Question 1/);
    await g.page.evaluate(() => window.questionFixture.setDisabled(false));
    await g.page.waitForFunction(() => !document.querySelector("fieldset:not([hidden])").disabled);
    await g.page.screenshot({ path: resolve(evidence, filename), fullPage: true });
    report.captures.push(filename);
    await g.page.getByRole("textbox", { name: "What should the brief say?" }).fill("A brief for the team.");
    await g.page.getByRole("button", { name: "Next", exact: true }).click();
    await g.page.getByRole("textbox", { name: "Who should receive the brief?" }).fill("team@example.com");
    await g.page.getByRole("button", { name: "Next", exact: true }).click();
    await g.page.getByRole("radio", { name: "Short summary" }).check();
    await g.page.getByRole("button", { name: "Next", exact: true }).click();
    assert.equal(await g.page.locator('nav button[aria-current="step"]').innerText(), "Submit");
    assert.equal(await g.page.evaluate(() => window.questionFixture.calls.length), 1, "The last Next click must send without another confirmation.");
    await g.page.getByRole("button", { name: "Submit", exact: true }).click();
    assert.equal(await g.page.evaluate(() => window.questionFixture.calls.length), 2, "The Submit tab can retry the retained answers directly.");
    assert.deepEqual(g.errors, []);
  }
  const multiple = await open(800, false, false, true);
  await multiple.page.getByRole("button", { name: "Question 3", exact: true }).click();
  await multiple.page.getByRole("checkbox", { name: "Short summary" }).focus();
  await multiple.page.getByRole("checkbox", { name: "Short summary" }).press("Space");
  assert.equal(await multiple.page.getByRole("checkbox", { name: "Short summary" }).isChecked(), true);
  assert.equal(await multiple.page.evaluate(() => window.questionFixture.calls.length), 0, "Native checkbox Space must not advance or submit.");
  assert.match(await multiple.page.locator('nav button[aria-current="step"]').innerText(), /Question 3/);
  assert.deepEqual(multiple.errors, []);
  report.checks.push("sequential inline card", "last Next click submits immediately", "Submit-tab retry", "native checkbox Space", "mobile wrapping and touch targets", "disabled Enter guard", "no runtime errors");
  await writeFile(resolve(evidence, "verification.json"), JSON.stringify(report, null, 2) + "\n");
});
