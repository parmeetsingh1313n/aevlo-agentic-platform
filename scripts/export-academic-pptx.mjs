#!/usr/bin/env node

/**
 * Build the academic Aevlo deck as native, editable PowerPoint objects.
 * No screenshots, image exports or presentation rasterization are used.
 * Content is read from the same source as the offline HTML presentation.
 */
import { readFile, writeFile, mkdir, copyFile, lstat, link, unlink } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtimeRoot = "C:/Users/HP/.cache/codex-runtimes/codex-primary-runtime/dependencies";
const runtimeModules = `${runtimeRoot}/node/node_modules`;
const python = `${runtimeRoot}/python/python.exe`;
const skill = "C:/Users/HP/.codex/plugins/cache/openai-primary-runtime/presentations/26.1208.11412/skills/presentations";
process.env.RUNTIME_NODE_MODULES ??= runtimeModules;
const require = createRequire(import.meta.url);
const ts = require("typescript");
const { Presentation, PresentationFile } = await import(pathToFileURL(`${runtimeModules}/@oai/artifact-tool/dist/artifact_tool.mjs`).href);
const { makeSpeakerNotesParagraphs } = await import(pathToFileURL(`${skill}/container_tools/artifact_tool_utils.mjs`).href);
const { defineLayoutSlot, fillLayoutSlot, addSlideNumber } = await import(pathToFileURL(`${skill}/container_tools/native_layout_slots.mjs`).href);

const source = await readFile(path.join(root, "components/presentation/deck-content.ts"), "utf8");
const moduleSource = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const { slides: content, team } = await import(`data:text/javascript;base64,${Buffer.from(moduleSource).toString("base64")}`);
const order = ["cover", "introduction", "problem", "objectives", "literature", "gap", "solution", "dataset", "methodology", "architecture", "agent-workspace", "browser-system", "routine-system", "reliability", "evaluation", "results", "comparison", "conclusion", "references-1", "references-2"];
if (content.length !== 20 || content.some((slide, index) => slide.id !== order[index])) {
  throw new Error("The academic source must contain the agreed 20-slide outline.");
}
if (!content[18].references?.length || !content[19].references?.length) {
  throw new Error("The final two reference slides must be populated before export.");
}
if (!/233/.test(JSON.stringify(content[15])) || !/234/.test(JSON.stringify(content[15]))) {
  throw new Error("The selected regression panel requires the fresh 233/234 results in shared source content.");
}

const revision = new Date().toISOString().replace(/[:.]/g, "-");
const privateDir = path.join(root, ".presentation-draft/academic", revision);
const outputDir = path.join(root, "output");
await mkdir(privateDir, { recursive: true });
await mkdir(outputDir, { recursive: true });
const candidate = path.join(privateDir, "aevlo-academic-candidate.pptx");
const finalPath = path.join(outputDir, "aevlo-team-16-academic.pptx");

const palette = {
  white: "#ffffff", dark: "#29251f", ivory: "#fffbf6", sage: "#d8e3d9", clay: "#8c3620",
  darkText: "#29251f", darkMuted: "#62554a", lightMuted: "#62554a",
  darkLine: "#e7b894", lightLine: "#e7b894", darkPanel: "#fff1e1", lightPanel: "#fff1e1",
};
const font = { title: "Bricolage Grotesque", body: "Manrope", label: "IBM Plex Mono" };
const presentation = Presentation.create({ slideSize: { width: 1280, height: 720 } });
presentation.theme.defaultFont = font.body;
presentation.theme.colorScheme = {
  name: "Aevlo academic",
  themeColors: {
    accent1: palette.clay, accent2: palette.sage, accent3: palette.dark,
    accent4: palette.lightMuted, accent5: palette.white, accent6: palette.lightMuted,
    bg1: palette.white, bg2: palette.white, tx1: palette.darkText, tx2: palette.darkText,
    dk1: palette.dark, dk2: palette.darkText, lt1: palette.white, lt2: palette.lightPanel,
    hlink: "#ac471a", folHlink: palette.clay,
  },
};

