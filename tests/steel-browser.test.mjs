import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import Steel from "steel-sdk";
import { loadModule } from "./helpers/load-ts-module.mjs";

const owner = "a".repeat(64), other = "b".repeat(64);
const meta = { app: "aevlo-browser", owner, creation: "12345678-1234-4234-8234-123456789abc", userEmail: "owner@example.test", agentId: "12345678-1234-4234-8234-123456789abc" };
const start = new Date("2026-12-06T10:00:00Z");
const id = "c1876bc5-6d4d-4e32-a270-1565b9f91281", profileId = "f1a9c2f5-75a2-4cdd-99aa-2caa15bc4254";
const secondMeta = { ...meta, creation: "22345678-1234-4234-8234-123456789abc" };
const copy = value => JSON.parse(JSON.stringify(value));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function fixture() {
  const rows = new Map(), sessions = new Map(), profiles = new Map(), calls = []; let time = start;
  const registry = {
    begin: async row => { assert.ok(!rows.has(row.creationKey), "A duplicate creation reservation must not be accepted."); rows.set(row.creationKey, { ...row }); return rows.get(row.creationKey); },
    byCreation: async key => rows.get(key) ?? null,
    bySession: async key => [...rows.values()].find(row => row.sessionId === key) ?? null,
    byProfile: async key => [...rows.values()].reverse().find(row => row.profileId === key) ?? null,
    update: async (key, patch) => { const row = { ...rows.get(key), ...patch }; rows.set(key, row); return row; },
    pendingCleanup: async () => [...rows.values()].filter(row => !["closed", "rejected"].includes(row.state)),
  };
  const client = {
    sessions: {
      create: async (args, request) => {
        calls.push(["create", copy(args), request]);
        assert.equal(rows.get(args.metadata.creation)?.state, "pending", "Durable ownership must precede the paid create.");
        const item = { id, browserMode: "standard", status: "live", createdAt: time.toISOString(), creditsUsed: 0, debugUrl: `https://api.steel.dev/v1/sessions/${id}/player/synthetic-viewer-token`, dimensions: { width: 1280, height: 800 }, duration: 0, eventCount: 0, optimizeBandwidth: { blockImages: false, blockVideo: false, blockAudio: false, blockFonts: false, blockStylesheets: false }, proxyBytesUsed: 0, proxySource: null, sessionViewerUrl: `https://app.steel.dev/sessions/${id}`, signals: [], timeout: args.timeout, websocketUrl: `wss://connect.steel.dev/?sessionId=${id}&token=synthetic-connect-token`, inactivityTimeout: args.inactivityTimeout, metadata: { ...args.metadata }, persistProfile: true, profileId: args.profileId ?? profileId, releaseReason: null, solveCaptcha: false, useProxy: false };
        sessions.set(item.id, item); profiles.set(item.profileId, { id: item.profileId, status: "UPLOADING", sourceSessionId: item.id, createdAt: time.toISOString(), updatedAt: time.toISOString() }); return copy(item);
      },
      retrieve: async key => { calls.push(["retrieve", key]); if (!sessions.has(key)) throw Object.assign(new Error("synthetic provider body"), { status: 404 }); return copy(sessions.get(key)); },
      list: async args => { calls.push(["list", copy(args)]); return { sessions: [...sessions.values()].filter(item => Object.entries(args.metadata).every(([key, value]) => item.metadata[key] === value)).map(item => ({ ...copy(item), websocketUrl: `wss://connect.steel.dev/?sessionId=${item.id}` })) }; },
      release: async key => { calls.push(["release", key]); const item = sessions.get(key); if (!item) throw Object.assign(new Error("expired provider body"), { status: 404 }); item.status = "released"; item.releaseReason = "user_requested"; profiles.set(item.profileId, { ...profiles.get(item.profileId), status: "READY", sourceSessionId: key, updatedAt: time.toISOString() }); return { success: true, message: "Session released" }; },
    },
    profiles: {
      get: async key => { calls.push(["profile", key]); if (!profiles.has(key)) throw Object.assign(new Error("missing provider body"), { status: 404 }); return copy(profiles.get(key)); },
      delete: async key => { calls.push(["delete-profile", key]); return { ...profiles.get(key), status: "DELETING" }; },
    },
  };
  const connect = async item => { calls.push(["connect", item.id]); return { sessionId: item.id, viewer: async () => item.debugUrl, screenshot: async () => Buffer.from("image"), read: async () => ({ url: "https://example.com", title: "Example", text: "Example" }), action: async () => {} }; };
  const provider = (overrides = {}) => loadModule("lib/steel-browser.ts").createSteelBrowserProvider({ registry, client: () => client, configured: () => true, connect, disconnect: async key => { calls.push(["disconnect", key]); }, now: () => time, sleep: async () => {}, ...overrides });
  return { rows, sessions, profiles, calls, registry, client, provider, setTime: value => { time = value; } };
}

