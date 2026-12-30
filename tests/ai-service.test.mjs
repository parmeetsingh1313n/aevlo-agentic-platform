import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { createTaskAssessor } = loadModule("lib/agent-task-assessment.ts");
const { createMonitorAI } = loadModule("lib/website-monitor-model.ts");
const token = "test-internal-" + "x".repeat(32);
const address = "http://127.0.0.1:8042";
const signal = () => new AbortController().signal;
const messages = [{ role: "user", content: "Show my unread emails." }];
const context = { tools: [{ type: "function", name: "read", description: "Check emails", invoke: "private" }],
  memory: "user@example.test", readiness: [{ slug: "gmail", enabled: true, connection: "ready" }],
  catalog: [{ slug: "gmail", name: "Gmail", category: "Email", description: "Email", isActive: true }] };
const decision = { kind:"task",summary:"Read",matchingTools:["read"] };
const snapshot = { url:"https://example.test/?private=true", observedAt:"2026-01-01T10:00:00Z",
  records:[{id:"text:job",values:{title:"AI"}}],complete:true,authenticationVerified:true };
const config = { watch:{type:"new-records"},evaluation:{mode:"ai",instructions:"Read only AI jobs"},
  notification:{tools:["gmail"]} };

function runtime(overrides={}) {
  const requests = [];
  const options = {
    url:address, token,
    fetch: async (input,init) => {
      const request = new Request(input,init);
      requests.push({url:request.url,body:await request.json(),auth:request.headers.get("authorization"),redirect:request.redirect});
      return Response.json(request.url.endsWith("assessments")?decision:{matched:true,message:"Added"});
    },...overrides,
  };
  const assess = createTaskAssessor({ service: options });
  const monitor = createMonitorAI({ service: options });
  return { requests, assess: (abort=signal()) => assess(messages,context,abort), monitor: () => monitor(config,snapshot,snapshot,signal()) };
}

test("Python receives only selected assessment fields and redacted memory without a Node model key",async()=>{
  const f=runtime();
  assert.equal((await f.assess()).matchingTools[0],"read");
  const [req]=f.requests;
  assert.equal(req.url,address+"/v1/assessments");
  assert.equal(req.auth,"Bearer "+token);
  assert.equal(req.redirect,"error");
  assert.deepEqual(req.body.conversation,messages);
  assert.equal(req.body.readyIntegrations[0].slug,"gmail");
  assert.doesNotMatch(JSON.stringify(req.body),/user@example|private|invoke|test-internal/);
});

test("monitor forwards validated observations without URLs, secrets or notification settings",async()=>{
  const f=runtime();
  assert.equal((await f.monitor()).matched,true);
  const [req]=f.requests;
  assert.equal(req.url,address+"/v1/monitor/evaluate");
  assert.deepEqual(req.body.current.records,snapshot.records);
  assert.deepEqual(req.body.baseline.records,snapshot.records);
  assert.doesNotMatch(JSON.stringify(req.body),/url|example.test|notification|gmail/);
});

test("untrusted decisions fail local checks before any dispatch",async()=>{
  for(const result of [{...decision,matchingTools:["unknown"]},{...decision,continuesTask:true},{...decision,extra:1}]) {
    await assert.rejects(runtime({fetch:async()=>Response.json(result)}).assess(),{status:502});
  }
  await assert.rejects(runtime({fetch:async()=>Response.json({matched:"yes",message:"hi"})}).monitor());
});

test("AI failures stay sanitized and never trigger a second model or a tool",async()=>{
  let attempts=0;
  const f=runtime({fetch:async()=>{attempts++;return new Response("private provider data",{status:503});}});
  await assert.rejects(f.assess(),err=>err.status===503&&!err.message.includes("private"));
  assert.equal(attempts,1);
  const abort=new AbortController();
  abort.abort();
  await assert.rejects(f.assess(abort.signal),{status:499});
  assert.equal(attempts,1);
});

test("bad configuration and remote cleartext destinations cannot receive private context",async()=>{
  for(const overrides of [{url:"http://ai.example.test"},{url:"https://abc@ai.example.test"},
    {url:"https://example.test?q=a"},{token:"short"},{url:""}]){
    const f=runtime(overrides);
    await assert.rejects(f.assess(),{status:503});
    assert.equal(f.requests.length,0);
  }
});
