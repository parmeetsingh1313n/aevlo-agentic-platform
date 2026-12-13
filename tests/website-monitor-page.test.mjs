import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { loadModule } from "./helpers/load-ts-module.mjs";

const config = { targetUrl: "https://shop.example.com/products", limits: {timeoutSeconds:30}, extraction:{} };
function fixture({blocked=false,aborted=false,activeWorker=false,lateWorker=false,clearFails=false,skipGuard=false}={}) {
  const calls=[], commands=[]; let handler, initScript, nativeRegistrations=0, navigated=false;
  class ServiceWorkerContainer { register() { nativeRegistrations++; return Promise.resolve(); } }
  const realm={ServiceWorkerContainer,navigator:{serviceWorker:new ServiceWorkerContainer()},DOMException,Promise};
  const controller=new AbortController(); if(aborted)controller.abort();
  const page={isClosed:()=>false,close:async()=>{calls.push("close");},goto:async()=>{
    calls.push("goto");navigated=true;if(blocked)await handler({request:()=>({method:()=>"POST",url:()=>config.targetUrl,resourceType:()=>"fetch"}),abort:async()=>calls.push("abort"),continue:async()=>calls.push("continue")});
  },evaluate:async fn=>runInNewContext(`(${fn.toString()})()`,realm),locator:()=>({evaluate:async()=>({complete:true,authenticationVerified:true,records:[]})})};
  const cdp={send:async(name,args)=>{calls.push(name);commands.push({name,args});if(clearFails&&name==="Storage.clearDataForOrigin")throw new Error("unsupported CDP");},detach:async()=>{calls.push("detach");}};
  const context={route:async(_,fn)=>{calls.push("policy");handler=fn;},routeWebSocket:async()=>calls.push("websocket-policy"),
    serviceWorkers:()=>activeWorker||lateWorker&&navigated?[{url:()=>"https://shop.example.com/worker.js"}]:[],
    addInitScript:async fn=>{calls.push("init");initScript=fn;if(!skipGuard)runInNewContext(`(${fn.toString()})()`,realm);},
    newCDPSession:async()=>cdp,pages:()=>[],newPage:async()=>{calls.push("new-page");return page;}};
  return {calls,commands,context,controller,realm,get initScript(){return initScript;},get nativeRegistrations(){return nativeRegistrations;}};
}
test("monitor page installs read policy and service-worker bypass before navigation",async()=>{
  const {observeMonitorDocument}=loadModule("lib/website-monitor-page.ts"); const {calls,context,controller}=fixture();
  const result=await observeMonitorDocument(context,config,controller.signal,async x=>x);
  assert.equal(result.complete,true);assert.ok(calls.indexOf("policy")<calls.indexOf("goto"));assert.ok(calls.indexOf("Network.setBypassServiceWorker")<calls.indexOf("goto"));assert.equal(calls.at(-1),"close");
});
test("unsupported business request makes the whole monitor observation invalid",async()=>{
  const {observeMonitorDocument}=loadModule("lib/website-monitor-page.ts");const {calls,context,controller}=fixture({blocked:true});
  await assert.rejects(observeMonitorDocument(context,config,controller.signal,async x=>x),e=>e.code==="MONITOR_UNSUPPORTED_REQUEST");
  assert.equal(calls.includes("continue"),false);assert.equal(calls.includes("abort"),true);assert.equal(calls.at(-1),"close");
});
test("cancelled monitor never creates or navigates a page",async()=>{
  const {observeMonitorDocument}=loadModule("lib/website-monitor-page.ts");const {calls,context,controller}=fixture({aborted:true});
  await assert.rejects(observeMonitorDocument(context,config,controller.signal,async x=>x));assert.equal(calls.length,0);
});

test("an active context service worker prevents creating or navigating an observation page",async()=>{
  const {observeMonitorDocument}=loadModule("lib/website-monitor-page.ts");const {calls,context,controller}=fixture({activeWorker:true});
  await assert.rejects(observeMonitorDocument(context,config,controller.signal,async x=>x),error=>error.code==="MONITOR_SERVICE_WORKER_UNSUPPORTED");
  assert.equal(calls.includes("new-page"),false);assert.equal(calls.includes("goto"),false);
});

test("monitor clears only target-origin service-worker registrations before navigating",async()=>{
  const {observeMonitorDocument}=loadModule("lib/website-monitor-page.ts");const {calls,commands,context,controller}=fixture();
  await observeMonitorDocument(context,config,controller.signal,async x=>x);
  assert.deepEqual(JSON.parse(JSON.stringify(commands.find(command=>command.name==="Storage.clearDataForOrigin"))),{name:"Storage.clearDataForOrigin",args:{origin:"https://shop.example.com",storageTypes:"service_workers"}});
  assert.ok(calls.indexOf("init")<calls.indexOf("new-page"));assert.ok(calls.indexOf("Storage.clearDataForOrigin")<calls.indexOf("goto"));
});

