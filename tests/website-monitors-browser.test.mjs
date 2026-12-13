import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium } from "playwright";

test("website monitors save inactive, require preview, and remain usable at narrow widths", { timeout: 120_000 }, async t => {
  const root = process.cwd(), origin = "https://monitor-fixture.test";
  const agentId = "11111111-1111-4111-8111-111111111111", monitorId = "22222222-2222-4222-8222-222222222222";
  const evidence = resolve(root, "output/playwright/website-monitors");
  await mkdir(evidence, { recursive: true });
  const bundle = await build({ absWorkingDir: root, bundle: true, write: false, outdir: "out", format: "iife", platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' }, banner: { js: "var process = { env: { NODE_ENV: 'development' } };" },
    stdin: { resolveDir: root, loader: "tsx", sourcefile: "monitor-fixture.tsx", contents: `
      import React from "react"; import {createRoot} from "react-dom/client";
      import {WebsiteMonitors} from "./components/custom/agent-space/website-monitors";
      import {SessionProvider} from "next-auth/react"; import {AppRouterContext} from "next/dist/shared/lib/app-router-context.shared-runtime.js";
      const router={back(){},forward(){},refresh(){},push(){},replace(){},prefetch:async()=>{}};
      const routines=[{routineId:"44444444-4444-4444-8444-444444444444",agentId:"${agentId}",name:"Saved browser routine",version:"42",schedule:{timezone:"UTC"},browser:{provider:"steel",binding:{websiteUrl:"https://example.com/issues"}}}];
      window.conversions=0;
      createRoot(document.getElementById("fixture")).render(<AppRouterContext.Provider value={router}><SessionProvider session={{user:{email:"owner@example.test"},expires:"2099-01-01"}} refetchOnWindowFocus={false}><main className="mx-auto max-w-2xl p-5"><WebsiteMonitors agentId="${agentId}" routines={routines} onConverted={()=>{window.conversions++}} /></main></SessionProvider></AppRouterContext.Provider>);
    ` } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  const globals = (await postcss([tailwind({ base: root })]).process(await readFile(resolve(root, "app/globals.css"), "utf8"), { from: resolve(root, "app/globals.css") })).css;
  const browser = await chromium.launch({ headless: true }); t.after(() => browser.close());
  const observations = [];
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" }); t.after(() => page.close());
    const errors = [], mutations = []; let monitor = null, revision = 2, rejectNext = false;
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()); assert.equal(url.origin, origin, "Fixture cannot contact real services.");
      const json = body => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
      if (url.pathname === "/api/agent/monitors") {
        if (route.request().method() === "GET") return json(url.searchParams.has("monitorId") ? {checks:[{checkId:"55555555-5555-4555-8555-555555555555",monitorId,status:"changed",scheduledFor:"2030-01-07T10:00:00Z",startedAt:null,finishedAt:null,message:"New issue detected",code:null,deliveryStatus:"uncertain",deliveryMessage:"Provider confirmation could not be verified; review before sending again."}]} : {monitors:monitor ? [monitor] : []});
        const body = route.request().postDataJSON(); mutations.push(body);
        if (rejectNext) {rejectNext=false; return route.fulfill({status:409,contentType:"application/json",body:JSON.stringify({error:"This monitor changed. Reload it before continuing.",code:"MONITOR_CONFLICT"})});}
        if (route.request().method() === "DELETE") {monitor=null; return json({deleted:true,monitorId});}
        if (route.request().method() === "POST") monitor = {monitorId,agentId,routineId:body.routineId??null,name:body.config.name,config:body.config,isActive:false,previewReady:false,previewSnapshot:null,baseline:null,lastCheck:null,nextCheckAt:null};
        if (body.action === "preview") {monitor.previewReady = true; monitor.previewSnapshot = {observedAt:"2030-01-07T09:00:00Z",url:monitor.config.targetUrl,records:[{id:"issue-1",values:{id:"issue-1"}}],complete:true,authenticationVerified:true};}
        if (body.action === "activate") {monitor.isActive=true; monitor.baseline=monitor.previewSnapshot; monitor.nextCheckAt="2030-01-07T10:00:00Z";}
        if (body.action === "pause") {monitor.isActive=false; monitor.nextCheckAt=null;}
        if (body.action === "check-now") return json({check:{checkId:"66666666-6666-4666-8666-666666666666",monitorId,status:"queued"}});
        if (body.action === "edit") {monitor.config=body.config; monitor.name=body.config.name; monitor.isActive=false; monitor.previewReady=false; monitor.previewSnapshot=null; monitor.baseline=null; monitor.nextCheckAt=null;}
        monitor.version = `33333333-3333-4333-8333-${String(revision++).padStart(12,"0")}`;
        return json({monitor});
      }
      if (url.pathname === "/api/agent/tools") return json({tools:[]});
      if (url.pathname === "/fixture.js") return route.fulfill({contentType:"text/javascript",body:javascript});
      if (url.pathname === "/fixture.css") return route.fulfill({contentType:"text/css",body:globals});
      if (url.pathname === "/font.ttf") return route.fulfill({contentType:"font/ttf",body:await readFile(resolve(root,"fonts/Manrope.ttf"))});
      return route.fulfill({contentType:"text/html",body:'<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>@font-face{font-family:Manrope;src:url("/font.ttf")}body{margin:0;font-family:Manrope,sans-serif;background:var(--background);color:var(--foreground)}</style></head><body><div id="fixture"></div><script src="/fixture.js"></script></body></html>'});
    });
    await page.goto(origin);
    await page.getByText("No website monitors yet", {exact:true}).waitFor();
    await page.getByRole("button", {name:"Create monitor",exact:true}).click();
    await page.getByLabel("Monitor name", {exact:true}).fill("Issue watch");
    await page.getByLabel("Website URL", {exact:true}).fill("https://example.com/issues");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true,"The configuration form fits the viewport.");
    await page.evaluate(()=>document.fonts.ready); await page.screenshot({path:resolve(evidence,`${width}-form.png`)});
    await page.getByRole("button", {name:"Save inactive monitor",exact:true}).click();
    const list = page.getByRole("list", {name:"Website monitors",exact:true}); await list.waitFor();
    assert.match(await list.innerText(), /Inactive/);
    assert.equal(await list.getByRole("button", {name:"Activate Issue watch",exact:true}).isDisabled(), true);
    await list.getByRole("button", {name:"Preview Issue watch",exact:true}).click();
    await list.getByText("Ready to activate", {exact:true}).waitFor();
    await list.getByText("View baseline", {exact:true}).click(); await list.getByText("id: issue-1", {exact:true}).waitFor();
    await list.getByRole("button", {name:"Activate Issue watch",exact:true}).click();
    await list.getByText("Active", {exact:true}).waitFor();
    await list.getByRole("button", {name:"Check Issue watch now",exact:true}).click();
    await list.getByText(/Check queued/).waitFor();
    await list.getByText("View check and delivery history", {exact:true}).click();
    await list.getByText("New issue detected", {exact:true}).waitFor(); await list.getByText("Delivery: uncertain", {exact:true}).waitFor();
    await list.getByText("Provider confirmation could not be verified; review before sending again.", {exact:true}).waitFor();
    await list.getByRole("button", {name:"Pause Issue watch",exact:true}).click(); await list.getByText("Inactive", {exact:true}).waitFor();
    await list.getByRole("button", {name:"Activate Issue watch",exact:true}).click(); await list.getByText("Active", {exact:true}).waitFor();
    await list.getByRole("button", {name:"Edit Issue watch",exact:true}).click();
    await page.getByLabel("Monitor name", {exact:true}).fill("Reviewed issue watch");
    await page.getByRole("button", {name:"Save and pause monitor",exact:true}).click();
    await list.getByText("Inactive", {exact:true}).waitFor();
    assert.equal(await list.getByRole("button", {name:"Activate Reviewed issue watch",exact:true}).isDisabled(),true);
    assert.deepEqual(mutations.map(body=>body.action || "create"), ["create","preview","activate","check-now","pause","activate","edit"]);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true,"No horizontal overflow.");
    assert.deepEqual(errors,[]);
    await page.evaluate(()=>document.fonts.ready); const capture=resolve(evidence,`${width}-light.png`); await page.screenshot({path:capture});
    observations.push({width,capture,capturedAt:new Date().toISOString(),verified:["inactive save","preview before activation","editing pauses and invalidates readiness","no horizontal overflow","no browser errors"]});
    rejectNext=true; await list.getByRole("button", {name:"Preview Reviewed issue watch",exact:true}).click();
    await page.getByRole("alert").getByText("This monitor changed. Reload it before continuing.",{exact:true}).waitFor();
    assert.equal(await list.getByText("Reviewed issue watch",{exact:true}).count(),1,"A rejected update retains confirmed rows.");
    await list.getByRole("button", {name:"Delete Reviewed issue watch",exact:true}).click();
    await page.getByRole("button",{name:"Cancel",exact:true}).click();
    assert.equal(await list.getByText("Reviewed issue watch",{exact:true}).count(),1,"Cancelling deletion preserves the monitor.");
    await list.getByRole("button", {name:"Delete Reviewed issue watch",exact:true}).click();
    await page.getByRole("button",{name:"Delete monitor",exact:true}).click(); await page.getByText("No website monitors yet",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Create monitor",exact:true}).click();
    assert.equal(await page.getByLabel("Monitor source",{exact:true}).count(),1,await page.locator("label").allTextContents());
    await page.getByLabel("Monitor source",{exact:true}).selectOption("44444444-4444-4444-8444-444444444444");
    assert.equal(await page.getByLabel("Website URL",{exact:true}).inputValue(),"https://example.com/issues");
    await page.getByRole("button",{name:"Save inactive monitor",exact:true}).click();
    await list.getByText("Saved browser routine",{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.conversions),1);
    assert.equal(mutations.at(-1).routineId,"44444444-4444-4444-8444-444444444444"); assert.equal(mutations.at(-1).expectedVersion,"42");
    assert.deepEqual(errors,[]);
  }
  await writeFile(resolve(evidence,"observations.json"),JSON.stringify({fixture:"Isolated simulated monitors; no real provider or database requests",observations},null,2));
});
