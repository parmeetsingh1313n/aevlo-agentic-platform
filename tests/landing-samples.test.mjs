import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const { landingSamples, initialLandingDrafts } = loadModule("components/landing/landing-samples.ts");
const { initialLandingSampleState, landingSampleReducer } = loadModule("components/landing/landing-sample-state.ts");

function snapshot(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  for (const child of Object.values(value)) {
    if (child && typeof child === "object") deepFreeze(child);
  }
  return Object.freeze(value);
}

test("the shared catalog provides only morning and weekly examples with usable sample content", () => {
  assert.deepEqual(Object.keys(landingSamples).sort(), ["morning", "weekly"]);
  assert.equal(landingSamples.morning.name, "Morning brief");
  assert.equal(landingSamples.weekly.name, "Weekly recap");

  for (const id of ["morning", "weekly"]) {
    const sample = landingSamples[id];
    assert.equal(sample.id, id);
    for (const field of ["name", "role", "prompt", "schedule", "destination", "resultTitle"]) {
      assert.equal(typeof sample[field], "string", `${id}.${field} must be text`);
      assert.ok(sample[field].trim(), `${id}.${field} must be present`);
    }
    assert.match(sample.time, /^([01]\d|2[0-3]):[0-5]\d$/);
    assert.ok(sample.days.length > 0);
    assert.ok(sample.days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6));
    assert.ok(sample.tools.length > 0);
    assert.ok(sample.tools.every((tool) => typeof tool === "string" && tool.length > 0));
    assert.ok(sample.resultItems.length > 0);
    for (const item of sample.resultItems) {
      for (const field of ["label", "title", "detail"]) {
        assert.equal(typeof item[field], "string");
        assert.ok(item[field].trim());
      }
    }
  }
});

test("morning is selected initially and both samples start with complete, independent drafts", () => {
  assert.equal(initialLandingSampleState.sampleId, "morning");
  assert.deepEqual(Object.keys(initialLandingDrafts).sort(), ["morning", "weekly"]);
  assert.deepEqual(snapshot(initialLandingDrafts), {
    morning: {
      prompt: "Bring together my calendar, important emails, and priorities for the day.",
      time: "08:30",
      destination: "Example inbox",
      days: [0, 1, 2, 3, 4],
    },
    weekly: {
      prompt: "Summarize this week’s progress, open questions, and priorities for next week.",
      time: "16:00",
      destination: "Example Slack channel",
      days: [4],
    },
  });
  assert.deepEqual(snapshot(initialLandingSampleState.drafts), snapshot(initialLandingDrafts));
  assert.notEqual(initialLandingDrafts.morning, initialLandingDrafts.weekly);
  assert.notEqual(initialLandingDrafts.morning.days, initialLandingDrafts.weekly.days);

  for (const id of ["morning", "weekly"]) {
    const sample = landingSamples[id];
    const draft = initialLandingDrafts[id];
    assert.deepEqual(snapshot(draft), {
      prompt: sample.prompt,
      time: sample.time,
      destination: sample.destination,
      days: Array.from(sample.days),
    });
    assert.notEqual(draft.days, sample.days, "editable days must not alias catalog days");
  }
});

test("selecting another sample changes only the selection, not its stored drafts", () => {
  const previous = deepFreeze(snapshot(initialLandingSampleState));
  const next = landingSampleReducer(previous, { type: "select", id: "weekly" });

  assert.equal(next.sampleId, "weekly");
  assert.notEqual(next, previous);
  assert.equal(next.drafts, previous.drafts);
  assert.equal(previous.sampleId, "morning");
});

test("partial updates merge into the selected draft without replacing other fields", () => {
  const editedPrompt = landingSampleReducer(initialLandingSampleState, {
    type: "update-draft",
    partial: { prompt: "Focus on the launch." },
  });
  const editedTime = landingSampleReducer(editedPrompt, {
    type: "update-draft",
    partial: { time: "07:45" },
  });

  assert.equal(editedTime.sampleId, "morning");
  assert.deepEqual(snapshot(editedTime.drafts.morning), {
    prompt: "Focus on the launch.",
    time: "07:45",
    destination: "Example inbox",
    days: [0, 1, 2, 3, 4],
  });
  assert.equal(editedPrompt.drafts.morning.time, "08:30");
  assert.equal(editedTime.drafts.weekly, initialLandingSampleState.drafts.weekly);
});

