import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { PgDialect } from "drizzle-orm/pg-core";
import ts from "typescript";
import { loadModule } from "./load-ts-module.mjs";

export const schema = loadModule("db/schema.ts");
export const owner = { ownerEmail: "owner@example.test", agentId: "12345678-1234-4234-8234-123456789abc", provider: "steel" };

export function loadBrowserDatabaseModule(relativePath) {
  const filename = resolve(relativePath), nativeRequire = createRequire(filename), target = { exports: {} };
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  runInNewContext(compiled.outputText, {
    module: target, exports: target.exports, process, Error, Date,
    require: name => name === "server-only" ? {} : name === "@/db" ? { db: {}, ...schema }
      : name.startsWith("@/lib/") ? loadModule(`${name.slice(2)}.ts`) : nativeRequire(name),
  }, { filename });
  return target.exports;
}

// Run the emitted conditional SQL against rows, keeping claim/update atomic.
// This adapter interprets SQL predicates rather than reproducing lease policy.
export function browserLeaseDatabase(initial = {}) {
  const rows = new Map(), dialect = new PgDialect(), queries = [];
  const key = value => `${value.agentId}:${value.provider}`;
  const agents = [{ agentId: owner.agentId, userEmail: owner.ownerEmail }];
  if (initial.row) rows.set(key(initial.row), { ...initial.row });
  function matches(condition, row) {
    const query = dialect.sqlToQuery(condition); queries.push(query);
    const tokens = query.sql.match(/"[^"]+"\."[^"]+"|\$\d+|<=|>=|=|>|<|\(|\)|\b(?:is|not|null|and|or)\b/gi) ?? [];
    let index = 0;
    function atom() {
      if (tokens[index] === "(") { index++; const value = expression(); assert.equal(tokens[index++], ")"); return value; }
      const token = tokens[index++], field = /\."([^"]+)"$/.exec(token)?.[1];
      assert.ok(field, `Unsupported SQL predicate: ${query.sql}`);
      const operator = tokens[index++].toLowerCase();
      if (operator === "is") {
        const invert = tokens[index]?.toLowerCase() === "not"; if (invert) index++;
        assert.equal(tokens[index++].toLowerCase(), "null");
        return invert ? row[field] != null : row[field] == null;
      }
      const parameter = tokens[index++]; assert.match(parameter, /^\$\d+$/);
      let left = row[field], right = query.params[Number(parameter.slice(1)) - 1];
      if (field.endsWith("At") && left != null) { left = new Date(left).getTime(); right = new Date(right).getTime(); }
      if (operator === "=") return left === right;
      if (left == null || right == null) return false;
      if (operator === "<=") return left <= right;
      if (operator === ">") return left > right;
      throw new Error(`Unsupported operator ${operator}`);
    }
    function conjunction() { let value = atom(); while (tokens[index]?.toLowerCase() === "and") { index++; const next = atom(); value = value && next; } return value; }
    function expression() { let value = conjunction(); while (tokens[index]?.toLowerCase() === "or") { index++; const next = conjunction(); value = value || next; } return value; }
    const value = expression(); assert.equal(index, tokens.length); return value;
  }
  const values = table => table === schema.agentConfig ? agents : [...rows.values()];
  const select = (row, selection) => selection ? Object.fromEntries(Object.entries(selection).map(([name, column]) => [name, row[column.name]])) : { ...row };
  const database = {
    select: selection => ({ from: table => ({ where: condition => ({ limit: async limit => values(table).filter(row => matches(condition, row)).slice(0, limit).map(row => select(row, selection)) }) }) }),
    insert: table => ({ values: value => ({ onConflictDoNothing: async () => {
      assert.equal(table, schema.agentBrowsers);
      if (!rows.has(key(value))) rows.set(key(value), { profileId: null, sessionId: null, status: "stopped", creationKey: null, startedAt: null,
        lastActivityAt: null, leaseId: null, leaseExpiresAt: null, taskLeaseId: null, taskLeaseExpiresAt: null, ...value });
    } }) }),
    update: table => ({ set: patch => ({ where: condition => {
      assert.equal(table, schema.agentBrowsers); let result;
      const execute = () => result ??= values(table).filter(row => matches(condition, row)).map(row => { Object.assign(row, patch); return row; });
      return { returning: async selection => execute().map(row => select(row, selection)), then: (yes, no) => Promise.resolve().then(execute).then(yes, no) };
    } }) }),
  };
  return { database, rows, queries, row: () => rows.get(key(owner)) };
}

export function deferred() {
  let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export async function waitFor(promise, milliseconds = 2_000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Fixture timed out")), milliseconds); })]); }
  finally { clearTimeout(timer); }
}
