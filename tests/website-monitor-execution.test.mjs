import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";
const config={name:"Prices",provider:"steel",targetUrl:"https://shop.example.com/products",timezone:"UTC",intervalMinutes:60,activeDays:[0,1,2,3,4,5,6],
 extraction:{rootSelector:"main",recordSelector:".product",fields:[{name:"id",selector:".id",kind:"text"},{name:"price",selector:".price",kind:"number"}],identityField:"id"},
 watch:{type:"threshold",field:"price",operator:"lt",value:20},evaluation:{mode:"fixed"},notification:{tools:[]},limits:{timeoutSeconds:30,maxRecords:20}};
const snapshot=(price=25)=>({url:config.targetUrl,observedAt:"2026-12-12T12:00:00.000Z",complete:true,authenticationVerified:true,records:[{id:"a",values:{id:"a",price}}]});
const claim={checkId:"12345678-1234-4234-8234-123456789abc",monitorId:"12345678-1234-4234-8234-123456789abc",agentId:"12345678-1234-4234-8234-123456789abc",userEmail:"owner@example.com",version:"v",executionId:"e",scheduledFor:new Date(),config,baseline:snapshot()};
const signal=()=>new AbortController().signal;
function fixture(overrides={}){const calls=[];const deps={authorize:async()=>true,collect:async()=>{calls.push("collect");return snapshot(15);},evaluateAI:async()=>{calls.push("ai");return {matched:true,message:"Price fell"};},authorizeDelivery:async()=>true,deliver:async()=>({status:"delivered"}),...overrides};return {calls,deps};}
test("fixed check normalizes fresh collection and detects one threshold crossing",async()=>{
 const {createMonitorExecutor}=loadModule("lib/website-monitor-execution.ts");const {calls,deps}=fixture();const outcome=await createMonitorExecutor(deps).executeCheck(claim,signal());
 assert.equal(outcome.status,"changed");assert.equal(outcome.matched,true);assert.equal(outcome.snapshot.records[0].id,"text:a");assert.deepEqual(calls,["collect"]);
});
test("invalid collection and model failure preserve the previous baseline",async()=>{
 const {createMonitorExecutor}=loadModule("lib/website-monitor-execution.ts");
 for(const overrides of [{collect:async()=>({...snapshot(),complete:false})},{evaluateAI:async()=>{throw Error("private provider response");}}]){
  const {deps}=fixture(overrides);const result=await createMonitorExecutor(deps).executeCheck({...claim,config:{...config,evaluation:{mode:"ai",instructions:"Check the price"}}},signal());
  assert.equal(result.status,"could-not-check");assert.equal(result.snapshot,undefined);assert.equal(result.message.includes("private"),false);
 }
});
test("every valid AI check evaluates once while the first baseline stays silent",async()=>{
 const {createMonitorExecutor}=loadModule("lib/website-monitor-execution.ts");const {calls,deps}=fixture();const result=await createMonitorExecutor(deps).executeCheck({...claim,baseline:null,config:{...config,evaluation:{mode:"ai",instructions:"Check the price"}}},signal());
 assert.deepEqual(calls,["collect","ai"]);assert.equal(result.matched,false);assert.equal(result.status,"unchanged");
});
test("stale authorization and unauthenticated collection never run AI or publish snapshots",async()=>{
 const {createMonitorExecutor}=loadModule("lib/website-monitor-execution.ts");
 for(const overrides of [{authorize:async()=>false},{collect:async()=>{throw Object.assign(Error("cookie private"),{code:"MONITOR_RECONNECTION_REQUIRED"});}}]){
  const {calls,deps}=fixture(overrides);const result=await createMonitorExecutor(deps).executeCheck(claim,signal());assert.equal(result.snapshot,undefined);assert.equal(calls.includes("ai"),false);
 }
});
test("notification delivery rechecks authorization before external actions",async()=>{
 const {createMonitorExecutor}=loadModule("lib/website-monitor-execution.ts");let authority=true,dispatched=0;
 const {deps}=fixture({authorizeDelivery:async()=>authority,deliver:async(_claim,_signal,before)=>{authority=false;await before();dispatched++;return {status:"delivered"};}});
 const result=await createMonitorExecutor(deps).deliverEvent({eventId:"id",executionId:"execution"},signal());assert.equal(dispatched,0);assert.equal(result.status,"uncertain");
});
