import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { INITIAL_TOOL_CATALOG } = loadModule("lib/tool-catalog.ts");
const { IntegrationBrandIcon } = loadModule("components/custom/agent-space/integration-brand-icon.tsx");

test("every supported integration renders a local authentic brand SVG with no remote dependency", () => {
  for (const tool of INITIAL_TOOL_CATALOG) {
    const html = renderToStaticMarkup(React.createElement(IntegrationBrandIcon, { slug: tool.slug }));
    const asset = tool.slug === "github" ? "github-light" : tool.slug;
    assert.ok(html.includes(`/integrations/${asset}.svg`), `${tool.name} must use its brand mark.`);
    const source = readFileSync(new URL(`../public/integrations/${asset}.svg`, import.meta.url), "utf8");
    assert.match(source, /<svg[\s>]/);
    assert.doesNotMatch(source, /<script|<foreignObject|\son\w+\s*=|<image|(?:href|xlink:href)\s*=\s*["'](?:https?:|\/\/|data:)/i);
    assert.match(html, /aria-hidden="true"/);
    assert.doesNotMatch(html, /https?:\/\/|lucide-wrench/);
  }
});

test("unknown integrations retain the generic fallback", () => {
  const html = renderToStaticMarkup(React.createElement(IntegrationBrandIcon, { slug: "unknown-provider" }));
  assert.match(html, /lucide-wrench/);
  assert.doesNotMatch(html, /<img/);
});
