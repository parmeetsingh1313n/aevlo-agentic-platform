import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import { chromium } from "playwright";
import postcss from "postcss";
import { exerciseMemory, memoryEndpoint } from "./helpers/workspace-memory.mjs";

const origin = "https://chat-tabs.test";
const agentId = randomUUID();
const starters = [
  { title: "Compare two reports", prompt: "Compare the key figures in the two reports I provide and explain any differences." },
  { title: "Review a source", prompt: "Check the source I share and tell me which claims need stronger evidence." },
  { title: "Plan a literature search", prompt: "Help me plan a literature search and ask me which research topic to cover." },
];

async function workspace() {
  const root = process.cwd();
  const bundle = await build({
    absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife",
    loader: { ".css": "local-css" }, platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    banner: { js: "var process = {env:{NODE_ENV:'production'}};" },
    stdin: { resolveDir: root, loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import { SessionProvider } from "next-auth/react";
      import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
      import { WorkspaceShell } from "./components/custom/workspace/workspace-shell";
      import { AgentSpace } from "./components/custom/agent-space/agent-space";
      const router = { back(){}, forward(){}, push(){}, refresh(){}, replace(){}, prefetch:async()=>{} };
      const agent = {agentId:"${agentId}", name:"Research assistant", description:"Find reliable sources and compare reports.",
        agentImage:"/avatar.svg", createdAt:new Date().toISOString()};
      createRoot(document.getElementById("root")).render(
        <AppRouterContext.Provider value={router}><PathnameContext.Provider value={location.pathname}>
          <SessionProvider session={{user:{name:"Mina",email:"mina@example.test"},expires:"2099-01-01"}} refetchOnWindowFocus={false}>
            <WorkspaceShell agents={[agent]}><AgentSpace agent={agent} /></WorkspaceShell>
          </SessionProvider>
        </PathnameContext.Provider></AppRouterContext.Provider>);
    ` },
  });
  const globalPath = resolve(root, "app/globals.css");
  const global = await postcss([tailwind()]).process(await readFile(globalPath, "utf8"), { from: globalPath });
  const css = global.css + bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
  const js = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const html = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1">
    <link rel="stylesheet" href="/fixture.css"><style>
      @font-face{font-family:Manrope;src:url(/Manrope.ttf);font-weight:200 800}
      @font-face{font-family:Bricolage;src:url(/BricolageGrotesque.ttf);font-weight:200 800}
      @font-face{font-family:Plex;src:url(/IBMPlexMono-Regular.ttf)}
      :root{--font-manrope:Manrope;--font-bricolage:Bricolage;--font-ibm-plex-mono:Plex}
    </style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>`;
  return { css, js, html };
}

async function checkWelcomeAlignment(messages) {
  const wave = messages.locator('svg[viewBox="0 0 440 112"]');
  await wave.waitFor();
  const centers = await messages.evaluate(async pane => {
    const svg = pane.querySelector('svg[viewBox="0 0 440 112"]');
    const image = svg.parentElement.querySelector("img");
    await Promise.all([image.decode(), document.fonts.ready]);
    const center = element => {
      const rect = element.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width };
    };
    return { pane: center(pane), wave: center(svg), avatar: center(image) };
  });
  const { pane, wave: line, avatar } = centers;
  assert.ok(avatar.width > 0 && line.width > avatar.width, JSON.stringify(centers));
  assert.ok(Math.abs(line.x - pane.x) <= 1, "Wave must be centered inside the conversation pane " + JSON.stringify(centers));
  assert.ok(Math.abs(avatar.x - line.x) <= 1 && Math.abs(avatar.y - line.y) <= 1,
    "Avatar must sit at the center of the wave " + JSON.stringify(centers));
}

test("workspace preserves chat tabs and centers the welcome artwork", { timeout: 120_000 }, async t => {
  const { css, js, html } = await workspace();
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  for (const viewport of [{ width: 1440, height: 920 }, { width: 390, height: 844 }]) {
    await t.test(`${viewport.width}px workspace`, async scope => {
      const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
      scope.after(() => page.close());
      page.setDefaultTimeout(8000);
      const errors = [], changes = [], starterReads = [];
      page.on("pageerror", error => errors.push(error.message));
      const updatedAt = new Date().toISOString();
      const memory = memoryEndpoint(agentId);
      const guide = { documentId: randomUUID(), title: "Handbook.txt", sourceType: "text", metadata: {} };
      let uploaded = false;
      const posts = [];
      const sent = [];
      const answer = "**91 percent**\n\n**Source**\n\nHandbook.txt\n\n> Attendance is 91%.";
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
      const first = { id: randomUUID(), title: "Quarterly revenue", answer: "Revenue rose by nine percent." };
      const second = { id: randomUUID(), title: "Supplier review", answer: "Three suppliers met the criteria." };
      const fresh = { id: randomUUID(), title: "New conversation" };
      const saved = [first, second];
      let current = first, revision = randomUUID();
      await page.route("**/*", async route => {
        const request = route.request(), url = new URL(request.url());
        const { pathname, searchParams } = url;
        assert.equal(url.origin, origin, "No requests to external services");
        if (pathname === "/workspace/" + agentId) return route.fulfill({ contentType: "text/html", body: html });
        if (pathname === "/fixture.css") return route.fulfill({ contentType: "text/css", body: css });
        if (pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: js });
        if (pathname === "/avatar.svg") return route.fulfill({ contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="#777"/></svg>' });
        if (["/Manrope.ttf", "/BricolageGrotesque.ttf", "/IBMPlexMono-Regular.ttf"].includes(pathname))
          return route.fulfill({ contentType: "font/ttf", body: await readFile(resolve("fonts", pathname.slice(1))) });
        if (pathname === "/api/agent/memory") return memory.handle(route);
        if (pathname === "/api/agent/knowledge") {
          if (request.method() === "GET") return route.fulfill({ json: uploaded ? [guide] : [] });
          if (request.method() === "POST") {
            assert.equal(searchParams.get("agentId"), agentId);
            const title = decodeURIComponent(request.headers()["x-file-name"]);
            posts.push(title);
            if (title === "Unavailable.pdf") return route.fulfill({ json: {} });
            if (title === "Sample.pdf") {
              assert.equal(request.headers()["content-type"], "application/pdf");
              assert.equal(request.postData(), "%PDF-test");
              return route.fulfill({ json: { created: true, documentId: randomUUID() } });
            }
            assert.equal(title, guide.title);
            assert.equal(request.headers()["content-type"], "text/plain");
            assert.equal(request.postData(), "Attendance is 91%.");
            const created = !uploaded;
            uploaded = true;
            return route.fulfill({ json: { created, documentId: guide.documentId } });
          }
          if (request.method() === "DELETE") {
            uploaded = false;
            return route.fulfill({ json: { deleted: true } });
          }
        }
        if (pathname === "/api/agent/chat") {
          const body = request.postDataJSON();
          assert.equal(body.agentId, agentId);
          const text = body.messages.at(-1).content;
          sent.push(text);
          assert.deepEqual(body.documentIds, [guide.documentId]);
          revision = randomUUID();
          return route.fulfill({ json: { history: { sessionId: current.id, revision,
            messages: [
              { id: 3, role: "user", text, documentIds: body.documentIds, example: false, createdAt: updatedAt },
              { id: 4, role: "assistant", text: answer, example: false, createdAt: updatedAt },
            ], pending: false, retryable: true, error: "" } } });
        }
        if (pathname === "/api/agent/chat/history") {
          if (request.method() === "GET") {
            assert.equal(searchParams.get("agentId"), agentId);
            if (searchParams.get("sessions") === "1") {
              const sessions = [current, ...saved.filter(item => item !== current)].map(({ id, title, answer }) =>
                ({ id, title, updatedAt, hasArchive: Boolean(answer), summarizing: false }));
              return route.fulfill({ json: { page: { activeId: current.id, sessions, nextCursor: null } } });
            }
            if (searchParams.get("archive") === "1") {
              assert.equal(searchParams.get("sessionId"), current.id);
              assert.ok(current.answer);
              const messages = [
                { id: 2, role: "assistant", content: current.answer, createdAt: updatedAt, routineName: null },
                { id: 1, role: "user", content: "Review " + current.title, createdAt: updatedAt, routineName: null },
              ];
              return route.fulfill({ json: { archive: { messages, nextCursor: null } } });
            }
          } else {
            const body = request.postDataJSON();
            const resume = request.method() === "PATCH";
            if (!resume) assert.equal(request.method(), "DELETE");
            assert.deepEqual(body, { agentId, expectedRevision: revision, ...(resume && { resumeSessionId: body.resumeSessionId }) });
            current = resume ? saved.find(item => item.id === body.resumeSessionId) : fresh;
            assert.ok(current);
            changes.push(current.title);
            revision = randomUUID();
          }
          // Restoring an archived session leaves the live message buffer empty.
          return route.fulfill({ json: { history: { sessionId: current.id, messages: [], revision,
            error: "", pending: false, retryable: true } } });
        }
        if (pathname === "/api/agent/starters") {
          assert.equal(request.method(), "POST");
          assert.deepEqual(request.postDataJSON(), { agentId });
          starterReads.push(current.id);
          return route.fulfill({ json: { starters, source: "model" } });
        }
        assert.equal(request.method(), "GET");
        if (pathname === "/api/agent/browser/summaries") return route.fulfill({ json: { summaries: [] } });
        if (pathname === "/api/agent/browser") return route.fulfill({ json: { browser: {
          provider: searchParams.get("provider"), status: "stopped", sessionId: null, viewerUrl: null,
          startedAt: null, lastActivityAt: null, idleTimeoutSeconds: 600, capabilities: ["browser"], message: "Browser stopped.",
        } } });
        if (pathname === "/api/agent/tools") return route.fulfill({ json: { tools: [], configured: true } });
        if (pathname === "/api/agent/routines") return route.fulfill({ json: { routines: [] } });
        errors.push("Unexpected request " + pathname);
        return route.abort();
      });

      await page.goto(origin + "/workspace/" + agentId);
      const messages = page.locator('[aria-label="Conversation messages"]');
      const tabs = page.getByRole("navigation", { name: "Conversation tabs" });
      const button = (root, name) => root.getByRole("button", { name, exact: true });
      const composer = page.locator("#agent-message");
      async function checkArchive(session, draft) {
        await messages.getByRole("list", { name: "Earlier messages" }).getByText(session.answer).waitFor();
        assert.equal(await tabs.locator('[aria-current="page"]').innerText(), session.title);
        assert.equal(await composer.inputValue(), draft);
        assert.equal(await messages.getByText(starters[0].title).count(), 0);
        assert.equal(await messages.getByText("What would you like to work on?").count(), 0);
        const other = session === first ? second : first;
        assert.equal(await messages.getByText(other.answer).count(), 0);
      }

      await checkArchive(first, "");
      await composer.fill("Draft for revenue");
      await button(tabs, second.title).click();
      await checkArchive(second, "");
      await composer.fill("Draft for suppliers");
      await button(tabs, first.title).click();
      await checkArchive(first, "Draft for revenue");
      await button(tabs, "Close " + first.title).click();
      await checkArchive(second, "Draft for suppliers");
      assert.equal(await button(tabs, first.title).count(), 0);
      await button(tabs, "All conversations").click();
      await button(page.getByRole("dialog"), first.title).click();
      await checkArchive(first, "Draft for revenue");
      assert.deepEqual(starterReads, [], "Archived conversations must not trigger starter generation");

      await button(page, "New conversation").click();
      await button(messages, starters[0].title).waitFor();
      assert.equal(await composer.inputValue(), "");
      await checkWelcomeAlignment(messages);
      await button(tabs, first.title).click();
      await checkArchive(first, "Draft for revenue");
      assert.deepEqual(changes, [second.title, first.title, second.title, first.title, fresh.title, first.title]);
      assert.deepEqual(starterReads, [fresh.id], "Only a new, empty conversation needs starters");
      await scope.test("manage memories and correct a recap", () => exerciseMemory(page, memory));
      const form = page.getByRole("form", { name: "Agent conversation" });
      const plus = button(form, "Upload file");
      const send = button(form, "Send message");
      await scope.test("one compact row grows with typing and scrolls only past the cap", async () => {
        await composer.fill("");
        const initial = await form.boundingBox();
        assert.ok(initial.height >= 52 && initial.height <= 64, JSON.stringify(initial));
        for (const control of [plus, composer, send]) {
          const box = await control.boundingBox();
          assert.ok(Math.abs((box.y + box.height / 2) - (initial.y + initial.height / 2)) <= 1);
          assert.ok(box.width >= 44 && box.height >= 44);
        }
        await composer.fill("A short message");
        assert.equal((await form.boundingBox()).height, initial.height);
        await composer.press("Shift+Enter");
        await composer.pressSequentially("Next line");
        const two = (await form.boundingBox()).height;
        assert.ok(two > initial.height);
        await composer.fill("Multiline draft ".repeat(120));
        const dims = await composer.evaluate(el => {
          el.scrollTop = el.scrollHeight;
          return { height: el.clientHeight, width: el.clientWidth, scroll: el.scrollHeight,
            x: el.scrollWidth, y: el.scrollTop, overflow: getComputedStyle(el).overflowY };
        });
        assert.ok(dims.height <= 192 && dims.height > two && dims.scroll > dims.height, JSON.stringify(dims));
        assert.ok(dims.x <= dims.width + 1 && dims.y > 0 && dims.overflow === "auto", JSON.stringify(dims));
        assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        await composer.fill("");
        assert.equal((await form.boundingBox()).height, initial.height);
      });
      await scope.test("upload with plus, send in main chat, copy the cited reply and manage Knowledge", async () => {
        const panel = page.getByRole("dialog", { name: "Knowledge" });
        await button(page, "Knowledge").click();
        await panel.getByText("No documents yet").waitFor();
        assert.equal(await panel.getByRole("textbox").count(), 0);
        const file = { name: guide.title, mimeType: "text/plain", buffer: Buffer.from("Attendance is 91%.") };
        await panel.locator('input[type="file"]').setInputFiles(file);
        await panel.getByText("Document added.").waitFor();
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden" });
        const upload = async files => {
          const chooser = page.waitForEvent("filechooser");
          await plus.click();
          const picker = await chooser;
          assert.ok(picker.isMultiple());
          await picker.setFiles(files);
        };
        await composer.fill("Attendance?");
        const pdf = { name: "Sample.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-test") };
        await upload([{ ...file, name: "program.exe" }]);
        await page.getByRole("alert").filter({ hasText: "Choose a PDF" }).waitFor();
        assert.ok(await send.isEnabled());
        assert.deepEqual(posts, [guide.title]);
        await upload([{ ...pdf, name: "Unavailable.pdf" }, pdf, file, file]);
        await page.getByRole("alert").filter({ hasText: "could not be confirmed" }).waitFor();
        assert.equal(await composer.inputValue(), "Attendance?");
        assert.deepEqual(posts, [guide.title, "Unavailable.pdf", "Sample.pdf", guide.title, guide.title]);
        assert.equal(await form.getByRole("listitem").count(), 2);
        await button(form, "Remove Sample.pdf from message").click();
        assert.equal(await form.getByRole("listitem").count(), 1);
        await composer.fill("   /docs " + "A".repeat(501));
        assert.ok(await send.isDisabled());
        await composer.press("Enter");
        assert.deepEqual(sent, []);
        await composer.fill("Attendance?");
        await send.click();
        await messages.getByText("91 percent", { exact: true }).waitFor();
        await messages.getByText("Attendance is 91%.", { exact: true }).waitFor();
        assert.deepEqual(sent, ["/docs Attendance?"]);
        assert.equal(await composer.inputValue(), "");
        assert.equal(await form.getByRole("listitem").count(), 0);
        const copy = button(messages, "Copy reply").last();
        assert.equal((await copy.innerText()).trim(), "");
        assert.equal(await copy.locator("svg").count(), 1);
        await copy.click();
        await button(messages, "Copied").waitFor();
        assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n"), answer);
        const longDraft = "Keep this wrapped draft. ".repeat(28);
        await composer.fill(longDraft);
        await composer.press("ArrowUp");
        assert.equal(await composer.inputValue(), longDraft);
        await composer.fill("");
        await button(page, "Knowledge").click();
        await panel.getByText(guide.title, { exact: true }).waitFor();
        assert.equal(await panel.getByRole("textbox").count(), 0);
        assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        await panel.getByRole("button", { name: "Delete Handbook.txt" }).click();
        await panel.getByRole("button", { name: "Delete", exact: true }).click();
        await panel.getByText("Document removed.").waitFor();
        assert.equal(uploaded, false);
        assert.equal(await panel.locator("blockquote").count(), 0);
      });
      assert.deepEqual(errors, []);
    });
  }
});
