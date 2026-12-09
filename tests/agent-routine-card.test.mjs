import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { SessionProvider } from "next-auth/react";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { AgentRoutineCard } = loadModule("components/custom/agent-space/agent-routine-card.tsx");
const { AgentResponseView } = loadModule("components/custom/agent-space/agent-response-view.tsx");
const { ToolSuggestionCard } = loadModule("components/custom/agent-space/tool-suggestion-card.tsx");
const { RoutineList } = loadModule("components/custom/agent-space/schedule-tab.tsx");
const routine = {
  id: "routine-fixture", name: "Morning launch brief", goal: "Review the launch plan before the team starts work.",
  instructions: "Read the project notes.\nSummarize risks and next steps.",
  schedule: { frequency: "weekly", startDate: "2026-11-30", time: "09:00", timezone: "Asia/Kolkata", days: [1, 5], monthDay: null },
  tools: [{ slug: "gmail", name: "Untrusted model name", description: "Untrusted model description", reason: "Read launch updates from your inbox." }],
};
const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch: async () => {} };
const session = { user: { email: "owner@example.test" }, expires: "2035-01-01T00:00:00.000Z" };
const render = (View, props) => renderToStaticMarkup(React.createElement(SessionProvider, { session }, React.createElement(AppRouterContext.Provider, { value: router }, React.createElement(View, props))));

test("routine proposals show the full goal, instructions and schedule while clearly remaining read-only drafts", () => {
  const html = render(AgentRoutineCard, { routine });
  assert.match(html, /Morning launch brief/);
  assert.match(html, /Routine draft/);
  assert.match(html, /Review the launch plan before the team starts work\./);
  assert.match(html, /Read the project notes\.\nSummarize risks and next steps\./);
  assert.match(html, /Weekly · Monday, Friday/);
  assert.match(html, /30 November 2026/);
  assert.match(html, /dateTime="2026-11-30"/i);
  assert.match(html, /09:00/);
  assert.match(html, /Asia\/Kolkata/);
  assert.match(html, /This draft is not saved or scheduled\./);
  assert.doesNotMatch(html, /<button|<input|<textarea|<form/);
});

test("once, daily and monthly proposals expose their intended frequency", () => {
  for (const [frequency, label] of [["once", "Once"], ["daily", "Daily"], ["monthly", "Monthly · Day 28"]]) {
    const html = render(AgentRoutineCard, { routine: { ...routine, schedule: { ...routine.schedule, frequency, monthDay: frequency === "monthly" ? 28 : null } } });
    assert.ok(html.includes(label));
  }
  const weekdays = render(AgentRoutineCard, { routine: { ...routine, schedule: { ...routine.schedule, frequency: "daily" } } });
  assert.match(weekdays, /Daily · Monday, Friday/);
  const everyDay = render(AgentRoutineCard, { routine: { ...routine, schedule: { ...routine.schedule, frequency: "daily", days: [0, 1, 2, 3, 4, 5, 6] } } });
  assert.match(everyDay, /Daily · Every day/);
});

test("browser drafts show the reviewed method and limits with editable controls only for owned drafts", () => {
  const browser = { provider: "playwright", maxActions: 40, timeoutSeconds: 300 };
  const readOnly = render(AgentRoutineCard, { routine: { ...routine, browser } });
  assert.match(readOnly, /Local Playwright/);
  assert.match(readOnly, /40 planning\/actions/);
  assert.match(readOnly, /300 seconds/);
  assert.doesNotMatch(readOnly, /<input|<select/);
  const draft = render(AgentRoutineCard, { agentId: "owned-agent", routine: { ...routine, browser } });
  assert.match(draft, /Browser method/);
  assert.match(draft, /Cloud Steel/);
  assert.match(draft, /Maximum planning\/actions/);
  assert.match(draft, /type="number" min="1" max="60"/);
  assert.match(draft, /type="number" min="30" max="600"/);
  assert.match(draft, /Activate.*Run now.*authorize/);
});

