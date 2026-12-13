import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";
test("monitor AI uses the configured model with structured output and zero action tools",async()=>{
 const {createMonitorAI}=loadModule("lib/website-monitor-model.ts");const requests=[];
 const evaluate=createMonitorAI({getApiKey:()=>"synthetic-model-key",getModelConfig:()=>({model:"fixture",api:"chat_completions",baseURL:"https://model.example.com/v1"}),
 fetch:async(_url,init)=>{requests.push(JSON.parse(init.body));return new Response(JSON.stringify({id:"fixture",object:"chat.completion",created:0,model:"fixture",choices:[{index:0,finish_reason:"stop",message:{role:"assistant",content:JSON.stringify({matched:true,message:"Price fell"})}}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}),{headers:{"content-type":"application/json"}});}});
 const result=await evaluate({watch:{type:"threshold"},evaluation:{instructions:"Read the price"}},null,{records:[]},new AbortController().signal);
 assert.equal(result.matched,true);assert.equal(requests.length,1);assert.equal(requests[0].model,"fixture");assert.equal(requests[0].tools?.length??0,0);assert.ok(requests[0].response_format);
});
