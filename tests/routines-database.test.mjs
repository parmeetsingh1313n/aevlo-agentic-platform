import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { eq, getTableColumns, getTableName, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("routine persistence enforces owner scope, replay safety, optimistic conflicts and exact deletion in a rolled-back transaction", {
  skip: process.env.AEVLO_ROUTINE_DATABASE_TEST !== "1" && "Set AEVLO_ROUTINE_DATABASE_TEST=1 to verify the configured database.",
}, async (t) => {
  const { default: nextEnvironment } = await import("@next/env"); nextEnvironment.loadEnvConfig(process.cwd(), true);
  assert.ok(process.env.DATABASE_URL, "Configure the database before running this check.");
  const { db, routines, agentConfig, users } = loadModule("db/index.ts");
  const { createRoutineForUser, getRoutineForUser, listRoutinesForUser, updateRoutineForUser, deleteRoutineForUser } = loadModule("db/routines.ts");
  const { RoutineError } = loadModule("lib/agent-routines-validation.ts");
  t.after(() => db.$client.end());
  const fixtureId = randomUUID(); const email = `routine-${fixtureId}@example.invalid`; const foreignEmail = `routine-other-${fixtureId}@example.invalid`;
  const agentId = randomUUID(); const foreignAgentId = randomUUID(); const routineId = randomUUID(); const secondId = randomUUID();
  const input = { agentId, routineId, name: "Fixture routine", goal: "Review supplied fixture content", instructions: "Prepare a fixture summary.",
    schedule: { frequency: "weekly", startDate: "2030-12-01", time: "09:30", timezone: "Asia/Kolkata", days: [1], monthDay: null }, tools: [] };
  const nextRunAt = new Date("2030-12-02T04:00:00Z"); const rollback = new Error("Rollback only routine verification fixtures.");
  await assert.rejects(db.transaction(async (transaction) => {
    await transaction.insert(users).values([{ email }, { email: foreignEmail }]);
    await transaction.insert(agentConfig).values([{ agentId, name: "Routine fixture", agentImage: "fixture", userEmail: email },
      { agentId: foreignAgentId, name: "Foreign fixture", agentImage: "fixture", userEmail: foreignEmail }]);
    const created = await createRoutineForUser({ ...input, userEmail: foreignEmail, isActive: true, createdAt: new Date("1900-01-01") }, email, nextRunAt, transaction);
    assert.equal(created.created, true); assert.equal(created.routine.isActive, false); assert.equal(created.routine.nextRunAt.getTime(), nextRunAt.getTime());
    assert.match(created.routine.version, /^\d+$/); assert.ok(created.routine.createdAt.getFullYear() > 1900);
    const replay = await createRoutineForUser(input, email, new Date("2031-01-01"), transaction);
    assert.equal(replay.created, false); assert.equal(replay.routine.nextRunAt.getTime(), nextRunAt.getTime());
    await assert.rejects(createRoutineForUser({ ...input, name: "Another draft" }, email, nextRunAt, transaction), (error) => error instanceof RoutineError && error.status === 409);
    await assert.rejects(createRoutineForUser({ ...input, agentId: foreignAgentId, routineId: randomUUID() }, email, nextRunAt, transaction), (error) => error instanceof RoutineError && error.status === 404);
    assert.equal(await getRoutineForUser(foreignEmail, agentId, routineId, transaction), null);
    assert.equal(await getRoutineForUser(email, foreignAgentId, routineId, transaction), null);
    const second = await createRoutineForUser({ ...input, routineId: secondId, name: "Second routine" }, email, nextRunAt, transaction);
    assert.equal((await listRoutinesForUser(email, agentId, transaction)).length, 2);
    const update = { agentId, routineId, expectedVersion: created.routine.version, routine: { ...input, name: "Updated fixture routine", userEmail: foreignEmail } };
    // PostgreSQL xmin is shared by writes within one transaction. A released
    // savepoint gives this write a real subtransaction version while every
    // fixture still disappears when the enclosing transaction rolls back.
    const changed = await transaction.transaction((nested) => updateRoutineForUser(update, email, nextRunAt, nested));
    assert.equal(changed.name, "Updated fixture routine"); assert.equal(changed.createdAt.getTime(), created.routine.createdAt.getTime());
    assert.notEqual(changed.version, created.routine.version);
    const current = await getRoutineForUser(email, agentId, routineId, transaction); assert.equal(current.name, changed.name);
    await assert.rejects(updateRoutineForUser({ ...update, routine: { ...input, name: "Stale overwrite" } }, email, nextRunAt, transaction), (error) => error instanceof RoutineError && error.status === 409);
    const retry = await updateRoutineForUser(update, email, nextRunAt, transaction); assert.equal(retry.name, changed.name);
    const on = await transaction.transaction((nested) => updateRoutineForUser({ agentId, routineId, expectedVersion: current.version, isActive: true }, email, nextRunAt, nested));
    assert.equal(on.isActive, true);
    assert.notEqual(on.version, changed.version);
    const browser = { provider: "steel", maxActions: 28, timeoutSeconds: 180 };
    const website = await transaction.transaction((nested) => updateRoutineForUser({ agentId, routineId, expectedVersion: on.version,
      routine: { ...input, browser } }, email, nextRunAt, nested));
    assert.equal(website.isActive, false, "Adding browser authority pauses an active routine until reviewed activation.");
    const websiteOn = await transaction.transaction((nested) => updateRoutineForUser({ agentId, routineId, expectedVersion: website.version, isActive: true }, email, nextRunAt, nested));
    const edited = await transaction.transaction((nested) => updateRoutineForUser({ agentId, routineId, expectedVersion: websiteOn.version,
      routine: { ...input, browser, instructions: "Read the fixture website and return its title." } }, email, nextRunAt, nested));
    assert.equal(edited.isActive, false, "Saving changed browser instructions requires reviewed activation.");
    const editedOn = await transaction.transaction((nested) => updateRoutineForUser({ agentId, routineId, expectedVersion: edited.version, isActive: true }, email, nextRunAt, nested));
    const removed = await transaction.transaction((nested) => updateRoutineForUser({ agentId, routineId, expectedVersion: editedOn.version,
      routine: input }, email, nextRunAt, nested));
    assert.equal(removed.isActive, false, "Removing browser authority also pauses the edited workflow.");
    assert.equal(removed.browser, null);
    const removedOn = await transaction.transaction((nested) => updateRoutineForUser({ agentId, routineId, expectedVersion: removed.version, isActive: true }, email, nextRunAt, nested));
    const legacyEdited = await transaction.transaction((nested) => updateRoutineForUser({ agentId, routineId, expectedVersion: removedOn.version,
      routine: { ...input, name: "Tool-only rename" } }, email, nextRunAt, nested));
    assert.equal(legacyEdited.isActive, true, "Legacy tool-only edit behavior is retained.");
    const off = await transaction.transaction((nested) => updateRoutineForUser({ agentId, routineId, expectedVersion: legacyEdited.version, isActive: false }, email, null, nested));
    assert.equal(off.isActive, false); assert.equal(off.nextRunAt, null);
    assert.notEqual(off.version, on.version);
    await assert.rejects(deleteRoutineForUser({ agentId, routineId, expectedVersion: on.version }, email, transaction), (error) => error instanceof RoutineError && error.status === 409);
    await assert.rejects(deleteRoutineForUser({ agentId, routineId, expectedVersion: off.version }, foreignEmail, transaction), (error) => error instanceof RoutineError && error.status === 404);
    await deleteRoutineForUser({ agentId, routineId, expectedVersion: off.version }, email, transaction);
    assert.equal(await getRoutineForUser(email, agentId, routineId, transaction), null);
    assert.equal((await getRoutineForUser(email, agentId, secondId, transaction)).name, second.routine.name);
    throw rollback;
  }), (error) => error === rollback);
  assert.equal((await db.select().from(users).where(eq(users.email, email))).length, 0);
  assert.equal((await db.select().from(agentConfig).where(eq(agentConfig.agentId, agentId))).length, 0);
  assert.equal((await db.select().from(routines).where(eq(routines.routineId, routineId))).length, 0);
});

test("the full checked-in Drizzle migration chain creates the current schema in a rolled-back isolated namespace", {
  skip: process.env.AEVLO_ROUTINE_DATABASE_TEST !== "1" && "Set AEVLO_ROUTINE_DATABASE_TEST=1 to verify the configured database.",
}, async (t) => {
  const { default: nextEnvironment } = await import("@next/env"); nextEnvironment.loadEnvConfig(process.cwd(), true);
  assert.ok(process.env.DATABASE_URL, "Configure the database before running this check.");
  const { createDatabase } = loadModule("db/connection.ts");
  const database = createDatabase(process.env.DATABASE_URL, { max: 1 });
  t.after(() => database.$client.end());
  const queryRows = async (target, query) => {
    const result = await target.execute(query);
    return Array.isArray(result) ? result : result.rows;
  };
  const namespace = `ae_routine_migration_${randomUUID().replaceAll("-", "")}`;
  assert.match(namespace, /^ae_routine_migration_[a-f0-9]{32}$/);
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  assert.equal(journal.dialect, "postgresql"); assert.ok(journal.entries.length > 0);
  const migrations = [];
  let sessionUpgrade;
  for (const [index, entry] of journal.entries.entries()) {
    assert.equal(entry.idx, index); assert.match(entry.tag, /^\d{4}_[a-z0-9_]+$/i);
    const source = await readFile(new URL(`../drizzle/${entry.tag}.sql`, import.meta.url), "utf8");
    const scoped = source.replace(/\bREFERENCES\s+"public"\./g, `REFERENCES "${namespace}".`);
    assert.doesNotMatch(scoped, /"public"\s*\./, "Only fixture-scoped foreign references may name a schema.");
    if (entry.tag === "0016_chat_sessions") sessionUpgrade = migrations.length;
    migrations.push(...scoped.split("--> statement-breakpoint").map(statement => statement.trim()).filter(Boolean));
  }
  const schema = loadModule("db/schema.ts");
  const tables = [schema.users, schema.agentConfig, schema.tools, schema.routines, schema.agentContinuations, schema.routineRuns, schema.agentChatHistory, schema.agentChatArchive, schema.agentChatMemory, schema.agentChatCheckpoints,
    schema.agentMemoryProfiles, schema.agentBrowsers, schema.agentDesktops, schema.firecrawlBrowserSessions, schema.steelBrowserSessions, schema.browserSessionCookies, schema.browserSessionSummaries,
    schema.websiteMonitors, schema.websiteMonitorChecks, schema.websiteMonitorEvents, schema.websiteMonitorDeliveries];
  const rollback = new Error("Rollback only the isolated migration verification schema.");
  const [before] = await queryRows(database, sql`select count(*)::int as count from pg_namespace where nspname=${namespace}`);
  assert.equal(before.count, 0);
  try {
    await database.transaction(async transaction => {
    await transaction.execute(sql.raw(`CREATE SCHEMA "${namespace}"`));
    await transaction.execute(sql.raw(`SET LOCAL search_path TO "${namespace}"`));
    const chatOwner = `legacy-chat-${randomUUID()}@example.invalid`;
    for (const [index, statement] of migrations.entries()) {
      // Generated migrations operate on unqualified fixture tables. Do not
      // permit a migration to redirect the transaction or alter another schema.
      assert.match(statement, /^(?:CREATE TABLE|ALTER TABLE|CREATE (?:UNIQUE )?INDEX)\s/i);
      const [scope] = await queryRows(transaction, sql`select current_schema() as name`);
      assert.equal(scope.name, namespace);
      if (index === sessionUpgrade) {
        // Seed the old schema so the upgrade must generate a fresh UUID for each row.
        await transaction.insert(schema.users).values({ email: chatOwner });
        for (const agentId of [randomUUID(), randomUUID()]) {
          await transaction.insert(schema.agentConfig).values({ agentId, name: "Legacy chat fixture", userEmail: chatOwner, agentImage: "fixture" });
          await transaction.execute(sql`insert into "agentChatHistory" ("agentId","userEmail","revision","messages")
            values (${agentId},${chatOwner},${agentId},'[{"text":"legacy"}]'::jsonb)`);
          await transaction.execute(sql`insert into "agentChatArchive" ("agentId","userEmail","role","content","createdAt")
            values (${agentId},${chatOwner},'user','archived',now())`);
        }
      }
      await transaction.execute(sql.raw(statement));
    }
    const active = await transaction.select().from(schema.agentChatHistory).where(eq(schema.agentChatHistory.userEmail, chatOwner));
    assert.equal(active.length, 2);
    assert.notEqual(active[0].sessionId, active[1].sessionId);
    for (const chat of active) {
      assert.match(chat.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.equal(chat.memoryHead, null);
      assert.equal(chat.revision, chat.agentId);
      assert.deepEqual(chat.messages, [{ text: "legacy" }]);
    }
    const archived = await transaction.select().from(schema.agentChatArchive).where(eq(schema.agentChatArchive.userEmail, chatOwner));
    assert.equal(archived.length, 2);
    assert.ok(archived.every(row => row.sessionId === null && row.content === "archived"));
    const actualTables = await queryRows(transaction, sql`select table_name from information_schema.tables where table_schema=${namespace} and table_type='BASE TABLE' order by table_name`);
    assert.deepEqual([...actualTables].map(row => row.table_name), tables.map(getTableName).sort());
    for (const table of tables) {
      const name = getTableName(table), config = getTableConfig(table), columns = getTableColumns(table);
      const actualColumns = await queryRows(transaction, sql`
        select attribute.attname as name, format_type(attribute.atttypid, attribute.atttypmod) as type,
          attribute.attnotnull as required, pg_get_expr(definition.adbin, definition.adrelid) as default_value
        from pg_attribute attribute join pg_class relation on relation.oid=attribute.attrelid
          join pg_namespace space on space.oid=relation.relnamespace
          left join pg_attrdef definition on definition.adrelid=relation.oid and definition.adnum=attribute.attnum
        where space.nspname=${namespace} and relation.relname=${name} and attribute.attnum>0 and not attribute.attisdropped
        order by attribute.attnum`);
      // Additive migrations append columns; physical order is not a schema contract.
      assert.deepEqual([...actualColumns].map(column => column.name).sort(), Object.values(columns).map(column => column.name).sort(), `${name} columns`);
      for (const actual of actualColumns) {
        const expected = Object.values(columns).find(column => column.name === actual.name);
        const type = expected.getSQLType().replace(/^serial$/, "integer").replace(/^varchar/, "character varying").replace(/^timestamp$/, "timestamp without time zone");
        assert.equal(actual.type, type, `${name}.${actual.name} type`);
        assert.equal(actual.required, expected.notNull, `${name}.${actual.name} nullability`);
        assert.equal(actual.default_value !== null, expected.hasDefault, `${name}.${actual.name} default`);
      }
      const actualIndexes = await queryRows(transaction, sql`
        select index_relation.relname as name, index_data.indisunique as unique, index_data.indisprimary as primary,
          array(select attribute.attname::text from unnest(index_data.indkey) with ordinality as key(number, position)
            join pg_attribute attribute on attribute.attrelid=relation.oid and attribute.attnum=key.number order by key.position) as columns
        from pg_index index_data join pg_class relation on relation.oid=index_data.indrelid
          join pg_namespace space on space.oid=relation.relnamespace join pg_class index_relation on index_relation.oid=index_data.indexrelid
        where space.nspname=${namespace} and relation.relname=${name}`);
      const expectedIndexes = config.indexes.map(index => ({ name: index.config.name, unique: index.config.unique, primary: false, columns: index.config.columns.map(column => column.name) }));
      for (const column of Object.values(columns)) {
        if (column.primary) expectedIndexes.push({ name: `${name}_pkey`, unique: true, primary: true, columns: [column.name] });
        if (column.isUnique) expectedIndexes.push({ name: column.uniqueName, unique: true, primary: false, columns: [column.name] });
      }
      for (const key of config.primaryKeys) {
        expectedIndexes.push({ name: key.getName(), unique: true, primary: true, columns: Array.from(key.columns, column => column.name) });
      }
      assert.deepEqual([...actualIndexes].sort((a, b) => a.name.localeCompare(b.name)), expectedIndexes.sort((a, b) => a.name.localeCompare(b.name)), `${name} indexes`);
      const actualConstraints = await queryRows(transaction, sql`
        select constraint_row.conname as name, constraint_row.contype as type,
          array(select attribute.attname::text from unnest(constraint_row.conkey) with ordinality as key(number, position)
            join pg_attribute attribute on attribute.attrelid=relation.oid and attribute.attnum=key.number order by key.position) as columns,
          target.relname as target_table, target_space.nspname as target_schema,
          array(select attribute.attname::text from unnest(constraint_row.confkey) with ordinality as key(number, position)
            join pg_attribute attribute on attribute.attrelid=target.oid and attribute.attnum=key.number order by key.position) as target_columns
        from pg_constraint constraint_row join pg_class relation on relation.oid=constraint_row.conrelid
          join pg_namespace space on space.oid=relation.relnamespace left join pg_class target on target.oid=constraint_row.confrelid
          left join pg_namespace target_space on target_space.oid=target.relnamespace
        where space.nspname=${namespace} and relation.relname=${name} and constraint_row.contype in ('p','u','f')`);
      const expectedConstraints = expectedIndexes.filter(index => index.primary || Object.values(columns).some(column => column.isUnique && column.uniqueName === index.name))
        .map(index => ({ name: index.name, type: index.primary ? "p" : "u", columns: index.columns, target_table: null, target_schema: null, target_columns: [] }));
      for (const foreignKey of config.foreignKeys) {
        const reference = foreignKey.reference();
        expectedConstraints.push({ name: foreignKey.getName(), type: "f", columns: Array.from(reference.columns, column => column.name),
          target_table: getTableName(reference.foreignTable), target_schema: namespace, target_columns: Array.from(reference.foreignColumns, column => column.name) });
      }
      assert.deepEqual([...actualConstraints].sort((a, b) => a.name.localeCompare(b.name)), expectedConstraints.sort((a, b) => a.name.localeCompare(b.name)), `${name} constraints`);
    }
    // Exercise the Steel ownership rules independently of schema metadata:
    // pending creates can omit IDs, profiles can be reused, and cleanup records
    // remain available after their owner and agent have been deleted.
    const email = `steel-migration-${randomUUID()}@example.invalid`, agentId = randomUUID();
    const creationKey = randomUUID(), sessionId = randomUUID(), profileId = randomUUID();
    const owner = { userEmail: email, agentId, ownerKey: "a".repeat(64) };
    await transaction.insert(schema.users).values({ email });
    await transaction.insert(schema.agentConfig).values({ agentId, name: "Steel migration fixture", agentImage: "fixture", userEmail: email });

    // Exercise the production compact scheduler query against real PostgreSQL.
    // Roll back this savepoint before checking the Steel ownership constraints.
    const { readDueScans } = loadModule("db/worker-schedule.ts");
    const undoScanFixtures = new Error("Rollback only the compact scheduler fixtures.");
    await assert.rejects(transaction.transaction(async fixture => {
      const now = new Date("2030-12-02T04:00:00Z"), future = new Date(now.getTime() + 3_600_000), stale = new Date(now.getTime() - 3_600_000);
      const expectScans = async (message, expected = {}) => {
        assert.deepEqual({ ...await readDueScans(now, fixture) }, { routines: false, monitors: false, steel: false, ...expected }, message);
      };
      const scope = { agentId, userEmail: email };
      const routine = { ...scope, routineId: randomUUID(), schedule: { frequency: "daily", timezone: "UTC", time: "04:00" } };
      const runId = randomUUID(), run = eq(schema.routineRuns.runId, runId);
      const definition = eq(schema.routines.routineId, routine.routineId);
      await expectScans("empty namespace");
      await fixture.insert(schema.routines).values({ ...routine, name: "Scan", goal: "Read", instructions: "Read", isActive: true, nextRunAt: future });
      await expectScans("future routine");
      await fixture.update(schema.routines).set({ nextRunAt: now }).where(definition);
      await expectScans("due routine", { routines: true });
      await fixture.update(schema.routines).set({ isActive: false }).where(definition);
      await expectScans("paused routine");
      await fixture.insert(schema.routineRuns).values({ ...routine, runId, trigger: "manual", scheduledFor: now });
      await expectScans("queued manual occurrence without an active schedule", { routines: true });
      await fixture.update(schema.routineRuns).set({ status: "running", startedAt: stale, executionLeaseExpiresAt: future }).where(run);
      await expectScans("live routine lease takes priority over start time");
      await fixture.update(schema.routineRuns).set({ executionLeaseExpiresAt: now }).where(run);
      await expectScans("expired routine lease", { routines: true });
      await fixture.update(schema.routineRuns).set({ executionLeaseExpiresAt: null }).where(run);
      await expectScans("legacy stale routine without lease", { routines: true });
      await fixture.update(schema.routineRuns).set({ status: "succeeded" }).where(run);

      const monitor = { ...scope, monitorId: randomUUID(), version: randomUUID() };
      const checkId = randomUUID(), check = eq(schema.websiteMonitorChecks.checkId, checkId);
      const eventId = randomUUID(), delivery = eq(schema.websiteMonitorDeliveries.eventId, eventId);
      await fixture.insert(schema.websiteMonitors).values({ ...monitor, config: {}, isActive: true, nextCheckAt: now });
      await expectScans("due monitor", { monitors: true });
      await fixture.update(schema.websiteMonitors).set({ nextCheckAt: future }).where(eq(schema.websiteMonitors.monitorId, monitor.monitorId));
      await expectScans("future monitor and completed routine");
      await fixture.insert(schema.websiteMonitorChecks).values({ ...monitor, checkId, scheduledFor: now });
      await expectScans("queued check", { monitors: true });
      await fixture.update(schema.websiteMonitorChecks).set({ status: "running", leaseExpiresAt: future }).where(check);
      await expectScans("live check");
      await fixture.update(schema.websiteMonitorChecks).set({ leaseExpiresAt: now }).where(check);
      await expectScans("expired check", { monitors: true });
      await fixture.update(schema.websiteMonitorChecks).set({ status: "changed" }).where(check);
      await fixture.insert(schema.websiteMonitorEvents).values({ ...monitor, eventId, checkId, kind: "matched" });
      await fixture.insert(schema.websiteMonitorDeliveries).values({ ...monitor, eventId });
      await expectScans("pending notification", { monitors: true });
      await fixture.update(schema.websiteMonitorDeliveries).set({ status: "dispatched", dispatchedAt: now }).where(delivery);
      await expectScans("live delivery");
      await fixture.update(schema.websiteMonitorDeliveries).set({ dispatchedAt: stale }).where(delivery);
      await expectScans("stale delivery", { monitors: true });
      await fixture.update(schema.websiteMonitorDeliveries).set({ status: "delivered" }).where(delivery);

      const session = eq(schema.steelBrowserSessions.creationKey, creationKey);
      await fixture.insert(schema.steelBrowserSessions).values({ ...owner, creationKey, sessionId, state: "running", expiresAt: future, lastActivityAt: now });
      await expectScans("active owned Steel session");
      await fixture.update(schema.steelBrowserSessions).set({ lastActivityAt: stale }).where(session);
      await expectScans("idle Steel session", { steel: true });
      await fixture.update(schema.steelBrowserSessions).set({ lastActivityAt: now, expiresAt: new Date(now.getTime() + 60_000) }).where(session);
      await expectScans("Steel early-close margin", { steel: true });
      await fixture.update(schema.steelBrowserSessions).set({ state: "closed" }).where(session);
      await expectScans("settled work");
      throw undoScanFixtures;
    }), error => error === undoScanFixtures);

    const [pending] = await transaction.insert(schema.steelBrowserSessions).values({ creationKey, ...owner }).returning();
    assert.equal(pending.profileId, null); assert.equal(pending.sessionId, null); assert.equal(pending.state, "pending");
    await transaction.insert(schema.steelBrowserSessions).values([
      { creationKey: randomUUID(), ...owner, profileId, sessionId },
      { creationKey: randomUUID(), ...owner, profileId, sessionId: randomUUID() },
    ]);
    const hasCode = code => error => (error.cause?.code ?? error.code) === code;
    await assert.rejects(transaction.transaction(nested => nested.insert(schema.steelBrowserSessions).values({ creationKey, ...owner })),
      hasCode("23505"), "A creation reservation must have a unique durable key.");
    await assert.rejects(transaction.transaction(nested => nested.insert(schema.steelBrowserSessions).values({ creationKey: randomUUID(), ...owner, sessionId })),
      hasCode("23505"), "A Steel session cannot be registered under two creation reservations.");
    await assert.rejects(transaction.transaction(nested => nested.insert(schema.steelBrowserSessions).values({ creationKey: randomUUID(), ...owner, ownerKey: null })),
      hasCode("23502"), "A pending session must retain its owner identity.");
    await transaction.delete(schema.agentConfig).where(eq(schema.agentConfig.agentId, agentId));
    await transaction.delete(schema.users).where(eq(schema.users.email, email));
    const retained = await transaction.select().from(schema.steelBrowserSessions).where(eq(schema.steelBrowserSessions.agentId, agentId));
    assert.equal(retained.length, 3, "Agent or owner deletion must preserve every Steel cleanup reservation.");
    assert.equal(retained.find(row => row.creationKey === creationKey)?.ownerKey, owner.ownerKey);
    throw rollback;
    });
    assert.fail("The isolated migration transaction must roll back.");
  } catch (error) {
    if (error !== rollback) throw error;
  }
  const [after] = await queryRows(database, sql`select count(*)::int as count from pg_namespace where nspname=${namespace}`);
  assert.equal(after.count, 0, "Rollback must remove the exact fixture schema, tables and sequences.");
});