test("Schedule identifies the saved browser method and its limits separately from connected tools", () => {
  const saved = { ...routine, routineId: "22222222-2222-4222-8222-222222222222", agentId: "owned-agent", version: "100", isActive: false,
    nextRunAt: null, createdAt: "2026-11-29T00:00:00.000Z", browser: { provider: "steel", maxActions: 28, timeoutSeconds: 180 } };
  const html = render(RoutineList, { routines: [saved], disabled: false, onEdit() {}, onConfirm() {} });
  assert.match(html, /Cloud Steel/);
  assert.match(html, /28 planning\/actions.*180 seconds/);
  assert.doesNotMatch(html, /Browser method.*<select/);
});

test("routine output is inert text and cannot inject model-authored markup", () => {
  const text = '<script>alert("model")</script>';
  const html = render(AgentRoutineCard, { routine: { ...routine, name: text, goal: text, instructions: text } });
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script|dangerouslySetInnerHTML/);
});

test("the response view renders narration once and tool suggestions outside the routine draft", () => {
  const html = render(AgentResponseView, { agentId: "owned-agent", response: { response: "Here is your proposed launch routine.", routine }, onSubmit: () => false });
  assert.equal(html.split("Here is your proposed launch routine.").length - 1, 1);
  assert.equal((html.match(/data-agent-routine-id=/g) ?? []).length, 1);
  assert.equal((html.match(/data-agent-tool-slug=/g) ?? []).length, 1);
  const routineEnd = html.indexOf("</section>", html.indexOf("data-agent-routine-id="));
  assert.ok(html.indexOf("data-agent-tool-slug=") > routineEnd);
});

test("the response view deduplicates required and direct suggestions by toolkit", () => {
  const html = render(AgentResponseView, { agentId: "owned-agent", response: { response: "Review the draft.", routine, suggestedTools: routine.tools }, onSubmit: () => false });
  assert.equal((html.match(/data-agent-tool-slug=/g) ?? []).length, 1);
});

test("the real chat panel displays routine and suggestion metadata inline", () => {
  const { ChatPanel } = loadModule("components/custom/agent-space/chat-panel.tsx");
  const html = render(ChatPanel, {
    agentId: "owned-agent", agent: { name: "Planner", description: "", agentImage: "https://api.dicebear.com/10.x/gaze/svg?seed=test" },
    messages: [{ id: 1, role: "assistant", text: "Review this routine draft.", routine, example: false }],
    active: true, example: false, pending: false, error: "", dirty: false, capacityReached: false, draft: "",
    onDraft() {}, onSend: () => false, onExample() {}, onRetry: () => false, onNewConversation() {},
  });
  assert.equal((html.match(/data-agent-routine-id=/g) ?? []).length, 1);
  assert.equal((html.match(/data-agent-tool-slug=/g) ?? []).length, 1);
  assert.equal(html.split("Review this routine draft.").length - 1, 1);
});

test("tool suggestions use catalog names and do not claim connection readiness before the real status loads", () => {
  const html = render(ToolSuggestionCard, { agentId: "owned-agent", tool: routine.tools[0] });
  assert.match(html, />Gmail</);
  assert.match(html, /Read and organize email/);
  assert.match(html, /Read launch updates from your inbox\./);
  assert.match(html, /Loading connection/);
  assert.doesNotMatch(html, /Untrusted model|Enabled · Connected|Authorize Gmail|Enable Gmail|Connect Gmail/);
  assert.match(html, /aria-label="Refresh Gmail connection"/);
  assert.match(html, /disabled/);
});

test("live routine proposals expose Create with checking states and saved edit proposals expose Update", () => {
  const create = render(AgentRoutineCard, { agentId: "owned-agent", routine });
  assert.match(create, /Create routine/);
  assert.match(create, /Checking saved routines and tool access/);
  assert.match(create, /disabled/);
  const update = render(AgentRoutineCard, { agentId: "owned-agent", routine: { ...routine, edit: { routineId: "22222222-2222-4222-8222-222222222222", expectedVersion: "100" } } });
  assert.match(update, /Routine update draft/);
  assert.match(update, /Update routine/);
  assert.doesNotMatch(update, /Create routine/);
});

