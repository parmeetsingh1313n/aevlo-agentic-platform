import assert from "node:assert/strict";
import test from "node:test";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("cloud cleanup retains its owned session registry when an agent is deleted", () => {
  const { steelBrowserSessions } = loadModule("db/schema.ts");
  assert.ok(steelBrowserSessions, "Steel sessions need separate durable ownership before browser creation.");
  const columns = getTableColumns(steelBrowserSessions);
  const config = getTableConfig(steelBrowserSessions);
  assert.equal(columns.creationKey.primary, true);
  assert.equal(columns.sessionId.isUnique, true);
  for (const name of ["userEmail", "agentId", "ownerKey", "state", "createdAt", "updatedAt"]) {
    assert.equal(columns[name].notNull, true, `${name} must survive a lost creation reply.`);
  }
  assert.equal(columns.profileId.notNull, false, "Steel may acknowledge a new profile only after creating its first session.");
  assert.equal(config.foreignKeys.length, 0, "Deleting an agent must not erase the IDs needed to close its cloud sessions.");
  const indexes = config.indexes.map(index => index.config.columns.map(column => column.name));
  assert.ok(indexes.some(names => names.join() === "state,expiresAt"));
  assert.ok(indexes.some(names => names.join() === "userEmail,agentId"));
  assert.equal(columns.cdpUrl, undefined, "Transient connection tokens must not be persisted in the ownership registry.");
  assert.equal(columns.liveViewUrl, undefined);
});
