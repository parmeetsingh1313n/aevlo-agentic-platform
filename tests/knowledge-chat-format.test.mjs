import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import { loadModule } from "./helpers/load-ts-module.mjs";

const {AgentMarkdown:markdown}=loadModule("components/custom/agent-space/agent-markdown.tsx");

test("knowledge answers use compact source callouts with a short verified quote", () => {
  const {formatKnowledgeChatAnswer} = loadModule("lib/knowledge-chat-format.ts");
  const answer = formatKnowledgeChatAnswer(
    "## Learner details\n\n- **Application Number:** 1271170\n- **Full Name:** Parmeet Singh",
    [{title:"AI for ALL.pdf",page:1,chunkIndex:0,quote:"Personal Details Application Number Full Name 1271170 Parmeet Singh Email ID Mobile Number Date of Birth Gender District Education Details University"}],
  );
  assert.match(answer,/## Learner details/);
  assert.match(answer,/- \*\*Application Number:\*\* 1271170\n- \*\*Full Name:\*\* Parmeet Singh/);
  assert.match(answer,/> \[!NOTE\] \*\*Source\*\*\n>\n> \*\*AI for ALL\.pdf · page 1\*\*/);
  const rendered=renderToStaticMarkup(React.createElement(markdown,{text:answer}));
  assert.match(rendered,/data-callout="note"/);
  assert.match(rendered,/AI for ALL\.pdf · page 1/);
  assert.doesNotMatch(rendered,/Email ID Mobile Number Date of Birth/);
  assert.ok((answer.match(/¶/g)??[]).length===0);
});