function colors() {
  return { bg: palette.white, text: palette.darkText, muted: palette.lightMuted,
    line: palette.lightLine, panel: palette.lightPanel, accent: "#ac471a" };
}
function text(scope, name, value, x, y, w, h, options = {}) {
  const shape = scope.shapes.add({ name, geometry: "textbox", position: { left: x, top: y, width: w, height: h },
    fill: "none", line: { style: "solid", fill: "none", width: 0 } });
  shape.text = value;
  shape.text.style = { typeface: options.family ?? font.body, fontSize: `${options.size ?? 17}pt`,
    color: options.color ?? palette.darkText, bold: options.bold ?? false, insets: 0,
    wrap: "square", autoFit: "none", verticalAlignment: "top", alignment: options.align ?? "left" };
  return shape;
}
function rect(scope, name, x, y, w, h, fill, line = "none") {
  return scope.shapes.add({ name, geometry: "rect", position: { left: x, top: y, width: w, height: h },
    fill, line: { style: "solid", fill: line, width: line === "none" ? 0 : 1 } });
}
function line(scope, name, x, y, w, fill) {
  return scope.shapes.add({ name, geometry: "line", position: { left: x, top: y, width: w, height: 0 },
    fill: "none", line: { style: "solid", fill, width: 1 } });
}
function brand(scope, x, y, size, fill) {
  const polygons = [[[3, 25], [14.5, 5], [21.2, 5], [9.7, 25]], [[20.1, 11.7], [28.1, 25], [20.7, 25], [16.4, 17.8]], [[12.3, 20], [19.1, 20], [16.2, 25], [9.4, 25]]];
  for (const [index, points] of polygons.entries()) scope.shapes.add({
    name: `Aevlo original brand mark ${index + 1}`, geometry: "custom", position: { left: x, top: y, width: size, height: size },
    fill, line: { style: "solid", fill: "none", width: 0 },
    customPaths: [{ width: 32, height: 32, commands: [{ moveTo: { x: points[0][0], y: points[0][1] } },
      ...points.slice(1).map(([px, py]) => ({ lineTo: { x: px, y: py } })), { close: {} }] }],
  });
}
function arrow(slide, from, to, c, fromSide = "right", toSide = "left") {
  slide.shapes.connect(from, to, { kind: "straight", fromSide, toSide,
    line: { style: "solid", fill: c.line, width: 2 }, tail: { type: "triangle", width: "sm", length: "sm" } });
}
function panel(slide, c, { x, y, w, h, number, heading, body, accent = false, size = 17 }) {
  const shape = rect(slide, `Panel: ${heading}`, x, y, w, h, accent ? c.accent : c.panel);
  const ink = accent ? palette.dark : c.text;
  let top = y + 18;
  if (number) { text(slide, `${heading} ordinal`, number, x + 20, top, w - 40, 21, { size: 10.5, family: font.label, color: accent ? palette.dark : c.accent }); top += 30; }
  const compact = h <= 110, headingHeight = compact ? 31 : 40, bodyOffset = compact ? 35 : 47;
  text(slide, `${heading} heading`, heading, x + 20, top, w - 40, headingHeight, { size: 20, family: font.title, color: ink });
  text(slide, `${heading} description`, body, x + 20, top + bodyOffset, w - 40, h - (top - y) - bodyOffset - 12, { size, color: accent ? palette.dark : c.muted });
  return shape;
}
function columns(slide, c, items, { y = 282, h = 295, x = 64, w = 1152 } = {}) {
  const gutter = 24, each = (w - (items.length - 1) * gutter) / items.length;
  items.forEach((item, index) => {
    const left = x + index * (each + gutter);
    text(slide, `${item.heading} ordinal`, String(index + 1).padStart(2, "0"), left, y, each, 25, { family: font.label, size: 11, color: c.accent });
    text(slide, `${item.heading} heading`, item.heading, left, y + 42, each, 63, { family: font.title, size: 22, color: c.text });
    line(slide, `${item.heading} rule`, left, y + 118, each, c.line);
    text(slide, `${item.heading} body`, item.body, left, y + 143, each, h - 145, { size: 17.5, color: c.muted });
  });
}
function processFlow(slide, c, items, note) {
  const gutter = 18, each = (1152 - (items.length - 1) * gutter) / items.length;
  const boxes = items.map((item, index) => panel(slide, c, { x: 64 + index * (each + gutter), y: 286, w: each, h: 232,
    number: String(index + 1).padStart(2, "0"), heading: item.heading, body: item.body, size: 17 }));
  for (let index = 0; index < boxes.length - 1; index++) arrow(slide, boxes[index], boxes[index + 1], c);
  if (note) text(slide, "Process qualification", note, 64, 545, 1152, 42, { size: 16, color: c.muted });
}
function table(slide, c, values, widths, { top = 282, height = 298, size = 17, headerHeight = 54 } = {}) {
  const t = slide.tables.add({ rows: values.length, columns: values[0].length, left: 64, top, width: 1152, height,
    columnWidths: widths, values });
  t.styleOptions = { headerRow: true };
  t.borders.assign({ style: "solid", fill: c.line, width: 1 });
  t.cells.block({ row: 0, column: 0, rowCount: values.length, columnCount: values[0].length }).assign({
    margins: { left: 14, right: 14, top: 6, bottom: 6 }, anchor: "top" });
  for (let r = 0; r < values.length; r++) for (let col = 0; col < values[0].length; col++) {
    const cell = t.getCell(r, col);
    cell.fill = r === 0 ? c.panel : c.bg;
    cell.text.style = { typeface: r === 0 ? font.title : font.body, fontSize: `${size}pt`, color: c.text,
      bold: r === 0 || col === 0, verticalAlignment: "top", insets: 0, wrap: "square", autoFit: "none" };
  }
  t.rows[0].height = headerHeight;
  for (let row = 1; row < values.length; row++) t.rows[row].height = (height - headerHeight) / (values.length - 1);
  return t;
}

