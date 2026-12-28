import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { liveBrowserMessages, browserTimeline } = loadModule("lib/browser-conversation.ts");
const at = second => new Date(Date.UTC(2026, 11, 27, 10, 0, second)).toISOString();
const target = { provider: "steel", sessionId: "one" };
const session = { ...target, startedAt: at(2) };
const turn = (id, extra = {}) => ({ id, role: id % 2 ? "user" : "assistant", text: "message " + id, createdAt: at(id), ...extra });
const ids = list => Array.from(list, message => message.id);

test("live chat keeps commands, launch and its answers separate from other active windows and tools", () => {
  const turns = [
    turn(1, { executionContext: { mode: "automatic" } }), turn(2, { routineCapture: { provider: "steel" } }),
    turn(3, { executionContext: { mode: "automatic", workflow: "tools" } }), turn(4),
    turn(5, { executionContext: { mode: "automatic", connectedTools: ["gmail"] } }), turn(6),
    turn(7, { browserTarget: target }), turn(8),
    turn(9, { browserTarget: { ...target, sessionId: "two" } }), turn(10),
    turn(11, { executionContext: { mode: "automatic" } }), turn(12, { browserLogin: { provider: "playwright", sessionId: "local-1" } }),
    turn(13, { createdAt: undefined }),
  ];
  assert.deepEqual(ids(liveBrowserMessages(turns, session)), [1, 2, 7, 8]);
  assert.deepEqual(ids(liveBrowserMessages(turns, session, 13)), [1, 2, 7, 8, 13]);
  assert.deepEqual(ids(liveBrowserMessages(turns, { ...session, provider: "playwright", sessionId: "local-1" })), [11, 12]);
});

test("an older chat is not mistaken for a browser launch, and summary folds only that browser's commands", () => {
  const messages = [turn(1), turn(2), turn(3, { browserTarget: target }), turn(4), turn(5), turn(6)];
  assert.deepEqual(ids(liveBrowserMessages(messages, { ...session, startedAt: at(3) })), [3, 4]);
  const { cards, folded } = browserTimeline(messages, [{ ...target, closedAt: at(4) }]);
  assert.deepEqual([...folded], [3, 4]);
  assert.deepEqual(ids(cards.get(4)[0].turns), [3, 4]);
});