test("saved routines expose details, local next-run preview and edit, activation and deletion controls", () => {
  const saved = { ...routine, routineId: "22222222-2222-4222-8222-222222222222", agentId: "owned-agent", version: "100", isActive: false,
    nextRunAt: "2026-11-30T03:30:00.000Z", createdAt: "2026-11-29T00:00:00.000Z" };
  const html = render(RoutineList, { routines: [saved], disabled: false, onEdit() {}, onConfirm() {} });
  assert.match(html, /data-saved-routine-id=/);
  assert.match(html, /Inactive/);
  assert.match(html, /View routine details/);
  assert.match(html, /Read the project notes/);
  assert.match(html, /Next scheduled run: 30 Nov 2026, 09:00/);
  assert.match(html, /Asia\/Kolkata/);
  assert.match(html, /aria-label="Edit Morning launch brief"/);
  assert.match(html, /aria-label="Activate Morning launch brief"/);
  assert.match(html, /aria-label="Delete Morning launch brief"/);
  assert.doesNotMatch(html, /executed|execution completed|automatically runs/i);
  const active = render(RoutineList, { routines: [{ ...saved, isActive: true }], disabled: true, onEdit() {}, onConfirm() {} });
  assert.match(active, /aria-label="Deactivate Morning launch brief"/);
  assert.match(active, /disabled/);
});

test("paused or pending chat can disable Edit without disabling routine activation and deletion", () => {
  const saved = { ...routine, routineId: "22222222-2222-4222-8222-222222222222", agentId: "owned-agent", version: "100", isActive: false,
    nextRunAt: null, createdAt: "2026-11-29T00:00:00.000Z" };
  const html = render(RoutineList, { routines: [saved], disabled: false, editDisabled: true, onEdit() {}, onConfirm() {} });
  const buttons = [...html.matchAll(/<button\b[^>]*>/g)].map(([tag]) => tag);
  assert.match(buttons.find((tag) => tag.includes('aria-label="Edit Morning launch brief"')), /\sdisabled=/);
  assert.doesNotMatch(buttons.find((tag) => tag.includes('aria-label="Activate Morning launch brief"')), /\sdisabled=/);
  assert.doesNotMatch(buttons.find((tag) => tag.includes('aria-label="Delete Morning launch brief"')), /\sdisabled=/);
});

test("the edit banner is visible above the composer and Exit edit waits for pending replies", () => {
  const { ChatPanel } = loadModule("components/custom/agent-space/chat-panel.tsx");
  const props = { agentId: "owned-agent", agent: { name: "Planner", description: "", agentImage: "https://api.dicebear.com/10.x/gaze/svg?seed=test" },
    messages: [], active: true, example: false, pending: false, error: "", dirty: false, capacityReached: false, draft: "",
    editRoutineId: "22222222-2222-4222-8222-222222222222", onExitRoutineEdit() {}, onDraft() {}, onSend: () => false,
    onExample() {}, onRetry: () => false, onNewConversation() {} };
  const html = render(ChatPanel, props);
  assert.match(html, /Editing a saved routine/);
  assert.match(html, />Exit edit</);
  assert.ok(html.indexOf("Editing a saved routine") < html.indexOf('aria-label="Agent conversation"'));
  assert.doesNotMatch(html, /22222222-2222-4222-8222-222222222222/);
  const pending = render(ChatPanel, { ...props, pending: true });
  assert.match(pending, /<button\b[^>]*\sdisabled=[^>]*>Exit edit<\/button>/);
  const separate = render(ChatPanel, { ...props, editRoutineId: undefined });
  assert.doesNotMatch(separate, /Editing a saved routine|Exit edit/);
});
