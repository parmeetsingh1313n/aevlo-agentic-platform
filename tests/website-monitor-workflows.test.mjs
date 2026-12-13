import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";
const id="12345678-1234-4234-8234-123456789abc";
function fixture(){const calls=[];let claimed=false;const deps={reserve:async()=>calls.push("reserve"),queued:async()=>[{checkId:id}],pending:async()=>[{eventId:id}],claim:async()=>{if(claimed)return null;claimed=true;return {checkId:id,config:{limits:{timeoutSeconds:30}},scheduledFor:new Date(),executionId:id};},execute:async()=>{calls.push("execute");return {status:"unchanged",message:"same"};},finish:async()=>{calls.push("finish");return {status:"unchanged"};},recover:async()=>calls.push("recover"),claimDelivery:async()=>null,deliver:async()=>calls.push("deliver"),finishDelivery:async()=>true,recoverDelivery:async()=>calls.push("recover-delivery")};const step={run:async(_id,cb)=>cb(),sendEvent:async(_id,events)=>{calls.push(events);}};return {calls,deps,step};}
test("monitor discovery republishes durable queued checks and delivery intents",async()=>{
 const {createMonitorWorkflows}=loadModule("lib/inngest/monitor-workflows.ts");const {calls,deps,step}=fixture();await createMonitorWorkflows(deps).scan(step);
 assert.equal(calls[0],"reserve");assert.deepEqual(structuredClone(calls[1]),[{id,name:"aevlo/monitor.check",data:{checkId:id}}]);assert.deepEqual(structuredClone(calls[2]),[{id,name:"aevlo/monitor.deliver",data:{eventId:id}}]);
});
test("an interrupted claim-and-execute step never repeats a claimed check",async()=>{
 const {createMonitorWorkflows}=loadModule("lib/inngest/monitor-workflows.ts");const {calls,deps,step}=fixture();const workflows=createMonitorWorkflows(deps);
 await workflows.run(id,step);await workflows.run(id,step);assert.equal(calls.filter(x=>x==="execute").length,1);assert.equal(calls.at(-1),"recover");
});
test("a delivery already dispatched is recovered as uncertain without replay",async()=>{
 const {createMonitorWorkflows}=loadModule("lib/inngest/monitor-workflows.ts");const {calls,deps,step}=fixture();await createMonitorWorkflows(deps).deliver(id,step);assert.equal(calls.includes("deliver"),false);assert.equal(calls.at(-1),"recover-delivery");
});
test("monitor events accept only one valid UUID reference",()=>{
 const {createMonitorWorkflows}=loadModule("lib/inngest/monitor-workflows.ts");const {deps}=fixture();const workflows=createMonitorWorkflows(deps);
 assert.equal(workflows.validCheckEvent({checkId:id}),true);assert.equal(workflows.validCheckEvent({checkId:id,config:{}}),false);assert.equal(workflows.validDeliveryEvent({eventId:id}),true);assert.equal(workflows.validDeliveryEvent({eventId:"bad"}),false);
});
