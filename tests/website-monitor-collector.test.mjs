import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const config = { name: "Prices", provider: "steel", targetUrl: "https://shop.example.com/products", timezone: "Asia/Kolkata", intervalMinutes: 60, activeDays: [0,1,2,3,4,5,6],
  extraction: { rootSelector: "main", recordSelector: ".product", fields: [{name:"id",selector:".id",kind:"text"},{name:"price",selector:".price",kind:"number"}], identityField:"id",authenticationText:"Your account",emptyText:"No products" },
  watch:{type:"threshold",field:"price",operator:"lt",value:20},evaluation:{mode:"fixed"},notification:{tools:[]},limits:{timeoutSeconds:30,maxRecords:20} };
const snapshot = () => ({url:config.targetUrl,observedAt:"2026-12-12T12:00:00.000Z",complete:true,authenticationVerified:true,records:[{id:"a",values:{id:"a",price:25}}]});
const scope = {userEmail:"owner@example.com",agentId:"12345678-1234-4234-8234-123456789abc",config,signal:new AbortController().signal};

function fixture(overrides={}) {
  const calls=[]; let active=null;
  const deps={
    withLease:async (options,run)=>{calls.push("lease");try{return await run(options.signal);}finally{await options.cleanup(new AbortController().signal);}},
    get:async ()=>{calls.push("get");return {status:active?"running":"stopped",sessionId:active,closedSessionId:"owned"};},
    start:async ()=>{calls.push("start");active="owned";return {status:"running",sessionId:active};},
    observe:async ()=>{calls.push("observe");return snapshot();},
    close:async ()=>{calls.push("close");active=null;return {status:"stopped",sessionId:null,closedSessionId:"owned"};},
    ...overrides,
  };
  return {calls,deps};
}

test("monitor collector uses a separate owned observation and closes its exact session",async()=>{
  const {createMonitorCollector}=loadModule("lib/website-monitor-collector.ts"); const {calls,deps}=fixture();
  const result=await createMonitorCollector(deps)(scope);
  assert.equal(result.records[0].values.price,25); assert.deepEqual(calls,["lease","get","start","observe","get","close"]);
});
test("monitor collector never adopts an existing manual browser",async()=>{
  const {createMonitorCollector}=loadModule("lib/website-monitor-collector.ts");const {calls,deps}=fixture({get:async()=>({status:"running",sessionId:"manual"})});
  await assert.rejects(createMonitorCollector(deps)(scope),e=>e.code==="BROWSER_BUSY");assert.equal(calls.includes("start"),false);assert.equal(calls.includes("close"),false);
});
test("monitor collector rechecks authority before creating and observing",async()=>{
  const {createMonitorCollector}=loadModule("lib/website-monitor-collector.ts");const {calls,deps}=fixture();let checks=0;
  await assert.rejects(createMonitorCollector(deps)({...scope,authorize:async()=>++checks<3}),e=>e.code==="MONITOR_CANCELLED");
  assert.equal(calls.includes("observe"),false);assert.equal(calls.includes("close"),true);
});
test("monitor collector preserves cleanup after extraction fails",async()=>{
  const {createMonitorCollector}=loadModule("lib/website-monitor-collector.ts");const {calls,deps}=fixture({observe:async()=>{throw new Error("fixture");}});
  await assert.rejects(createMonitorCollector(deps)(scope));assert.equal(calls.at(-1),"close");
});
test("monitor cleanup recovers a session durably created before start loses its response",async()=>{
  const {createMonitorCollector}=loadModule("lib/website-monitor-collector.ts");let state="stopped";const {calls,deps}=fixture({
    start:async()=>{state="running";throw Error("lost start response");},
    get:async()=>({status:state,sessionId:state==="running"?"owned":null}),
    close:async()=>{calls.push("close");return {status:"stopped",sessionId:null,closedSessionId:"owned"};},
  });
  await assert.rejects(createMonitorCollector(deps)(scope));assert.equal(calls.at(-1),"close");
});
test("monitor collector cannot accept an incomplete or unauthenticated snapshot",async(t)=>{
  const {createMonitorCollector}=loadModule("lib/website-monitor-collector.ts");
  for (const [key,value,code] of [["complete",false,"MONITOR_INCOMPLETE"],["authenticationVerified",false,"MONITOR_RECONNECTION_REQUIRED"]])await t.test(key,async()=>{
    const {deps}=fixture({observe:async()=>({...snapshot(),[key]:value})});await assert.rejects(createMonitorCollector(deps)(scope),e=>e.code===code);
  });
});
test("monitor collector refuses to close a replacement session",async()=>{
  const {createMonitorCollector}=loadModule("lib/website-monitor-collector.ts");let reads=0;const {calls,deps}=fixture({get:async()=>++reads===1?{status:"stopped",sessionId:null}:{status:"running",sessionId:"newer"}});
  await assert.rejects(createMonitorCollector(deps)(scope),e=>e.code==="MONITOR_CLEANUP_UNCONFIRMED");assert.equal(calls.includes("close"),false);
});
test("monitor collector does not publish a snapshot before cleanup is confirmed",async()=>{
  const {createMonitorCollector}=loadModule("lib/website-monitor-collector.ts");const {deps}=fixture({close:async()=>({status:"running",sessionId:"owned"})});
  await assert.rejects(createMonitorCollector(deps)(scope),e=>e.code==="MONITOR_CLEANUP_UNCONFIRMED");
});
test("monitor collector admits no work after cancellation",async()=>{
  const {createMonitorCollector}=loadModule("lib/website-monitor-collector.ts");const controller=new AbortController();controller.abort();const {calls,deps}=fixture();
  await assert.rejects(createMonitorCollector(deps)({...scope,signal:controller.signal}),e=>e.code==="MONITOR_CANCELLED");assert.equal(calls.length,0);
});