test("first Steel session reserves ownership before create and persists the generated profile before attachment", async () => {
  const f = fixture(), p = f.provider(); assert.equal(await p.createProfile(owner), null);
  const h = await p.create(null, meta);
  assert.equal(h.profileId, profileId); assert.equal(f.rows.get(meta.creation).profileId, profileId); assert.equal(f.rows.get(meta.creation).sessionId, id);
  assert.deepEqual(f.calls[0][1], { timeout: 1200000, inactivityTimeout: 1080000, persistProfile: true, dimensions: { width: 1280, height: 800 }, useProxy: false, solveCaptcha: false, credentials: { enabled: false }, metadata: meta });
  assert.equal(f.calls[0][2].maxRetries, 0); assert.equal(f.calls[0][2].timeout, 20000);
  assert.ok(!JSON.stringify([...f.rows.values()]).includes("synthetic-"), "Connection and viewer bearer URLs never enter durable storage.");
  assert.ok(!f.calls.some(([name]) => name === "connect"), "Acknowledgement does not implicitly begin CDP work.");
});

test("Steel status supplies its validated live viewer without connecting the browser", async () => {
  const f = fixture(), p = f.provider(); await p.create(null, meta); f.calls.length = 0;
  const status = await p.inspect(id);
  assert.equal(status.viewerUrl, f.sessions.get(id).debugUrl);
  assert.equal(status.state, "running");
  assert.deepEqual(f.calls.map(([name]) => name), ["retrieve"]);
  const fresh = f.provider(); f.sessions.get(id).debugUrl = "https://foreign.test/player/private";
  assert.equal((await fresh.inspect(id)).viewerUrl, null, "An invalid viewer is never exposed or allowed to block session status and cleanup.");
  assert.equal(f.calls.some(([name]) => name === "connect"), false);
  assert.equal((await fresh.close(id, owner)).profileSaved, true);
});

test("Steel created and reconnected handles preserve guarded login-modal opening and its signal", async () => {
  const f = fixture(); let opens = 0; const stop = new AbortController();
  const p = f.provider({ connect: async item => ({ sessionId: item.id, viewer: async () => item.debugUrl,
    revealLogin: async signal => { assert.equal(signal, stop.signal); signal?.throwIfAborted(); opens++; return true; },
  }) });
  const created = await p.create(null, meta);
  assert.equal(typeof created.revealLogin, "function", "Lazy creation handles must preserve the opener capability.");
  assert.equal(await created.revealLogin(stop.signal), true);
  const reconnected = await p.connect(id);
  assert.equal(typeof reconnected.revealLogin, "function", "Owned connected handles must preserve the opener capability.");
  assert.equal(await reconnected.revealLogin(stop.signal), true); assert.equal(opens, 2);
  stop.abort(); await assert.rejects(created.revealLogin(stop.signal)); assert.equal(opens, 2);
  f.rows.get(meta.creation).state = "closing";
  await assert.rejects(reconnected.revealLogin(), error => error.code === "BROWSER_CLOSE_PENDING");
  assert.equal(opens, 2, "Quarantined sessions cannot click the login opener.");
});