const layouts = new Map();
for (const dark of [true, false]) {
  const c = colors(), master = presentation.masters.add(dark ? "Aevlo white alternate body" : "Aevlo white body");
  master.background.fill = c.bg;
  brand(master, 61, 29, 28, c.text);
  text(master, "Brand wordmark", "Aevlo", 97, 31, 150, 24, { size: 13, family: font.title, color: c.text });
  text(master, "Team number", "TEAM 16", 1115, 34, 100, 20, { size: 10, family: font.label, color: c.muted, align: "right" });
  addSlideNumber(master, { position: { left: 615, top: 667, width: 32, height: 22 }, style: {
    typeface: font.label, fontSize: "10.5pt", color: c.muted, insets: 0, alignment: "right", verticalAlignment: "top" } });
  text(master, "Total slide count", "/ 20", 652, 667, 60, 22, { size: 10.5, family: font.label, color: c.muted });
  const layout = presentation.layouts.add(dark ? "Aevlo white alternate content" : "Aevlo white content");
  layout.setParentLayoutId(master.id);
  const title = defineLayoutSlot(layout, { name: "Slide title", type: "title", index: 0,
    position: { left: 64, top: 103, width: 1152, height: 57 }, style: { typeface: font.title, fontSize: "32.5pt", color: c.text,
      insets: 0, autoFit: "none", wrap: "square", verticalAlignment: "top" } });
  const subtitle = defineLayoutSlot(layout, { name: "Slide explanation", type: "subtitle", index: 1,
    position: { left: 64, top: 178, width: 1152, height: 70 }, style: { typeface: font.body, fontSize: "17.5pt", color: c.muted,
      insets: 0, autoFit: "none", wrap: "square", verticalAlignment: "top" } });
  layouts.set(dark, { layout, title, subtitle, c });
}
const coverMaster = presentation.masters.add("Aevlo cover");
coverMaster.background.fill = palette.white;
const coverLayout = presentation.layouts.add("Aevlo academic cover");
coverLayout.setParentLayoutId(coverMaster.id);
const darkSlides = new Set([1, 3, 6, 7, 10, 12, 14, 16, 18, 20]);

