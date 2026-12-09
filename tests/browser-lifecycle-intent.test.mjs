import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { explicitBrowserCloseRequest, explicitBrowserCloseFollowup } = loadModule("lib/browser-lifecycle-intent.ts");

function expectIntent(text, expected) {
  const intent = explicitBrowserCloseRequest(text);
  assert.deepEqual(intent === null ? null : { ...intent }, expected, text);
}

test("standalone browser and session close commands identify the selected session without choosing a provider", () => {
  for (const text of [
    "Stop the browser now", "Close the browser.", "Shut down the current browser immediately!",
    "End the selected browser session", "Release the current session", "Stop this browser",
    "Close my browser now", "Close browser", "End the session.", "  STOP THE BROWSER NOW.  ",
  ]) expectIntent(text, {});
});

test("polite action requests remain explicit browser close commands", () => {
  for (const text of [
    "Please close the browser now.", "Can you stop the current browser now?",
    "Can you please close the selected browser session immediately?",
    "Could you shut down the browser?", "Would you please release the browser session?",
    "Please, close the browser.", "Close the browser, please.",
    "Can you close the browser now, please?", "Please stop the browser right now.",
    "Please can you stop the browser now?", "Please, can you close the current browser?",
  ]) expectIntent(text, {});
});

test("explicit cloud and local provider targets are retained without a provider fallback", () => {
  for (const text of [
    "Close Steel browser", "Stop the Steel session now", "Release the cloud Steel browser session",
    "Close the current cloud browser immediately", "Please shut down the selected cloud Steel session.",
  ]) expectIntent(text, { provider: "steel" });
  for (const text of [
    "Close Playwright browser", "End the local Playwright session", "Stop the local browser now",
    "Can you release the current Playwright browser session?", "Close the selected local Playwright browser.",
  ]) expectIntent(text, { provider: "playwright" });
});

test("capability questions and explanations do not request browser closure", () => {
  for (const text of [
    "Can you close browsers?", "Are you able to close the browser?", "Do you know how to close the browser?",
    "Can you explain how to close the browser?", "How do I stop the browser now?",
    "Tell me whether you can close the browser", "What happens if I close the browser?",
    "You should be able to close the browser", "The command to use is close the browser",
    "Closing the browser ends the session.", "Is closing the browser supported?",
  ]) expectIntent(text, null);
});

test("quoted examples, code and other embedded text cannot authorize a browser close", () => {
  for (const text of [
    '"Stop the browser now"', "'Close the browser'", "“Close the browser”", "`close the browser`",
    "```text\nclose the browser\n```", "Example: close the browser", "Say: close the browser",
    "> Close the browser", "The user said 'close the browser'", "{\"command\":\"close the browser\"}",
  ]) expectIntent(text, null);
});

test("negated, conditional and deferred instructions do not close a browser immediately", () => {
  for (const text of [
    "Do not close the browser", "Don't stop the browser now", "Please don't close the browser",
    "Never release the browser session", "Do not stop the browser; keep it open",
    "If the task finishes, close the browser", "Close the browser if it is idle",
    "Close the browser after the task", "Stop the browser when you finish",
    "Close the browser later", "Close the browser tomorrow", "Close the browser in five minutes",
    "Close the browser unless it is still working", "Maybe close the browser now",
  ]) expectIntent(text, null);
});

test("compound workflows and conflicting targets remain with the ordinary planner", () => {
  for (const text of [
    "Close the browser and open another", "Stop the browser, then summarize the page",
    "Save the page and close the browser", "Close the browser; delete its profile",
    "Close the browser. Start a new session.", "Close the browser or reload it",
    "Close the local cloud browser", "Close the Steel Playwright browser",
    "Close both browsers", "Close all browser sessions", "Stop the selected browser and local browser",
  ]) expectIntent(text, null);
});

test("other stop targets and individual tabs never become session-close intent", () => {
  for (const text of [
    "Stop clicking", "Stop login", "Stop logging in", "Close the login modal", "End the task",
    "Release the profile", "Close the browser tab", "Close the current tab", "Close the login tab",
    "Close a tab in the Steel browser", "Stop the browser automation", "Stop the browser loading",
    "Close the browser window named Login", "Close the database session", "Stop", "Close it",
    "", " \n ", "Close the browser\u0000", "Close the browser\nStop clicking",
  ]) expectIntent(text, null);
});

test("an immediate browser close can be separated from an explicit report delivery request", () => {
  const requests = [
    ["Send this report to my mentor email no need of the steel browser stop that", { provider: "steel", remainingTask: "Send this report to my mentor email" }],
    ["Send this report to my mentor email and close the Steel browser", { provider: "steel", remainingTask: "Send this report to my mentor email" }],
    ["Close the Steel browser and send this report to my mentor email", { provider: "steel", remainingTask: "send this report to my mentor email" }],
    ["Please close the local Playwright browser; email this attendance report to my mentor", { provider: "playwright", remainingTask: "email this attendance report to my mentor" }],
    ["Send this attendance report through Gmail, then stop the browser now.", { remainingTask: "Send this attendance report through Gmail" }],
    ["Stop the browser now. Send this report to my mentor's email.", { remainingTask: "Send this report to my mentor's email." }],
    ["Send this report to my mentor email no need for the selected browser, stop it", { remainingTask: "Send this report to my mentor email" }],
  ];
  for (const [text, expected] of requests) {
    const actual = explicitBrowserCloseFollowup(text);
    assert.deepEqual(actual === null ? null : { ...actual }, expected, text);
    expectIntent(text, null);
  }
});

test("mixed delivery does not turn quotes, negation, deferred closure or ambiguous targets into immediate closure", () => {
  for (const text of [
    'Send this report to my mentor email and "close the Steel browser"',
    "Example: send this report to my mentor email and close the Steel browser",
    "Send this report to my mentor email and do not close the Steel browser",
    "Don't send this report to my mentor email and close the Steel browser",
    "Send this report to my mentor email and close the Steel browser after it is sent",
    "If sending succeeds, send this report to my mentor email and close the Steel browser",
    "Close the browser later and send this report to my mentor email",
    "Close the browser in five minutes and email this report to my mentor",
    "Send this report to my mentor email and stop that",
    "Send this report to my mentor email no need of that stop it",
    "Send this report to my mentor email and close the Steel Playwright browser",
    "Send this report to my mentor email and close both browsers",
    "Send this report to my mentor email and close the browser tab",
    "Close the browser and send this report to my mentor email and delete the profile",
    "Close the browser or send this report to my mentor email",
    "Close the browser and open another browser",
    "Close the browser and summarize the page",
    "Send this report to my mentor email and close the browser\nNever stop it",
    "Send this report to my mentor email and close the browser\u0000",
    "Send this report to my mentor email and close the browser. Start another browser.",
    "Send this report to my mentor email no need of the browser stop that and delete its profile",
  ]) assert.equal(explicitBrowserCloseFollowup(text), null, text);
});