test("updating either sample leaves the other sample's draft untouched", () => {
  for (const [id, otherId] of [["morning", "weekly"], ["weekly", "morning"]]) {
    const selected = landingSampleReducer(initialLandingSampleState, { type: "select", id });
    const otherBefore = snapshot(selected.drafts[otherId]);
    const next = landingSampleReducer(selected, {
      type: "update-draft",
      partial: { destination: "My example destination", days: [1, 3] },
    });

    assert.equal(next.sampleId, id);
    assert.equal(next.drafts[id].destination, "My example destination");
    assert.deepEqual(Array.from(next.drafts[id].days), [1, 3]);
    assert.equal(next.drafts[otherId], selected.drafts[otherId]);
    assert.deepEqual(snapshot(next.drafts[otherId]), otherBefore);
  }
});

test("switching away and back restores each sample's exact prompt, time, destination and days", () => {
  const morning = {
    prompt: "Keep only urgent threads.\nInclude my calendar.",
    time: "06:15",
    destination: "Example morning inbox",
    days: [0, 2, 4],
  };
  const weekly = {
    prompt: "  Summarize decisions and open questions.  ",
    time: "18:45",
    destination: "Example recap channel",
    days: [3, 5],
  };
  let state = landingSampleReducer(initialLandingSampleState, { type: "update-draft", partial: morning });
  state = landingSampleReducer(state, { type: "select", id: "weekly" });
  state = landingSampleReducer(state, { type: "update-draft", partial: weekly });
  state = landingSampleReducer(state, { type: "select", id: "morning" });
  assert.deepEqual(snapshot(state.drafts.morning), morning);
  state = landingSampleReducer(state, { type: "select", id: "weekly" });
  assert.deepEqual(snapshot(state.drafts.weekly), weekly);
  assert.deepEqual(snapshot(state.drafts.morning), morning);
});

test("updating a draft does not mutate previous state, catalog defaults or the action", () => {
  const previous = deepFreeze(snapshot(initialLandingSampleState));
  const previousSnapshot = snapshot(previous);
  const defaultsSnapshot = snapshot(initialLandingDrafts);
  const catalogSnapshot = snapshot(landingSamples);
  const action = deepFreeze({
    type: "update-draft",
    partial: { prompt: "An edited prompt", days: [1, 4, 6] },
  });
  const next = landingSampleReducer(previous, action);

  assert.notEqual(next, previous);
  assert.notEqual(next.drafts, previous.drafts);
  assert.notEqual(next.drafts.morning, previous.drafts.morning);
  assert.notEqual(next.drafts.morning.days, previous.drafts.morning.days);
  assert.notEqual(next.drafts.morning.days, action.partial.days);
  assert.deepEqual(snapshot(previous), previousSnapshot);
  assert.deepEqual(snapshot(initialLandingDrafts), defaultsSnapshot);
  assert.deepEqual(snapshot(landingSamples), catalogSnapshot);
  assert.deepEqual(snapshot(next.drafts.morning.days), [1, 4, 6]);
  assert.deepEqual(snapshot(action.partial), { prompt: "An edited prompt", days: [1, 4, 6] });
});

test("mutating a supplied days array later cannot change the stored draft", () => {
  const days = [2, 4];
  const next = landingSampleReducer(initialLandingSampleState, {
    type: "update-draft",
    partial: { days },
  });
  days.push(6);

  assert.deepEqual(Array.from(next.drafts.morning.days), [2, 4]);
  assert.deepEqual(Array.from(initialLandingSampleState.drafts.morning.days), [0, 1, 2, 3, 4]);
});

test("empty draft fields remain exact edits rather than falling back to defaults", () => {
  const next = landingSampleReducer(initialLandingSampleState, {
    type: "update-draft",
    partial: { prompt: "", time: "", destination: "", days: [] },
  });
  const selectedWeekly = landingSampleReducer(next, { type: "select", id: "weekly" });
  const restored = landingSampleReducer(selectedWeekly, { type: "select", id: "morning" });

  assert.deepEqual(snapshot(restored.drafts.morning), { prompt: "", time: "", destination: "", days: [] });
});

test("reselecting the current sample is a no-op before and after edits", () => {
  assert.equal(
    landingSampleReducer(initialLandingSampleState, { type: "select", id: "morning" }),
    initialLandingSampleState,
  );

  for (const id of ["morning", "weekly"]) {
    let previous = landingSampleReducer(initialLandingSampleState, { type: "select", id });
    previous = landingSampleReducer(previous, {
      type: "update-draft",
      partial: { prompt: "Keep this edit", time: "12:05", destination: "Example inbox", days: [6] },
    });
    const next = landingSampleReducer(previous, { type: "select", id });

    assert.equal(next, previous);
    assert.equal(next.drafts, previous.drafts);
    assert.equal(next.drafts[id], previous.drafts[id]);
  }
});
