import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { AgentMarkdown } = loadModule("components/custom/agent-space/agent-markdown.tsx");
const { AgentResponseView } = loadModule("components/custom/agent-space/agent-response-view.tsx");
const { rehypeAgentWords, agentWordInterval } = loadModule("lib/agent-markdown.ts");

function render(text, animate = false) {
  return renderToStaticMarkup(React.createElement(AgentMarkdown, { text, animate }));
}

// Recover rendered text without collapsing meaningful code spacing or newlines.
function textContent(html) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return html.replace(/<[^>]*>/g, "").replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos));/gi,
    (_, decimal, hexadecimal, name) => decimal ? String.fromCodePoint(Number(decimal))
      : hexadecimal ? String.fromCodePoint(parseInt(hexadecimal, 16)) : named[name.toLowerCase()]);
}

function visit(node, callback) {
  callback(node);
  for (const child of node.children ?? []) visit(child, callback);
}

function treeText(node) {
  if (node.type === "text") return node.value;
  return (node.children ?? []).map(treeText).join("");
}

test("agent replies render the heading, bold labels and bullet format as readable Markdown", () => {
  const html = render("### 1. Define the audience\n\n**Goal:** Understand who the campaign should reach.\n\n- Customer profile\n- Main pain points\n- Preferred channels\n\n### 2. Plan the launch\n\n**Next step:** Pick one channel.");
  assert.match(html, /<h3>1\. Define the audience<\/h3>/);
  assert.match(html, /<h3>2\. Plan the launch<\/h3>/);
  assert.match(html, /<strong>Goal:<\/strong>/);
  assert.match(html, /<strong>Next step:<\/strong>/);
  assert.match(html, /<ul>/);
  for (const item of ["Customer profile", "Main pain points", "Preferred channels"])
    assert.ok(html.includes(`<li>${item}</li>`));
  assert.doesNotMatch(textContent(html), /###|\*\*Goal|\*\*Next step/);
});

test("ordered instructions preserve nested bullet and numbered lists", () => {
  const html = render("1. Research\n   - Audience\n   - Competitors\n2. Launch\n   1. Prepare assets\n   2. Publish");
  assert.equal((html.match(/<ol(?:\s[^>]*)?>/g) ?? []).length, 2);
  assert.equal((html.match(/<ul(?:\s[^>]*)?>/g) ?? []).length, 1);
  assert.equal((html.match(/<li(?:\s[^>]*)?>/g) ?? []).length, 6);
  assert.match(html, /Research\s*<ul>/);
  assert.match(html, /Launch\s*<ol>/);
});

test("code spacing and GFM tables, task lists and strikethrough remain intact", () => {
  const html = render('```ts\nconst label = "a  b";\n\treturn label;\n```\n\n| Name | Status |\n| --- | --- |\n| Campaign | Ready |\n\n- [x] Approved\n- [ ] Pending\n\n~~Old plan~~ and `a  b`.');
  assert.match(html, /<pre><code class="language-ts">/);
  assert.ok(textContent(html).includes('const label = "a  b";\n\treturn label;\n'));
  assert.match(html, /<code>a  b<\/code>/);
  assert.match(html, /<table>/);
  assert.match(html, /<thead>/);
  assert.match(html, /<th>Name<\/th>/);
  assert.match(html, /<td>Campaign<\/td>/);
  assert.match(html, /<del>Old plan<\/del>/);
  const checkboxes = html.match(/<input\b[^>]*>/g) ?? [];
  assert.equal(checkboxes.length, 2);
  assert.ok(checkboxes.every((input) => /type="checkbox"/.test(input) && /\bdisabled(?:=|\s|>)/.test(input)));
  assert.equal(checkboxes.filter((input) => /\bchecked(?:=|\s|\/?>)/.test(input)).length, 1);
});

test("raw model HTML and unsafe link protocols cannot become executable markup", () => {
  const html = render('<script>alert("model")</script>\n\n<img src="x" onerror="alert(1)">\n\n[Unsafe](javascript:alert(1))\n\n[Data](data:text/html;base64,ZXZpbA==)\n\n[Docs](https://example.com/docs)');
  assert.doesNotMatch(html, /<script\b|<img\b|href="(?:javascript|data):/i);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<span>Unsafe<\/span>/);
  assert.match(html, /<span>Data<\/span>/);
  assert.match(html, /href="https:\/\/example\.com\/docs"/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer"/);
});

test("GitHub callouts preserve formatted bodies, links and ordinary quoted text", () => {
  for (const type of ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]) {
    const text = `> [!${type}]\n> **Read** the [guide](https://example.com).\n>\n> - Check progress\n\n> Another quote.`;
    for (const animate of [false, true]) {
      const html = render(text, animate);
      assert.match(html, new RegExp(`role="note"[^>]*data-callout="${type.toLowerCase()}"`));
      assert.match(html, /<strong>/);
      assert.match(html, /href="https:\/\/example.com"/);
      assert.match(html, /<blockquote[ >]/);
      assert.doesNotMatch(html, /\[!/);
      assert.match(textContent(html), /Read the guide\./);
      assert.match(textContent(html), /Check progress/);
      if (animate) assert.match(html, /data-callout="\w+" data-reveal-start="0"/);
    }
  }
  const literals = render("> [!UNKNOWN]\n> Unrecognized.\n\n`[!TIP]`\n\n```md\n> [!TIP]\n```");
  assert.doesNotMatch(literals, /role="note"/);
  assert.match(literals, /\[!UNKNOWN\]/);
  assert.equal((literals.match(/\[!TIP\]/g) ?? []).length, 2);
});

test("reply copy is opt-in and fenced code and tables reveal as complete scrollable units", () => {
  const text = "First\n\n```ts\nconst mood = '🌞';\n```\n\n| Date |\n| --- |\n| Today |";
  const html = renderToStaticMarkup(React.createElement(AgentMarkdown, { text, animate: true, copyable: true }));
  assert.match(html, /aria-label="Copy reply"/);
  assert.match(html, /aria-label="Copy code"/);
  assert.match(html, /class="codeBlock" data-reveal-word="1"/);
  assert.match(html, /aria-label="Table" tabindex="0" data-reveal-word="2"/i);
  assert.match(html, /aria-label="Code snippet" class="codeScroll" tabindex="0"/i);
  assert.match(html, /Show all/);
  assert.doesNotMatch(render(text), /aria-label="Copy reply"|Show all/);
});

test("model image URLs display their description without requesting an image", () => {
  for (const animate of [false, true]) {
    const html = render("![Campaign reference](https://third-party.example.invalid/private.png)", animate);
    assert.equal(textContent(html), "Campaign reference");
    assert.doesNotMatch(html, /<img\b|\bsrc=|third-party\.example\.invalid|private\.png/);
  }
});

test("response narration appears once alongside the Markdown wrapper", () => {
  const narration = "Your launch brief is ready.";
  const html = renderToStaticMarkup(React.createElement(AgentResponseView, {
    agentId: "owned-agent", response: { response: narration }, onSubmit: () => false,
  }));
  assert.equal(textContent(html).split(narration).length - 1, 1);
  assert.equal((html.match(/data-agent-markdown="true"/g) ?? []).length, 1);
});

test("animated replies preserve complete static text and stay visible during server rendering", () => {
  const source = "### Campaign café 👩🏽‍💻\n\n**Ready:** नमस्ते 世界 & next steps.\n\n1. Review the brief\n2. Share it\n\n```text\n  keep  spaces\n\tand tabs\n```\n\n| Task | Owner |\n| --- | --- |\n| Review | Team |";
  const staticHtml = render(source);
  const animatedHtml = render(source, true);
  assert.equal(textContent(animatedHtml), textContent(staticHtml));
  assert.doesNotMatch(staticHtml, /data-reveal-word=/);
  assert.match(animatedHtml, /data-reveal-word="0"/);
  assert.match(animatedHtml, /data-reveal-start=/);
  assert.doesNotMatch(animatedHtml, /\bhidden(?:=|\s|>)|aria-hidden=|aria-busy=/);
  assert.match(animatedHtml, /data-agent-markdown="true" aria-live="off"/);
});

test("word annotations follow stable Unicode order without changing whitespace or code units", () => {
  const tree = { type: "root", children: [
    { type: "element", tagName: "p", properties: {}, children: [
      { type: "text", value: "नमस्ते\t👩🏽‍💻 café\n" },
      { type: "element", tagName: "strong", properties: {}, children: [{ type: "text", value: "世界\u00a0one" }] },
      { type: "text", value: "  two " },
      { type: "element", tagName: "code", properties: {}, children: [{ type: "text", value: "a  b" }] },
    ] },
    { type: "element", tagName: "pre", properties: {}, children: [
      { type: "element", tagName: "code", properties: {}, children: [{ type: "text", value: "const x = 1;\n\tx++;\n" }] },
    ] },
    { type: "element", tagName: "table", properties: {}, children: [
      { type: "element", tagName: "tr", properties: {}, children: [
        { type: "element", tagName: "td", properties: {}, children: [{ type: "text", value: "Table cell" }] },
      ] },
    ] },
    { type: "element", tagName: "hr", properties: {}, children: [] },
  ] };
  const originalText = treeText(tree);
  rehypeAgentWords()(tree);
  assert.equal(treeText(tree), originalText);
  const words = [];
  visit(tree, (node) => {
    if (node.properties && Object.hasOwn(node.properties, "data-reveal-word"))
      words.push({ index: node.properties["data-reveal-word"], text: treeText(node) });
  });
  assert.deepEqual(words.map((word) => word.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(words.map((word) => word.text), ["नमस्ते", "👩🏽‍💻", "café", "世界", "one", "two", "a  b", "const x = 1;\n\tx++;\n", "Table cell", ""]);
  assert.equal(tree.children[0].properties["data-reveal-start"], 0);
  for (const unit of tree.children.slice(1, 3)) {
    const nestedAnnotations = [];
    for (const child of unit.children) visit(child, (node) => {
      if (node.properties && Object.hasOwn(node.properties, "data-reveal-word")) nestedAnnotations.push(node);
    });
    assert.equal(nestedAnnotations.length, 0, "Code blocks and tables reveal as whole units.");
  }
});

test("word pacing remains positive and bounds long replies to four seconds", () => {
  for (const words of [0, 1, 2, 20, 143, 1000, 16000, 1000000]) {
    const interval = agentWordInterval(words);
    assert.ok(Number.isFinite(interval) && interval > 0 && interval <= 28);
    assert.ok(interval * Math.max(0, words - 1) <= 4000 + Number.EPSILON * 4000);
  }
  assert.ok(agentWordInterval(16000) < agentWordInterval(20), "Long responses should reveal faster rather than create a long presentation delay.");
});