function cover(slide, datum) {
  const c = colors();
  brand(slide, 58, 64, 78, c.accent);
  text(slide, "Cover team", "TEAM 16", 1030, 76, 185, 25, { size: 12, family: font.label, color: c.muted, align: "right" });
  text(slide, "Project name", "Aevlo", 64, 184, 1020, 105, { size: 67, family: font.title, color: c.text });
  text(slide, "Project title", "AI Agentic Platform", 66, 301, 1080, 72, { size: 37, family: font.title, color: c.text });
  text(slide, "Project introduction", datum.description, 66, 403, 930, 91, { size: 20, color: c.muted });
  line(slide, "Team rule", 64, 526, 1152, c.line);
  team.members.forEach((member, index) => {
    const x = 64 + 392 * index;
    text(slide, `Team member ${index + 1}`, member.name, x, 554, 370, 32, { size: 20, family: font.title, color: c.text });
    text(slide, `Enrollment ${index + 1}`, member.enrollment, x, 594, 370, 24, { size: 13, family: font.label, color: c.muted });
  });
  text(slide, "Mentor", `Mentor: ${team.mentor}`, 64, 661, 660, 26, { size: 14, color: c.muted });
}
function architecture(slide, c) {
  const items = [
    { heading: "Workspace", body: "Next.js 16 / React 19\nTypeScript / Tailwind 4\nshadcn / Base UI" },
    { heading: "Orchestration", body: "OpenAI Agents SDK\ngpt-6.1-sol (default)" },
    { heading: "Capabilities", body: "Composio apps\nLocal Playwright\nSteel via CDP" },
    { heading: "Outcome", body: "Chat and History\nValidated responses\nVerified receipts" },
  ];
  const boxes = items.map((item, index) => panel(slide, c, { x: 64 + index * 294, y: 275, w: 270, h: 173,
    heading: item.heading, body: item.body, size: 16.5 }));
  for (let index = 0; index < 3; index++) arrow(slide, boxes[index], boxes[index + 1], c);
  panel(slide, c, { x: 64, y: 485, w: 270, h: 96, heading: "NextAuth", body: "Google / GitHub OAuth", size: 16 });
  const state = panel(slide, c, { x: 358, y: 485, w: 564, h: 96, heading: "Persistent state", body: "Drizzle ORM with PostgreSQL / Neon", size: 17 });
  panel(slide, c, { x: 946, y: 485, w: 270, h: 96, heading: "Scheduled path", body: "Inngest workflows", size: 16 });
  arrow(slide, boxes[1], state, c, "bottom", "top");
  text(slide, "Architecture path qualifier", "Owner checks and saved guidance precede execution. Production workflow registration remains pending.", 64, 591, 1152, 27, { size: 13.5, color: c.muted });
}
function references(slide, c, datum) {
  const refs = datum.references;
  const rowHeight = refs.length <= 4 ? 78 : 59;
  const size = refs.length <= 4 ? 16.5 : 15;
  for (let index = 0; index < refs.length; index++) {
    const ref = refs[index], y = 278 + index * rowHeight;
    text(slide, `Reference ${ref.number} index`, `[${ref.number}]`, 64, y, 56, 30, { family: font.label, size: 14, color: c.accent });
    text(slide, `Reference ${ref.number} citation`, ref.text, 130, y, 1010, rowHeight - 12, { size, color: c.text });
    const link = text(slide, `Reference ${ref.number} source link`, "Open source", 1118, y + rowHeight - 28, 98, 22, { size: 10.5, color: c.accent, align: "right" });
    link.hyperlink = { uri: ref.url, isExternal: true };
    if (index < refs.length - 1) line(slide, `Reference ${ref.number} divider`, 130, y + rowHeight - 9, 1086, c.line);
  }
}