test("monitor network policy rejects business methods and document navigation outside the reviewed URL",()=>{
  const {monitorRequestAllowed}=loadModule("lib/website-monitor-dom.ts");
  assert.equal(monitorRequestAllowed({method:"GET",url:config.targetUrl,resourceType:"document"},config),true);
  for(const method of ["POST","PUT","DELETE","PATCH"])assert.equal(monitorRequestAllowed({method,url:config.targetUrl,resourceType:"fetch"},config),false);
  assert.equal(monitorRequestAllowed({method:"GET",url:"https://shop.example.com/delete?id=2",resourceType:"document"},config),false);
  assert.equal(monitorRequestAllowed({method:"GET",url:"https://shop.example.com/api/prices",resourceType:"fetch"},config),true);
  assert.equal(monitorRequestAllowed({method:"GET",url:"https://other.example.com/api",resourceType:"fetch"},config),false);
  assert.equal(monitorRequestAllowed({method:"GET",url:"https://cdn.example.com/image.png",resourceType:"image"},config),true);
});
test("monitor policy rejects private and credential-bearing targets without issuing a request",()=>{
  const {monitorRequestAllowed}=loadModule("lib/website-monitor-dom.ts");
  for(const url of ["http://127.0.0.1/a","file:///a","https://u:p@shop.example.com/a","https://shop.example.com/a?token=secret"])assert.equal(monitorRequestAllowed({method:"GET",url,resourceType:"image"},config),false);
});
test("monitor policy refuses state-changing GET routes and unreviewed dynamic filters",()=>{
  const {monitorRequestAllowed}=loadModule("lib/website-monitor-dom.ts");
  for(const url of ["https://shop.example.com/logout","https://shop.example.com/api/delete?id=1","https://shop.example.com/api/prices?action=delete","https://shop.example.com/api/prices?callback=https://other.example.com"])
    assert.equal(monitorRequestAllowed({method:"GET",url,resourceType:"fetch"},config),false);
  assert.equal(monitorRequestAllowed({method:"GET",url:"https://shop.example.com/api/prices?page=2",resourceType:"fetch"},config),true);
});

function bodyFixture({count=1,missing=false,input=false,text="Your account",empty=false}={}){
  const field=(value)=>({textContent:value,tagName:input?"INPUT":"SPAN",matches:()=>input,getAttribute:()=>value});
  const row={querySelector:(selector)=>missing&&selector===".price"?null:field(selector===".id"?"a":"25")};
  const root={querySelectorAll:()=>Array.from({length:count},()=>row),querySelector:row.querySelector,textContent:empty?"No products":"Product a"};
  const document={URL:config.targetUrl,title:"Shop",querySelector:()=>root};
  return {ownerDocument:document,innerText:text+(empty?" No products":""),querySelectorAll:()=>[],textContent:text};
}
test("monitor DOM extraction reads reviewed fields without an action interface",()=>{
  const {extractMonitorDom}=loadModule("lib/website-monitor-dom.ts");const value=extractMonitorDom(bodyFixture(),config);
  assert.equal(value.complete,true);assert.equal(value.authenticationVerified,true);assert.equal(value.records[0].values.price,"25");assert.equal(value.records[0].id,"a");
});
test("monitor DOM extraction rejects overflow, missing fields and form inputs",()=>{
  const {extractMonitorDom}=loadModule("lib/website-monitor-dom.ts");
  for(const options of [{count:21},{missing:true},{input:true}])assert.equal(extractMonitorDom(bodyFixture(options),config).complete,false);
});
test("monitor DOM extraction only accepts an empty collection with actual empty-state evidence",()=>{
  const {extractMonitorDom}=loadModule("lib/website-monitor-dom.ts");
  assert.equal(extractMonitorDom(bodyFixture({count:0}),config).complete,false);
  assert.equal(extractMonitorDom(bodyFixture({count:0,empty:true}),config).emptyConfirmed,true);
  assert.equal(extractMonitorDom(bodyFixture({text:"Sign in"}),config).authenticationVerified,false);
});
