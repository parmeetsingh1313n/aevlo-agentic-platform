import assert from "node:assert/strict";
import { loadModule } from "./load-ts-module.mjs";

const { applyMemoryAction, memoryRequest, queueSuggestions, readMemoryData } = loadModule("lib/agent-memory-profile.ts");

export function memoryEndpoint(agentId) {
  const now = new Date().toISOString();
  let revision = 0, conflict = false, recap = { head: 42, text: "Compared two sources." };
  let data = queueSuggestions(readMemoryData(null), 42, [
    { text: "I prefer high-level summaries.", category: "preference" },
    { text: "I prefer primary sources.", category: "preference" },
    { text: "My goal is to publish a review.", category: "goal" },
  ], now);
  return {
    read: () => data,
    conflict: (otherEdit = {}) => { conflict = otherEdit; },
    handle: async route => {
      const request = route.request();
      if (request.method() === "PATCH") {
        const parsed = memoryRequest.parse(request.postDataJSON());
        assert.equal(parsed.agentId, agentId);
        assert.equal(parsed.revision, revision);
        revision++;
        if (conflict) {
          if (conflict.recap) recap = conflict.recap;
          if (conflict.text) data = applyMemoryAction(data, { ...parsed, text: conflict.text }, 42, now);
          if (conflict.deleted) data = applyMemoryAction(data, { action: "delete", id: parsed.id }, 42, now);
          conflict = false;
          return route.fulfill({ status: 409, json: { error: "Memory changed while you were editing." } });
        }
        if (parsed.action === "recap") recap = { head: parsed.head, text: parsed.text };
        data = applyMemoryAction(data, parsed, 42, now);
      } else {
        assert.equal(request.method(), "GET");
        assert.equal(new URL(request.url()).searchParams.get("agentId"), agentId);
      }
      const { items, enabled, historyEnabled, suggestionsEnabled } = data;
      return route.fulfill({ json: { items, enabled, historyEnabled, suggestionsEnabled, revision, recap, updating: false, context: "Most recent browser session\nReviewed public figures." } });
    },
  };
}

