import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

const owner = "a".repeat(64), profile = "12345678-1234-4234-8234-123456789abc";
const cookie = { name: "session", value: "synthetic-private-value", domain: "portal.example.test", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" };
function fixture(url = "about:blank") {
  const added = [], saved = [], reads = [];
  let currentUrl = url, existing = [];
  const context = { pages: () => [{ isClosed: () => false, url: () => currentUrl }], cookies: async () => existing,
    addCookies: async values => { added.push(...values); } };
  const store = { read: async (...args) => { reads.push(args); return [cookie]; }, write: async (...args) => { saved.push(args); } };
  return { context, store, added, saved, reads, navigate: value => { currentUrl = value; }, cookies: value => { existing = value; } };
}

test("a new pristine Steel browser restores missing session cookies for its owned profile", async () => {
  const f = fixture();
  await loadModule("lib/steel-session-cookie-lifecycle.ts").restoreSteelSessionCookies(f.context, f.store, owner, profile);
  assert.deepEqual(f.reads, [[owner, profile]]); assert.deepEqual(f.added, [cookie]);
});

test("reconnecting to a live portal never replays an older login snapshot", async () => {
  const f = fixture("https://portal.example.test/Home/Index");
  await loadModule("lib/steel-session-cookie-lifecycle.ts").restoreSteelSessionCookies(f.context, f.store, owner, profile);
  assert.equal(f.reads.length, 0); assert.equal(f.added.length, 0);
});

test("restoration preserves cookies already loaded by Steel's profile", async () => {
  const f = fixture(); f.cookies([{ ...cookie, value: "newer-signin" }]);
  await loadModule("lib/steel-session-cookie-lifecycle.ts").restoreSteelSessionCookies(f.context, f.store, owner, profile);
  assert.equal(f.added.length, 0);
});

test("user navigation while the snapshot is loading cancels stale restoration", async () => {
  const f = fixture(); f.store.read = async () => { f.navigate("https://portal.example.test/login"); return [cookie]; };
  await loadModule("lib/steel-session-cookie-lifecycle.ts").restoreSteelSessionCookies(f.context, f.store, owner, profile);
  assert.equal(f.added.length, 0);
});

test("cookie capture saves the current context against its owner and profile", async () => {
  const f = fixture(); f.cookies([cookie]);
  await loadModule("lib/steel-session-cookie-lifecycle.ts").saveSteelSessionCookies(f.context, f.store, owner, profile);
  assert.deepEqual(f.saved[0].slice(0, 3), [owner, profile, [cookie]]);
  assert.ok(f.saved[0][3].getTime() <= Date.now(), "Capture start is recorded before asynchronous persistence.");
});

test("cleanup cancellation during cookie reading prevents a late snapshot write", async () => {
  const f = fixture(); let permitted = true;
  f.context.cookies = async () => { permitted = false; return [cookie]; };
  await loadModule("lib/steel-session-cookie-lifecycle.ts").saveSteelSessionCookies(f.context, f.store, owner, profile, () => permitted);
  assert.equal(f.saved.length, 0);
});

test("missing identity and failed storage leave existing browser execution usable", async () => {
  const m = loadModule("lib/steel-session-cookie-lifecycle.ts"), f = fixture();
  await m.restoreSteelSessionCookies(f.context, f.store, "", profile);
  await m.saveSteelSessionCookies(f.context, f.store, owner, undefined);
  assert.equal(f.reads.length + f.saved.length, 0);
  f.store.read = async () => { throw new Error("unavailable"); };
  f.store.write = async () => { throw new Error("unavailable"); };
  await m.restoreSteelSessionCookies(f.context, f.store, owner, profile);
  await m.saveSteelSessionCookies(f.context, f.store, owner, profile);
});