for (const [index, datum] of content.entries()) {
  const dark = darkSlides.has(index + 1), { layout, title, subtitle, c } = layouts.get(dark);
  const slide = presentation.slides.add({ layoutId: index === 0 ? coverLayout.id : layout.id });
  slide.background.fill = c.bg;
  if (index === 0) cover(slide, datum);
  else {
    fillLayoutSlot(slide, title, datum.title);
    fillLayoutSlot(slide, subtitle, datum.description.replace(/\.$/, ""));
    text(slide, "Section label", datum.eyebrow, 64, 74, 1152, 22, { size: 10.5, family: font.label, color: c.muted });
  }
  switch (datum.id) {
    case "cover": break;
    case "introduction": columns(slide, c, [
      { heading: "Saved purpose", body: "Each personal agent has saved instructions and a conversation within its account." },
      { heading: "Authorized action", body: "The app can use connected services or a local or cloud browser to work toward a goal." },
      { heading: "Review and repeat", body: "Outcomes stay visible. Suitable work can become a reviewed routine with its own schedule." },
    ]); break;
    case "problem": columns(slide, c, [
      { heading: "Scattered context", body: "Useful tasks cross inboxes, calendars, documents and websites." },
      { heading: "Unclear execution", body: "Users need access status, action state and a way to intervene when human input is required." },
      { heading: "Fragile repetition", body: "Recurring work needs reviewed timing, durable occurrences and inspectable evidence." },
    ]); break;
    case "objectives": {
      const objectives = [["Persist the workspace", "Save agents, instructions and bounded conversations for their owner."], ["Control execution", "Integrate authorized apps with local and cloud browsers."], ["Make work repeatable", "Review assignments, activate schedules and inspect occurrences."], ["Expose recovery", "Support guided questions, cancellation, handoffs and receipts."]];
      objectives.forEach(([heading, body], n) => panel(slide, c, { x: 64 + (n % 2) * 588, y: 278 + Math.floor(n / 2) * 159, w: 564, h: 140, heading, body, size: 17 }));
      break;
    }
    case "literature": table(slide, c, [
      ["Study", "Stated contribution", "Role and scope for Aevlo"],
      ["ReAct [1]", "Reasoning with environment actions", "A method foundation alongside application control"],
      ["Toolformer [2]", "Self-supervised API-call learning", "Aevlo uses an existing model and runtime APIs"],
      ["WebArena [3]", "Reproducible web-task evaluation", "An evaluation reference; no Aevlo score reported"],
      ["AutoGen [4]", "Configurable agent conversations", "A framework reference; no experimental replication"],
    ], [210, 380, 562], { height: 312, size: 16.5, headerHeight: 50 }); break;
    case "gap": table(slide, c, [
      ["Research foundation", "Application need", "Design response"],
      ["Reasoning and tool use", "Saved intent and access state", "Owned agents, guidance and readiness checks"],
      ["Environment interaction", "Human input at blocked steps", "Secure login, takeover and visible status"],
      ["Repeated execution", "Durable operational state", "Reviewed schedules, occurrences and receipts"],
    ], [324, 348, 480], { height: 300, size: 17, headerHeight: 54 }); break;
    case "solution": processFlow(slide, c, [
      { heading: "Describe", body: "Request an outcome using saved agent guidance." },
      { heading: "Clarify", body: "Resolve missing details and check account readiness." },
      { heading: "Execute", body: "Route to tools or choose a suitable browser method." },
      { heading: "Review", body: "Inspect the result or deliberately save a routine." },
    ], "The person controls account access and reviews recurring assignments."); break;
    case "dataset": table(slide, c, [
      ["Data category", "Examples", "Purpose"],
      ["Operational records", "Users, agents, messages, preferences", "Persistent application state for each owner"],
      ["Execution records", "Routines, occurrences, receipts, profiles", "Scheduling and outcome inspection"],
      ["Authored fixtures", "Requests, mock replies, local pages", "Controlled regression and failure checks"],
    ], [290, 460, 402], { height: 290, size: 17, headerHeight: 54 });
      text(slide, "Data boundary", "No training split or fine-tuning run. Record counts vary with application use.", 64, 585, 1152, 27, { size: 14.5, color: c.muted }); break;
    case "methodology": processFlow(slide, c, [
      { heading: "Define", body: "Map tasks, permissions and intervention points." },
      { heading: "Model", body: "Design owned records and state transitions." },
      { heading: "Integrate", body: "Connect the model, apps, browser and scheduler." },
      { heading: "Verify", body: "Exercise normal flows, failures and recovery." },
    ], "Runtime: load context, check readiness, act, validate evidence and persist the outcome."); break;
    case "architecture": architecture(slide, c); break;
    case "agent-workspace": {
      const areas = [["General", "Explicit Save with draft protection and concurrent-edit recovery."], ["Chat", "Starters, guided choices, structured replies and cancellation."], ["Tools", "Selected capabilities plus separate account authorization."], ["Schedule / History", "Reviewed routines and visible manual or scheduled run records."]];
      areas.forEach(([heading, body], n) => panel(slide, c, { x: 64 + n * 294, y: 278, w: 270, h: 228, heading, body, size: 17 }));
      text(slide, "Seven integrations", "Gmail, Slack, Google Calendar, Notion, GitHub, Google Docs and Reddit", 64, 543, 1152, 45, { size: 18, color: c.text }); break;
    }
    case "browser-system": {
      panel(slide, c, { x: 64, y: 280, w: 548, h: 300, heading: "Route or choose a method", body: "Act automatically\nLocal Playwright on the app host\nCloud Steel via Playwright / CDP\n\nPrivate profiles support session reuse.", size: 18 });
      text(slide, "Browser human control heading", "Human handoffs", 660, 282, 556, 40, { size: 23, family: font.title, color: c.text });
      text(slide, "Browser human control", "Secure login and supported image CAPTCHA accept user input.\n\nOTP and other verification use takeover.\n\nStatus, navigation, reconnect and Stop expose control.", 660, 343, 556, 230, { size: 18, color: c.muted });
      break;
    }
    case "routine-system": processFlow(slide, c, [
      { heading: "Review", body: "Check the goal, tools and browser settings." },
      { heading: "Save", body: "Create or update deliberately. Browser routines save inactive." },
      { heading: "Schedule", body: "Set timezone and recurrence. Activate future runs." },
      { heading: "Inspect", body: "Review manual or scheduled occurrences and receipts." },
    ], "Run now authorizes one occurrence without changing the schedule or active state."); break;
    case "reliability": columns(slide, c, [
      { heading: "Before action", body: "Check ownership and readiness. Reserve the occurrence and retain the saved assignment." },
      { heading: "During action", body: "Use task fences, claim-before-action, cancellation and browser cleanup." },
      { heading: "After action", body: "Validate receipts and record the result. Inspect uncertain external actions before a new attempt." },
    ]); break;
    case "evaluation": columns(slide, c, [
      { heading: "Contracts", body: "Check intent, validation, schedules and outcome receipts using controlled inputs." },
      { heading: "Integration", body: "Exercise owned APIs, persistence, browser state and the occurrence lifecycle." },
      { heading: "Future study", body: "Define fixed tasks and reset conditions. Measure success, latency, cost and interventions." },
    ]); break;
    case "results": {
      [["234", "selected tests", c.text], ["233", "passed", c.accent], ["1", "failed", palette.clay]].forEach(([value, label, ink], n) => {
        const x = 64 + n * 392;
        text(slide, `Regression metric ${label}`, value, x, 280, 360, 110, { family: font.title, size: 61, color: ink });
        text(slide, `Regression label ${label}`, label, x, 396, 360, 34, { size: 20, color: c.text });
        line(slide, `Regression divider ${label}`, x, 447, 360, c.line);
      });
      text(slide, "Results test scope", "14-file selected regression set. Controlled fixtures. 0 skipped.", 64, 472, 1152, 32, { size: 17, color: c.muted });
      text(slide, "Results failure disclosure", "One chat-history dispatch fixture fails. This result does not measure live task success.", 64, 521, 1152, 53, { size: 19, color: c.text });
      break;
    }
    case "comparison": table(slide, c, [
      ["Dimension", "ReAct / Toolformer", "WebArena", "AutoGen", "Aevlo"],
      ["Primary scope", "Reasoning and tool-use methods", "Browser-task benchmark", "Agent conversations", "Personal-agent application"],
      ["Role here", "Conceptual foundations", "Evaluation reference", "Framework reference", "Implemented prototype"],
      ["Focus", "Model / method behavior", "Reproducible tasks", "Agent collaboration", "Access, browser, routines, history"],
    ], [170, 276, 210, 212, 284], { height: 312, size: 16, headerHeight: 62 }); break;
    case "conclusion": columns(slide, c, [
      { heading: "Implemented", body: "A persistent personal-agent workspace connects authorized execution to reviewed recurring work and visible outcomes." },
      { heading: "Evaluate next", body: "Use a fixed live task set to measure success, latency, cost and human interventions." },
      { heading: "Extend carefully", body: "Complete hosting and Inngest registration. Explore a paired local runner, marketplace and page monitoring." },
    ]); break;
    case "references-1": case "references-2": references(slide, c, datum); break;
    default: throw new Error(`Unhandled academic slide ${datum.id}`);
  }
  if (index !== 0) {
    text(slide, "Slide takeaway", datum.takeaway, 64, 626, 1152, 31, { size: 15.5, color: c.text });
  }
  const owner = index < 6 ? "Parmeet Singh, 2315800059, slides 1–6" : index < 12 ? "Sujal Singh, 2315800083, slides 7–12" : index < 18 ? "Garvit Kedia, 2315800029, slides 13–18" : "Shared reference preparation";
  const notesSources = [...datum.sources.map(s => `${s.label}${s.url ? ` — ${s.url}` : s.path ? ` — ${s.path}` : ""}. ${s.detail}`), ...(datum.references ?? []).map(r => `[${r.number}] ${r.text} ${r.url}`)];
  if (!notesSources.length && ["literature", "gap", "comparison"].includes(datum.id)) {
    for (const ref of [...content[18].references, ...content[19].references].filter(r => r.number <= 4)) notesSources.push(`[${ref.number}] ${ref.text} ${ref.url}`);
  }
  slide.speakerNotes.text = makeSpeakerNotesParagraphs({
    cues: [...datum.notes, `Presentation/defense preparation ownership: ${owner}. This does not assign historical implementation contributions.`,
      "Visual review restriction: no screenshots, rendering, image viewing or image recognition were used. Native objects were checked through layout geometry and OOXML structure."],
    sources: notesSources.length ? notesSources : ["Shared academic content in components/presentation/deck-content.ts"],
  });
  const navY = 668;
  if (index > 0) text(slide, "Navigation: previous", "Previous", 922, navY, 90, 22, { size: 10.5, color: c.muted });
  if (index > 0) text(slide, "Navigation: overview", "Overview", 1026, navY, 88, 22, { size: 10.5, color: c.muted });
  if (index < 19) text(slide, "Navigation: next", "Next", 1140, navY, 76, 22, { size: 10.5, color: c.text, align: "right" });
  const layoutBlob = await slide.export({ format: "layout", detail: "full" });
  await writeFile(path.join(privateDir, `slide-${String(index + 1).padStart(2, "0")}.layout.json`), await layoutBlob.text());
}