export async function exerciseMemory(page, endpoint) {
  const button = (root, name) => root.getByRole("button", { name, exact: true });
  const trigger = button(page, "Memory Manager");
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Memory Manager" });
  await dialog.getByText("No saved memories yet").waitFor();
  assert.equal(await page.locator('button[aria-label="Memory Manager"]').getAttribute("data-review"), "true");
  const tab = name => dialog.getByRole("navigation").getByRole("button", { name });
  const alert = dialog.getByRole("alert");
  const refreshConflict = async () => {
    await button(alert, "Refresh").click();
    await alert.waitFor({ state: "hidden" });
  };
  await tab(/^Review/).click();
  await button(dialog, "Approve").first().click();
  await dialog.getByText("Memory saved.").waitFor();
  await button(dialog, "Edit memory").first().click();
  await dialog.getByRole("combobox", { name: "Replace an older memory" }).selectOption({ index: 1 });
  await button(dialog, "Replace and approve").click();
  await dialog.getByText("Memory saved.").waitFor();
  await button(dialog, "Dismiss suggestion").click();
  await dialog.getByText("Nothing to review").waitFor();
  assert.equal(await page.locator('button[aria-label="Memory Manager"]').getAttribute("data-review"), "false");
  await tab(/^Saved/).click();
  await button(dialog, "Add memory").click();
  await dialog.getByLabel("Memory text").fill("Use tables for comparisons.");
  await dialog.getByLabel("Pin for every chat").check();
  await button(dialog, "Save memory").click();
  await dialog.locator("li").getByText("Use tables for comparisons.").waitFor();
  assert.equal(await dialog.getByRole("listitem").count(), 2);
  await button(dialog, "Unpin memory").click();
  await dialog.getByText("Memory unpinned.").waitFor();
  const search = dialog.getByLabel("Search memories");
  await search.fill("comparisons");
  assert.equal(await dialog.getByRole("listitem").count(), 1);
  await button(dialog, "Edit memory").click();
  await dialog.getByLabel("Memory text").fill("I prefer a short summary with a table.");
  endpoint.conflict({ text: "I prefer a detailed comparison." });
  await button(dialog, "Save memory").click();
  await refreshConflict();
  await dialog.getByText("I prefer a detailed comparison.", { exact: true }).waitFor();
  await button(dialog, "Continue editing").click();
  assert.equal(await dialog.getByLabel("Memory text").inputValue(), "I prefer a short summary with a table.");
  await button(dialog, "Save memory").click();
  await dialog.locator("li").getByText("I prefer a short summary with a table.").waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.querySelector("ul").scrollWidth <= el.querySelector("ul").clientWidth + 1));
  if (process.env.AEVLO_MEMORY_UI_CAPTURE === String(page.viewportSize().width)) {
    await dialog.screenshot({ path: "build/mm-" + page.viewportSize().width + ".png", animations: "disabled" });
  }
  await button(dialog, "Delete memory").first().click();
  const type = name => dialog.getByRole("radio", { name, exact: true });
  assert.ok(await type("Delete memory only").isChecked());
  await type("Forget everywhere").check();
  const aliases = dialog.getByLabel("Other wording");
  await aliases.fill("Concise report");
  await button(dialog, "Cancel").click();
  assert.equal(await dialog.getByRole("listitem").count(), 2);
  await button(dialog, "Delete memory").first().click();
  assert.ok(await type("Delete memory only").isChecked());
  await button(dialog, "Delete memory only").click();
  await dialog.getByText("Removed.").waitFor();
  assert.equal(endpoint.read().exclusions, undefined);
  assert.equal(await dialog.getByRole("listitem").count(), 1);
  await button(dialog, "Edit memory").click();
  await dialog.getByLabel("Memory text").fill("Keep this unsaved draft.");
  endpoint.conflict({ deleted: true });
  await button(dialog, "Save memory").click();
  await refreshConflict();
  await dialog.getByText("Keep this unsaved draft.", { exact: true }).waitFor();
  assert.equal(await button(dialog, "Continue editing").count(), 0);
  await button(dialog, "Discard draft").click();
  await dialog.getByText("No saved memories yet").waitFor();
  await button(dialog, "Add memory").click();
  await dialog.getByLabel("Memory text").fill("Mujhe Hindi mein jawab dena.");
  await button(dialog, "Save memory").click();
  await dialog.locator("li").getByText("Mujhe Hindi mein jawab dena.").waitFor();
  await button(dialog, "Delete memory").click();
  await type("Forget everywhere").check();
  assert.equal(await aliases.inputValue(), "");
  await aliases.fill("Hindustani\nDevanagari");
  await dialog.getByText("hindi", { exact: true }).waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button(dialog, "Forget everywhere").click();
  await dialog.getByText("Memory removed. Matching details are excluded from future chat context.").waitFor();
  assert.equal(endpoint.read().exclusions.rules.length, 3);
  assert.equal(endpoint.read().items.length, 0);
  assert.doesNotMatch(JSON.stringify(endpoint.read()), /hindi|hindustani|devanagari/i);
  await button(dialog, "Add memory").click();
  await dialog.getByLabel("Memory text").fill("I prefer tables.");
  await button(dialog, "Save memory").click();
  await dialog.locator("li").getByText("I prefer tables.").waitFor();
  await tab("Chat context").click();
  await button(dialog, "Edit recap").click();
  await dialog.getByLabel("Recap text").fill("Compared three sources.");
  endpoint.conflict({ recap: { head: 42, text: "Compared one source." } });
  await button(dialog, "Save recap").click();
  await refreshConflict();
  await dialog.getByText("Compared one source.", { exact: true }).waitFor();
  await button(dialog, "Continue editing").click();
  assert.equal(await dialog.getByLabel("Recap text").inputValue(), "Compared three sources.");
  await button(dialog, "Save recap").click();
  await dialog.locator("blockquote").getByText("Compared three sources.").waitFor();
  await button(dialog, "Edit recap").click();
  await dialog.getByLabel("Recap text").fill("Draft from a different conversation.");
  endpoint.conflict({ recap: { head: 43, text: "New conversation recap." } });
  await button(dialog, "Save recap").click();
  await refreshConflict();
  await dialog.getByText("Draft from a different conversation.", { exact: true }).waitFor();
  assert.equal(await button(dialog, "Continue editing").count(), 0);
  await button(dialog, "Discard draft").click();
  await dialog.locator("blockquote").getByText("New conversation recap.").waitFor();
  await tab("Settings").click();
  const enabled = dialog.getByRole("switch", { name: "Use saved memories" });
  endpoint.conflict();
  await enabled.click();
  await refreshConflict();
  assert.equal(await enabled.getAttribute("aria-checked"), "true");
  await enabled.click();
  await dialog.getByText("Use saved memories off").waitFor();
  await button(dialog, "Clear all").click();
  await button(dialog, "Clear all").click();
  await dialog.getByText("Removed.").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await trigger.click();
  await dialog.getByText("No saved memories yet").waitFor();
  await dialog.getByText(/Saved memories are paused/).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /short summary with a table|publish a review|hindustani|devanagari/i);
}