test("the serialized init guard rejects registration without calling the native method",async()=>{
  const {observeMonitorDocument}=loadModule("lib/website-monitor-page.ts");const value=fixture();
  await observeMonitorDocument(value.context,config,value.controller.signal,async x=>x);
  assert.equal(typeof value.initScript,"function");
  await assert.rejects(runInNewContext('navigator.serviceWorker.register("/worker.js")',value.realm),error=>error.name==="NotAllowedError");
  assert.equal(value.nativeRegistrations,0);
  assert.throws(()=>runInNewContext('"use strict"; ServiceWorkerContainer.prototype.register = () => Promise.resolve()',value.realm),error=>error.name==="TypeError");
});

test("failed worker clearing or an unapplied init guard fails closed before navigation",async t=>{
  const {observeMonitorDocument}=loadModule("lib/website-monitor-page.ts");
  for(const option of ["clearFails","skipGuard"])await t.test(option,async()=>{
    const {calls,context,controller}=fixture({[option]:true});
    await assert.rejects(observeMonitorDocument(context,config,controller.signal,async x=>x),error=>error.code==="MONITOR_SERVICE_WORKER_UNSUPPORTED");
    assert.equal(calls.includes("goto"),false);assert.equal(calls.at(-1),"close");
  });
});

test("a worker that appears during navigation prevents publishing the snapshot",async()=>{
  const {observeMonitorDocument}=loadModule("lib/website-monitor-page.ts");const {calls,context,controller}=fixture({lateWorker:true});
  await assert.rejects(observeMonitorDocument(context,config,controller.signal,async x=>x),error=>error.code==="MONITOR_SERVICE_WORKER_UNSUPPORTED");
  assert.equal(calls.at(-1),"close");
});

test("Chromium rejects an existing worker and blocks native registration while preserving cookies",{timeout:30_000},async t=>{
  const {observeMonitorDocument}=loadModule("lib/website-monitor-page.ts");
  let workerRequests=0;
  const html='<div id="records"><div class="record"><span class="key">fixture</span><span class="worker">pending</span></div></div><script>navigator.serviceWorker.register("/worker.js").then(()=>document.querySelector(".worker").textContent="registered",error=>document.querySelector(".worker").textContent=error.name)</script>';
  const server=createServer((request,response)=>{
    if(request.url==="/worker.js") {workerRequests++;response.writeHead(200,{"Content-Type":"text/javascript"});response.end('self.addEventListener("install",()=>self.skipWaiting());');}
    else {response.writeHead(200,{"Content-Type":"text/html"});response.end(html);}
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const browser=await chromium.launch({headless:true});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));});
  const origin=`http://127.0.0.1:${server.address().port}`;
  const settings={targetUrl:`${origin}/products`,limits:{timeoutSeconds:10,maxRecords:10},extraction:{rootSelector:"#records",recordSelector:".record",identityField:"key",fields:[{name:"key",selector:".key",kind:"text"},{name:"worker",selector:".worker",kind:"text"}]}};
  const active=await browser.newContext({serviceWorkers:"allow"});
  const seed=await active.newPage(),worker=active.waitForEvent("serviceworker");
  await seed.goto(settings.targetUrl);await worker;await seed.evaluate(()=>navigator.serviceWorker.ready);
  assert.equal(workerRequests,1,"The local fixture supports real native registration.");
  await assert.rejects(observeMonitorDocument(active,settings,new AbortController().signal,async value=>value),error=>error.code==="MONITOR_SERVICE_WORKER_UNSUPPORTED");
  await active.close();
  const guarded=await browser.newContext({serviceWorkers:"allow"});
  await guarded.addCookies([{name:"monitor-fixture-login",value:"saved",url:origin}]);
  const newPage=guarded.newPage.bind(guarded);
  // Serve only the local document at page level; this test exercises the worker
  // boundary. The separate policy tests cover context-level request routing.
  guarded.newPage=async()=>{const page=await newPage();await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:html}));return page;};
  const snapshot=await observeMonitorDocument(guarded,settings,new AbortController().signal,async value=>value);
  assert.equal(snapshot.complete,true);assert.equal(snapshot.records[0].values.worker,"NotAllowedError");
  assert.equal(workerRequests,1,"Monitoring did not request or execute another worker script.");
  assert.equal(guarded.serviceWorkers().length,0);
  assert.equal((await guarded.cookies(origin)).find(cookie=>cookie.name==="monitor-fixture-login")?.value,"saved");
});