test("Steel created and reconnected reads forward exact confirmation bindings under ownership and cancellation guards", async (t) => {
  for (const path of ['created', 'reconnected']) await t.test(path, async () => {
    const f = fixture(), stop = new AbortController(); let reads = 0;
    const binding = { websiteUrl: 'https://example.com/report?date=2026-12-12', allowedOrigins: ['https://example.com'],
      scope: 'Read the scheduled report', inputs: {}, confirmation: { text: 'Report ready', url: 'https://example.com/report?date=2026-12-12#receipt' } };
    const p = f.provider({ connect: async item => ({ sessionId: item.id, viewer: async () => item.debugUrl,
      read: async (signal, receivedBinding) => {
        assert.equal(signal, stop.signal); assert.equal(receivedBinding, binding);
        signal.throwIfAborted(); reads++;
        return { url: 'https://example.com/report', title: 'Report', text: 'Report ready', confirmationVerified: true };
      },
    }) });
    const created = await p.create(null, meta), handle = path === 'created' ? created : await p.connect(id);
    const result = await handle.read(stop.signal, binding);
    assert.deepEqual(copy(result), { url: 'https://example.com/report', title: 'Report', text: 'Report ready', confirmationVerified: true });
    assert.doesNotMatch(JSON.stringify(result), /date=|2026-12-12|#receipt/);
    assert.equal(reads, 1);
    stop.abort(); await assert.rejects(handle.read(stop.signal, binding)); assert.equal(reads, 1);
    f.rows.get(meta.creation).ownerKey = other;
    await assert.rejects(handle.read(stop.signal, binding), error => error.code === 'BROWSER_OWNER_MISMATCH');
    assert.equal(reads, 1, 'A changed durable owner cannot inspect confirmation.');
    assert.equal(f.calls.some(([name]) => name === 'release'), false);
  });
});

test("Steel session budget leaves confirmation and cleanup time after a fifteen-minute routine", async () => {
  const f = fixture(), p = f.provider(), handle = await p.create(null, meta);
  assert.equal(f.sessions.get(id).timeout, 1200000); assert.equal(f.sessions.get(id).inactivityTimeout, 1080000);
  assert.equal(handle.closeAt.getTime(), start.getTime() + 1020000);
  f.setTime(new Date(start.getTime() + 900000)); await p.recordActivity(id, new Date(start.getTime() + 900000));
  assert.equal((await p.reconcile()).closed, 0, 'A full fifteen-minute task retains its confirmation/cleanup window.');
  f.setTime(new Date(start.getTime() + 1019999)); assert.equal((await p.reconcile()).closed, 0);
  f.setTime(new Date(start.getTime() + 1020000)); assert.equal((await p.reconcile()).closed, 1);
});

test("Steel keeps an existing shorter provider expiry when reconnecting under the larger routine budget", async () => {
  const f = fixture(), create = f.client.sessions.create;
  f.client.sessions.create = async (...args) => {
    const item = await create(...args); item.timeout = 900000; f.sessions.get(id).timeout = item.timeout; return item;
  };
  const p = f.provider(), created = await p.create(null, meta);
  assert.equal(f.rows.get(meta.creation).expiresAt.getTime(), start.getTime() + 900000);
  assert.equal(created.closeAt.getTime(), start.getTime() + 720000);
  assert.equal((await p.connect(id)).closeAt.getTime(), created.closeAt.getTime());
  f.sessions.get(id).timeout = 1200000;
  assert.equal((await f.provider().inspect(id)).closeAt.getTime(), created.closeAt.getTime(), 'Later status data cannot extend an acknowledged lifetime.');
  f.setTime(new Date(start.getTime() + 720000)); await p.recordActivity(id, new Date(start.getTime() + 719999));
  assert.equal((await p.reconcile()).closed, 1);
});

test("explicit release waits for the owned saved profile and reopens it with persistence enabled", async () => {
  const f = fixture(), p = f.provider(), h = await p.create(null, meta);
  assert.deepEqual(copy(await p.close(h.sessionId, owner)), { profileSaved: true });
  assert.equal(f.rows.get(meta.creation).state, "closed");
  await p.create(profileId, secondMeta);
  assert.equal(f.calls.findLast(([name]) => name === "create")[1].profileId, profileId);
  assert.equal(f.calls.findLast(([name]) => name === "create")[1].persistProfile, true);
});

test("a lost create acknowledgement recovers one exactly matching metadata identity without issuing another create", async () => {
  const f = fixture(), p = f.provider(), create = f.client.sessions.create;
  f.client.sessions.create = async (...args) => { await create(...args); throw new Error("lost secret acknowledgement"); };
  await assert.rejects(p.create(null, meta), error => error.code === "BROWSER_CREATE_UNCERTAIN" && !error.message.includes("secret"));
  assert.equal(f.rows.get(meta.creation).state, "uncertain");
  const found = await p.find(meta); assert.equal(found[0].sessionId, id); assert.equal(found[0].profileId, profileId); assert.equal(found[0].state, "running");
  assert.equal(f.rows.get(meta.creation).state, "running"); assert.equal(f.calls.filter(([name]) => name === "create").length, 1);
  assert.deepEqual(f.calls.find(([name]) => name === "list")[1].metadata, meta);
});

test("unknown creation never adopts foreign metadata or retries before its bounded lifetime", async () => {
  const f = fixture(), p = f.provider(); f.client.sessions.create = async () => { throw new Error("lost response"); };
  await assert.rejects(p.create(null, meta));
  f.client.sessions.list = async () => ({ sessions: [{ id, status: "live", profileId, metadata: { ...meta, owner: other } }] });
  assert.equal((await p.find(meta)).length, 0); await assert.rejects(p.create(null, meta), error => error.code === "BROWSER_CREATE_UNCERTAIN");
  f.setTime(new Date(start.getTime() + 1280000)); assert.equal((await p.find(meta))[0].state, "stopped");
  assert.equal(f.rows.get(meta.creation).state, "closed"); assert.ok(!f.calls.some(([name]) => name === "release"));
});

test("definite Steel create rejection releases the attempt and never exposes remote error text", async () => {
  for (const status of [400, 401, 402, 403, 404, 409, 422, 429]) {
    const f = fixture(), p = f.provider(); f.client.sessions.create = async () => { throw Object.assign(new Error("secret remote body"), { status }); };
    await assert.rejects(p.create(null, meta), error => error.code === "BROWSER_CREATE_REJECTED" && !error.message.includes("secret")); assert.equal(f.rows.get(meta.creation).state, "rejected");
  }
});

test("registered ownership gates profile reuse and deletion before remote reads or writes", async () => {
  const f = fixture(), p = f.provider(); await p.create(null, meta); await p.close(id);
  await assert.rejects(p.create(profileId, { ...secondMeta, owner: other }), error => error.code === "BROWSER_OWNER_MISMATCH");
  await assert.rejects(p.deleteProfile(profileId, other), error => error.code === "BROWSER_OWNER_MISMATCH");
  await assert.rejects(p.create("11111111-1111-4111-8111-111111111111", secondMeta), error => error.code === "BROWSER_OWNER_MISMATCH");
  await p.deleteProfile(profileId, owner); assert.equal(f.calls.filter(([name]) => name === "delete-profile").length, 1);
});

test("a live or quarantined profile writer blocks a separate paid create", async () => {
  const f = fixture(), p = f.provider(); await p.create(null, meta);
  await assert.rejects(p.create(profileId, secondMeta), error => error.code === "BROWSER_BUSY");
  assert.equal(f.calls.filter(([name]) => name === "create").length, 1);
});

test("a still-uploading or failed profile is retained without creating a replacement", async () => {
  for (const status of ["UPLOADING", "FAILED", "DELETING", "DELETED"]) {
    const f = fixture(), p = f.provider(); await p.create(null, meta); await p.close(id); f.profiles.get(profileId).status = status;
    await assert.rejects(p.create(profileId, secondMeta), error => ["BROWSER_PROFILE_NOT_READY", "BROWSER_PROFILE_UNAVAILABLE"].includes(error.code));
    assert.equal(f.calls.filter(([name]) => name === "create").length, 1); assert.equal(f.rows.get(meta.creation).profileId, profileId);
  }
});

test("status retrieval shares a bounded single-flight read while durable ownership is checked every time", async () => {
  const f = fixture(), p = f.provider(); await p.create(null, meta);
  const response = deferred(), started = deferred(); f.client.sessions.retrieve = async () => { f.calls.push(["retrieve", id]); started.resolve(); return response.promise; };
  const a = p.inspect(id), b = p.inspect(id); await started.promise; response.resolve(copy(f.sessions.get(id))); await Promise.all([a, b]);
  assert.equal(f.calls.filter(([name]) => name === "retrieve").length, 1);
  f.setTime(new Date(start.getTime() + 29999)); await p.inspect(id); assert.equal(f.calls.filter(([name]) => name === "retrieve").length, 1);
  f.setTime(new Date(start.getTime() + 30000)); await p.inspect(id); assert.equal(f.calls.filter(([name]) => name === "retrieve").length, 2);
  f.rows.delete(meta.creation); await assert.rejects(p.inspect(id), error => error.code === "BROWSER_OWNER_MISMATCH");
});

test("a late retrieval cannot revive a closing or closed session", async () => {
  const f = fixture(), p = f.provider(); await p.create(null, meta);
  const response = deferred(), started = deferred(), snapshot = copy(f.sessions.get(id)), retrieve = f.client.sessions.retrieve; let first = true;
  f.client.sessions.retrieve = async key => { if (!first) return retrieve(key); first = false; started.resolve(); return response.promise; };
  const pending = p.inspect(id); await started.promise; await p.close(id); response.resolve(snapshot);
  await assert.rejects(pending, error => ["BROWSER_STATUS_CHANGED", "BROWSER_EXPIRED", "BROWSER_CLOSE_PENDING"].includes(error.code)); assert.equal(f.rows.get(meta.creation).state, "closed");
});

test("ownership changing during remote status prevents attachment and release of the changed identity", async () => {
  const f = fixture(), p = f.provider({ connect: async () => assert.fail("Ownership changed before attachment") }); await p.create(null, meta);
  const response = deferred(), started = deferred(); f.client.sessions.retrieve = async () => { started.resolve(); return response.promise; };
  const pending = p.connect(id); await started.promise; f.rows.get(meta.creation).ownerKey = other; response.resolve(copy(f.sessions.get(id)));
  await assert.rejects(pending, error => error.code === "BROWSER_OWNER_MISMATCH"); assert.ok(!f.calls.some(([name]) => name === "release"));
});

test("durable acknowledgement failure releases the exact confirmed paid session", async () => {
  const f = fixture(), p = f.provider(), update = f.registry.update; f.registry.update = async (key, patch) => { if (patch.sessionId) throw new Error("database offline"); return update(key, patch); };
  await assert.rejects(p.create(null, meta)); assert.equal(f.calls.filter(([name, key]) => name === "release" && key === id).length, 1); assert.equal(f.rows.get(meta.creation).state, "closed");
});

test("failed release preserves closing quarantine and explicit close retries without status reads", async () => {
  const f = fixture(), p = f.provider(); await p.create(null, meta); const release = f.client.sessions.release; f.client.sessions.release = async () => ({ success: false, message: "secret failed release" });
  await assert.rejects(p.close(id), error => !error.message.includes("secret")); assert.equal(f.rows.get(meta.creation).state, "closing");
  await assert.rejects(p.inspect(id), error => error.code === "BROWSER_CLOSE_PENDING"); await assert.rejects(p.connect(id), error => error.code === "BROWSER_CLOSE_PENDING");
  assert.equal((await p.find(meta, "close"))[0].sessionId, id); f.client.sessions.release = release; assert.equal((await p.close(id, owner)).profileSaved, true);
});

test("provider-expired release never claims profile persistence", async () => {
  const f = fixture(), p = f.provider(); await p.create(null, meta); f.client.sessions.release = async () => { throw Object.assign(new Error("secret expiry"), { status: 404 }); };
  assert.equal((await p.close(id)).profileSaved, false); assert.equal(f.rows.get(meta.creation).state, "closed");
});

test("a graceful browser_closed release confirms only a READY profile saved by that exact writer", async () => {
  for (const result of ["saved", "stale-writer", "uploading", "wrong-profile"]) {
    const f = fixture(), p = f.provider({ prepareRelease: async () => {
      f.sessions.get(id).status = "released"; f.sessions.get(id).releaseReason = "browser_closed";
      f.profiles.set(profileId, { id: result === "wrong-profile" ? id : profileId, status: result === "uploading" ? "UPLOADING" : "READY", sourceSessionId: result === "stale-writer" ? profileId : id });
    } });
    await p.create(null, meta); f.client.sessions.release = async () => ({ success: true });
    assert.deepEqual(copy(await p.close(id, owner)), { profileSaved: result === "saved" }, result);
    assert.equal(f.rows.get(meta.creation).state, "closed"); assert.equal(f.rows.get(meta.creation).profileId, profileId);
  }
});

test("release prepares existing pages only after durable quarantine and waits before the paid release", async () => {
  const f = fixture(), started = deferred(), finish = deferred();
  const p = f.provider({ prepareRelease: async key => {
    assert.equal(key, id); assert.equal(f.rows.get(meta.creation).state, "closing");
    assert.ok(!f.calls.some(([name]) => name === "release")); started.resolve(); await finish.promise;
  } });
  await p.create(null, meta); const pending = p.close(id, owner);
  const phase = await Promise.race([started.promise.then(() => "preparing"), pending.then(() => "released")]);
  assert.equal(phase, "preparing", "Existing pages must close before the provider saves their profile.");
  await assert.rejects(p.inspect(id), error => error.code === "BROWSER_CLOSE_PENDING");
  finish.resolve(); assert.equal((await pending).profileSaved, true);
  assert.equal(f.calls.filter(([name]) => name === "release").length, 1);
});

test("page preparation failure still releases the paid browser without exposing callback errors", async () => {
  const f = fixture(); let attempted = false;
  const p = f.provider({ prepareRelease: async () => { attempted = true; throw new Error("secret browser disconnect failure"); } });
  await p.create(null, meta); const outcome = await p.close(id, owner);
  assert.equal(attempted, true); assert.equal(outcome.profileSaved, true);
  assert.equal(f.rows.get(meta.creation).state, "closed"); assert.equal(f.calls.filter(([name]) => name === "release").length, 1);
});

test("synchronously failed page preparation cannot strand the paid browser", async () => {
  const f = fixture(), p = f.provider({ prepareRelease: () => { throw new Error("secret preparation failure"); } });
  await p.create(null, meta); assert.equal((await p.close(id, owner)).profileSaved, true);
  assert.equal(f.rows.get(meta.creation).state, "closed"); assert.equal(f.calls.filter(([name]) => name === "release").length, 1);
});

test("ownership and existing closed state gate page preparation before any callback", async () => {
  const f = fixture(); let preparations = 0;
  const p = f.provider({ prepareRelease: async () => { preparations++; } }); await p.create(null, meta);
  await assert.rejects(p.close(id, other), error => error.code === "BROWSER_OWNER_MISMATCH");
  await assert.rejects(p.close(profileId, owner), error => error.code === "BROWSER_OWNER_MISMATCH");
  assert.equal(preparations, 0); assert.ok(!f.calls.some(([name]) => name === "release"));
  await p.close(id, owner); assert.equal(preparations, 1);
  await p.close(id, owner); assert.equal(preparations, 1);
});

test("successful release remains quarantined until Steel reports the browser terminal", async () => {
  const f = fixture(), started = deferred(), finish = deferred();
  const p = f.provider({ sleep: async () => { started.resolve(); await finish.promise; f.sessions.get(id).status = "released"; f.sessions.get(id).releaseReason = "user_requested"; } });
  await p.create(null, meta); f.client.sessions.release = async () => ({ success: true, message: "Release accepted" });
  f.profiles.get(profileId).status = "READY";
  const pending = p.close(id); const phase = await Promise.race([started.promise.then(() => "waiting"), pending.then(() => "closed")]);
  assert.equal(phase, "waiting", "A release acknowledgement alone cannot mark the paid browser closed.");
  assert.equal(f.rows.get(meta.creation).state, "closing");
  await assert.rejects(p.connect(id), error => error.code === "BROWSER_CLOSE_PENDING");
  finish.resolve(); assert.equal((await pending).profileSaved, true); assert.equal(f.rows.get(meta.creation).state, "closed");
});

test("release acknowledgement without terminal confirmation retains retryable close intent", async () => {
  const f = fixture(), p = f.provider(); await p.create(null, meta); f.client.sessions.release = async () => ({ success: true, message: "Release accepted" });
  f.profiles.get(profileId).status = "READY";
  await assert.rejects(p.close(id), error => error.code === "BROWSER_CLOSE_PENDING"); assert.equal(f.rows.get(meta.creation).state, "closing");
});

test("cleanup cancellation reaches release and awaits its actual settlement before retaining quarantine", async () => {
  const f = fixture(), stop = new AbortController(), started = deferred(), finish = deferred(); let requestSignal, prepareSignal, settled = false;
  const p = f.provider({ prepareRelease: async (_id, signal) => { prepareSignal = signal; } });
  await p.create(null, meta);
  f.client.sessions.release = async (_id, request) => { requestSignal = request.signal; started.resolve(); await finish.promise; throw new Error("private interrupted release"); };
  const outcome = p.close(id, owner, stop.signal).then(value => ({ value }), error => ({ error })).finally(() => { settled = true; });
  await started.promise; stop.abort(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, "Cancellation must not race an unfinished paid release.");
  assert.equal(f.rows.get(meta.creation).state, "closing"); finish.resolve();
  const result = await outcome;
  assert.equal(prepareSignal, stop.signal); assert.equal(requestSignal, stop.signal); assert.equal(result.error?.code, "BROWSER_CLOSE_PENDING");
  assert.doesNotMatch(result.error.message, /private/); assert.ok(!f.calls.some(([name]) => name === "disconnect"));
  await assert.rejects(p.connect(id), error => error.code === "BROWSER_CLOSE_PENDING");
});

test("cleanup cancellation stops release polling and its sleep without clearing paid-close recovery", async () => {
  const f = fixture(), stop = new AbortController(); let reads = 0, sleepSignal;
  const p = f.provider({ sleep: async (_milliseconds, signal) => { sleepSignal = signal; stop.abort(); } });
  await p.create(null, meta); f.client.sessions.release = async (_id, request) => { assert.equal(request.signal, stop.signal); return { success: true }; };
  f.client.sessions.retrieve = async (_id, request) => { reads++; assert.equal(request.signal, stop.signal); return copy(f.sessions.get(id)); };
  await assert.rejects(p.close(id, owner, stop.signal), error => error.code === "BROWSER_CLOSE_PENDING");
  assert.equal(sleepSignal, stop.signal); assert.equal(reads, 1); assert.equal(f.rows.get(meta.creation).state, "closing");
});

test("cleanup cancellation interrupts terminal retrieval and retains the exact session for retry", async () => {
  const f = fixture(), stop = new AbortController(), started = deferred(); let requestSignal;
  const p = f.provider(); await p.create(null, meta);
  f.client.sessions.retrieve = async (_id, request) => {
    requestSignal = request.signal; started.resolve();
    if (!request.signal) throw new Error("Missing cleanup signal");
    return new Promise((_resolve, reject) => request.signal.addEventListener("abort", () => reject(new Error("private retrieval abort")), { once: true }));
  };
  const outcome = p.close(id, owner, stop.signal).then(value => ({ value }), error => ({ error }));
  await started.promise; stop.abort(); const result = await outcome;
  assert.equal(requestSignal, stop.signal); assert.equal(result.error?.code, "BROWSER_CLOSE_PENDING");
  assert.equal(f.rows.get(meta.creation).sessionId, id); assert.equal(f.rows.get(meta.creation).state, "closing");
});

test("cleanup cancellation after confirmed release keeps closure distinct from uncertain profile persistence", async () => {
  for (const phase of ["request", "sleep"]) {
    const f = fixture(), stop = new AbortController(); let reads = 0, profileSignal, sleepSignal;
    const p = f.provider({ sleep: async (_milliseconds, signal) => { sleepSignal = signal; stop.abort(); } }); await p.create(null, meta);
    f.client.profiles.get = async (_id, request) => {
      reads++; profileSignal = request.signal;
      if (phase === "request") { stop.abort(); throw new Error("private profile abort"); }
      return { ...copy(f.profiles.get(profileId)), status: "UPLOADING" };
    };
    assert.deepEqual(copy(await p.close(id, owner, stop.signal)), { profileSaved: false });
    assert.equal(profileSignal, stop.signal); assert.equal(reads, 1);
    if (phase === "sleep") assert.equal(sleepSignal, stop.signal);
    assert.equal(f.rows.get(meta.creation).state, "closed"); assert.equal(f.rows.get(meta.creation).profileId, profileId);
    assert.equal(f.calls.filter(([name]) => name === "disconnect").length, 1);
  }
});

test("an elapsed cleanup deadline during page preparation awaits settlement and cannot send a new release", async () => {
  const f = fixture(), stop = new AbortController(), started = deferred(), finish = deferred(); let prepareSignal, settled = false;
  const p = f.provider({ prepareRelease: async (_id, signal) => { prepareSignal = signal; started.resolve(); await finish.promise; } }); await p.create(null, meta);
  const outcome = p.close(id, owner, stop.signal).then(value => ({ value }), error => ({ error })).finally(() => { settled = true; });
  await started.promise; stop.abort(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false); finish.resolve(); const result = await outcome;
  assert.equal(prepareSignal, stop.signal); assert.equal(result.error?.code, "BROWSER_CLOSE_PENDING"); assert.equal(f.rows.get(meta.creation).state, "closing");
  assert.ok(!f.calls.some(([name]) => name === "release"));
});

test("the default cleanup polling delay is aborted immediately for release and profile checks", async () => {
  for (const phase of ["release", "profile"]) {
    const f = fixture(), p = f.provider({ sleep: undefined }), stop = new AbortController(), started = deferred(); let reads = 0;
    await p.create(null, meta);
    if (phase === "release") {
      f.client.sessions.release = async () => ({ success: true });
      f.client.sessions.retrieve = async () => { reads++; started.resolve(); return copy(f.sessions.get(id)); };
    } else {
      f.client.profiles.get = async () => { reads++; started.resolve(); return { ...copy(f.profiles.get(profileId)), status: "UPLOADING" }; };
    }
    const outcome = p.close(id, owner, stop.signal).then(value => ({ value }), error => ({ error }));
    await started.promise; await new Promise(resolve => setImmediate(resolve));
    const abortedAt = performance.now(); f.setTime(new Date(start.getTime() + 60000)); stop.abort(); const result = await outcome;
    assert.ok(performance.now() - abortedAt < 1000, "Cancellation must clear the two-second polling timer without waiting for it.");
    assert.equal(reads, 1);
    if (phase === "release") { assert.equal(result.error?.code, "BROWSER_CLOSE_PENDING"); assert.equal(f.rows.get(meta.creation).state, "closing"); }
    else { assert.deepEqual(copy(result.value), { profileSaved: false }); assert.equal(f.rows.get(meta.creation).state, "closed"); }
  }
});

test("a cleanup status signal neither shares nor cancels an unrelated in-flight read", async () => {
  const f = fixture(), p = f.provider(), stop = new AbortController(), started = deferred(), finish = deferred(); let reads = 0, cleanupSignal;
  await p.create(null, meta);
  f.client.sessions.retrieve = async (_id, request) => {
    if (++reads === 1) { started.resolve(); await finish.promise; return copy(f.sessions.get(id)); }
    cleanupSignal = request.signal;
    return new Promise((_resolve, reject) => request.signal.addEventListener("abort", () => reject(new Error("Stopped")), { once: true }));
  };
  const ordinary = p.inspect(id); await started.promise;
  const cleanup = p.inspect(id, stop.signal).then(value => ({ value }), error => ({ error }));
  await new Promise(resolve => setImmediate(resolve)); stop.abort(); const cancelled = await cleanup;
  assert.equal(cleanupSignal, stop.signal); assert.equal(cancelled.error?.code, "BROWSER_CANCELLED");
  finish.resolve(); assert.equal((await ordinary).state, "running"); assert.equal(reads, 2);
});

test("viewer and CDP URLs bind exact Steel origins and tokens to the registered session", async () => {
  const urls = loadModule("lib/steel-browser.ts");
  assert.equal(urls.steelLiveViewUrl(`https://api.steel.dev/v1/sessions/${id}/player/opaque.token`, id), `https://api.steel.dev/v1/sessions/${id}/player/opaque.token`);
  assert.equal(urls.steelCdpUrl(`wss://connect.steel.dev/?sessionId=${id}&token=opaque.token`, id), `wss://connect.steel.dev/?sessionId=${id}&token=opaque.token`);
  for (const value of [`https://api.steel.dev.evil.test/v1/sessions/${id}/player/token`, `https://user@api.steel.dev/v1/sessions/${id}/player/token`, `https://api.steel.dev/v1/sessions/${id}/player/`, `https://api.steel.dev/v1/sessions/${profileId}/player/token`, `https://api.steel.dev/v1/sessions/${id}/player/token?redirect=https://evil.test`, `https://api.steel.dev/v1/sessions/${id}/player/token#x`]) assert.throws(() => urls.steelLiveViewUrl(value, id));
  for (const value of [`ws://connect.steel.dev/?sessionId=${id}&token=x`, `wss://connect.steel.dev.evil.test/?sessionId=${id}&token=x`, `wss://connect.steel.dev/?sessionId=${id}`, `wss://connect.steel.dev/?sessionId=${profileId}&token=x`, `wss://connect.steel.dev/?sessionId=${id}&token=x&token=y`, `wss://connect.steel.dev/?sessionId=${id}&token=x&apiKey=secret`]) assert.throws(() => urls.steelCdpUrl(value, id));
});

test("invalid bearer URLs close the acknowledged browser before any CDP connection", async () => {
  const f = fixture(), p = f.provider(), h = await p.create(null, meta); f.sessions.get(id).debugUrl = `https://api.steel.dev/v1/sessions/${profileId}/player/token`;
  await assert.rejects(h.viewer(), error => error.code === "BROWSER_VIEWER_INVALID"); assert.equal(f.rows.get(meta.creation).state, "closed"); assert.ok(!f.calls.some(([name]) => name === "connect"));
});

test("attached viewer never outlives the durable ownership of its session", async () => {
  const f = fixture(), p = f.provider(), h = await p.create(null, meta); await h.viewer(); f.rows.get(meta.creation).ownerKey = other;
  await assert.rejects(h.viewer(), error => error.code === "BROWSER_OWNER_MISMATCH"); assert.ok(!f.calls.some(([name]) => name === "release"));
});

test("idle cleanup and hard deadline release only registered sessions under an available operation lease", async () => {
  const f = fixture(), p = f.provider(); const h = await p.create(null, meta); assert.equal(h.closeAt.getTime(), start.getTime() + 1020000);
  f.setTime(new Date(start.getTime() + 599999)); assert.equal((await p.reconcile()).closed, 0);
  f.setTime(new Date(start.getTime() + 600000)); assert.equal((await p.reconcile()).closed, 1);
  const g = fixture(), q = g.provider({ withCleanupLease: async () => false }); await q.create(null, meta); g.setTime(new Date(start.getTime() + 1020000));
  const outcome = await q.reconcile(); assert.equal(outcome.closed, 0); assert.equal(g.rows.get(meta.creation).lastActivityAt.getTime(), start.getTime());
  const r = g.provider(); await r.recordActivity(id, new Date(start.getTime() + 1019999)); assert.equal((await r.reconcile()).closed, 1);
});

test("a one-record reconciliation step leaves the next durable reservation for the following step", async () => {
  const f = fixture(), p = f.provider(); f.client.sessions.create = async () => { throw new Error("lost acknowledgement"); };
  await assert.rejects(p.create(null, meta)); await assert.rejects(p.create(null, secondMeta));
  f.setTime(new Date(start.getTime() + 1280000));
  assert.deepEqual(copy(await p.reconcile(1)), { checked: 1, closed: 1, uncertain: 0, failed: 0 });
  assert.equal(f.rows.get(meta.creation).state, "closed"); assert.equal(f.rows.get(secondMeta.creation).state, "uncertain");
  assert.deepEqual(copy(await p.reconcile(1)), { checked: 1, closed: 1, uncertain: 0, failed: 0 });
  assert.equal(f.rows.get(secondMeta.creation).state, "closed");
});

test("reconciliation clamps requested batch size to one or two and defaults to two", async () => {
  for (const [limit, expected] of [[undefined, 2], [0, 1], [-1, 1], [1.9, 1], [2, 2], [9, 2], [Infinity, 2], [NaN, 2]]) {
    const f = fixture(), p = f.provider(); f.client.sessions.create = async () => { throw new Error("lost acknowledgement"); };
    await assert.rejects(p.create(null, meta)); await assert.rejects(p.create(null, secondMeta)); f.setTime(new Date(start.getTime() + 1280000));
    const outcome = await p.reconcile(limit); assert.equal(outcome.checked, expected); assert.equal(outcome.closed, expected);
    assert.equal([...f.rows.values()].filter(row => row.state === "closed").length, expected);
  }
});

test("Steel SDK sends one paid-create request even when the server requests a retry", async t => {
  let count = 0; const server = createServer((req, res) => { count++; res.writeHead(502, { "Content-Type": "application/json", "x-should-retry": "true" }); res.end('{"error":"Bad Gateway","message":"synthetic"}'); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(() => new Promise(resolve => server.close(resolve)));
  const client = new Steel({ steelAPIKey: "synthetic-test-key", baseURL: `http://127.0.0.1:${server.address().port}`, maxRetries: 0, timeout: 1000 });
  await assert.rejects(client.sessions.create({ persistProfile: true }, { maxRetries: 0 })); assert.equal(count, 1);
});