await (await PresentationFile.exportPptx(presentation)).save(candidate);
const styled = spawnSync(python, [path.join(root, "scripts/style-academic-pptx.py"), candidate,
  "--output", candidate, "--report", path.join(privateDir, "orange-style.json")], {
  shell: false, encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024,
});
if (styled.status !== 0) throw new Error(styled.error?.message || styled.stderr || styled.stdout || "Orange slide styling failed");
// The checker needs the exact final content as its evidence, rather than a stale outline.
await writeFile(path.join(privateDir, "content.json"), JSON.stringify({ slides: content, team }, null, 2));
if (process.argv.includes("--candidate-only")) {
  console.log(JSON.stringify({ candidate, privateDir, slides: 20, contentReady: true }, null, 2));
  process.exit(0);
}
const patched = spawnSync(python, [path.join(root, "scripts/validate-academic-pptx.py"), candidate, "--patch", "--content", path.join(privateDir, "content.json")], {
  shell: false, encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024,
});
if (patched.status !== 0) throw new Error(patched.error?.message || patched.stderr || patched.stdout || "Native package checks failed");
await writeFile(path.join(privateDir, "native-checks.json"), patched.stdout);

// The bundled wrapper accepts typography references only as PPTX/PDF. The
// existing source is an HTML/React deck with the project's real TTF assets.
// Preserve those source families and run the same substantive native gates
// directly, rather than fabricating a quote or letting the output approve itself.
function nativeGate(filename, args = []) {
  const result = spawnSync(python, [`${skill}/container_tools/${filename}`, candidate, ...args], {
    shell: false, encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(`${filename}: ${result.error?.message || result.stderr || result.stdout}`);
  const report = JSON.parse(result.stdout);
  return report;
}
const packageIntegrity = nativeGate("inspect_presentation_package_integrity.py");
const nativeTableArithmetic = nativeGate("native_table_arithmetic_gate.py", ["--fail-on-findings"]);
const nativeChartTitles = nativeGate("native_chart_title_gate.py");
const presentationLayout = nativeGate("inspect_presentation_layout_geometry.py", [
  "--fail-on-findings", "--expected-slide-count", "20", "--max-slide-count", "20",
  "--expected-slide-size-emu", "12192000,6858000", "--cover-role", "cover", "--cover-word-limit", "110",
  "--check-subtitle-rules", "--validate-heading-punctuation", "--require-semantic-heading-punctuation", "--validate-bullet-geometry",
  ...[font.body, font.title, font.label].flatMap(f => ["--approved-font-family", f]),
  ...[5, 6, 8, 17].flatMap(n => ["--require-native-table-slide", String(n)]),
]);
if (presentationLayout.warning_count !== 0) throw new Error(`Unresolved native layout warnings: ${JSON.stringify(presentationLayout.warnings)}`);
const bytes = await readFile(candidate), finalSha256 = createHash("sha256").update(bytes).digest("hex");
const { FileBlob } = await import(pathToFileURL(`${runtimeModules}/@oai/artifact-tool/dist/artifact_tool.mjs`).href);
const imported = await PresentationFile.importPptx(await FileBlob.load(candidate));
if (imported.slides.items.length !== 20 || createHash("sha256").update(await readFile(candidate)).digest("hex") !== finalSha256) {
  throw new Error("Exact-candidate Artifact Tool import failed or altered the candidate");
}
const fontSourceFiles = ["app/fonts.ts", "fonts/Manrope.ttf", "fonts/BricolageGrotesque.ttf", "fonts/IBMPlexMono-Regular.ttf"];
const typographySource = await Promise.all(fontSourceFiles.map(async relativePath => ({ path: relativePath,
  sha256: createHash("sha256").update(await readFile(path.join(root, relativePath))).digest("hex") })));
const receipt = { schemaVersion: "aevlo-presentation-finalization.v1", finalSha256, byteCount: bytes.length,
  packageIntegrity, presentationLayout, nativeTableArithmetic, nativeChartTitles, nativeChecks: JSON.parse(patched.stdout),
  firstPartyImport: { performed: true, passed: true, slides: imported.slides.items.length, sha256: finalSha256 },
  fontSelection: { approvedFamilies: [font.body, font.title, font.label], typographySource,
    reason: "Preserved existing HTML/React presentation typography and original project font assets. The generic finalizer wrapper supports only PPTX/PDF reference types, so its equivalent package/layout gates ran directly with explicit approved source families. No user font quote or generated reference was invented." },
  imageReview: { performed: false, reason: "User prohibited image captures, rendering, viewing and recognition. Validation uses native objects, XML and geometry only." },
};
if (await lstat(finalPath).then(() => true).catch(error => { if (error.code === "ENOENT") return false; throw error; })) {
  throw new Error("Final presentation already exists; preserve it and export a separate revision.");
}
const stage = path.join(outputDir, `.${path.basename(finalPath)}.${randomUUID()}.validated`);
await copyFile(candidate, stage, fsConstants.COPYFILE_EXCL);
await link(stage, finalPath);
await unlink(stage);
if (createHash("sha256").update(await readFile(finalPath)).digest("hex") !== finalSha256) throw new Error("Final output hash changed");
await writeFile(path.join(privateDir, "validation.json"), JSON.stringify(receipt, null, 2));
console.log(JSON.stringify({ file: finalPath, candidate, privateDir, slides: 20, nativeEditable: true,
  imageReviewPerformed: false, finalSha256: receipt.finalSha256 }, null, 2));
