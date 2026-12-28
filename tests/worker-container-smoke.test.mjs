import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { smokeWorkerContainer } from "../scripts/smoke-worker-container.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const id = "a".repeat(64);
const health = { status: "ok", service: "aevlo-worker", jobsEnabled: false };
const runtime = { nonRoot: true, productionDependencies: true, browserAssets: true };

function fixture(overrides = {}) {
  const commands = [];
  const requests = [];
  let containerName;
  let owner;
  const inspect = () => ({
    Id: id, Name: `/${containerName}`, State: { Running: true },
    Config: { Labels: { "dev.aevlo.worker-smoke": owner } },
    NetworkSettings: { Ports: { "3001/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] } },
    ...overrides.inspect,
  });
  const commandRunner = async (executable, args, options) => {
    commands.push({ executable, args, options });
    if (args[0] === "run") {
      containerName = args[args.indexOf("--name") + 1];
      owner = args[args.indexOf("--label") + 1].split("=")[1];
    }
    const custom = await overrides.command?.(args, options);
    if (custom !== undefined) return custom;
    if (args[0] === "inspect") return { stdout: JSON.stringify(inspect()), stderr: "" };
    if (args[0] === "exec") return { stdout: JSON.stringify(runtime), stderr: "" };
    if (args[0] === "container" && args[1] === "ls") return { stdout: `${JSON.stringify(id.slice(0, 12))}\n`, stderr: "" };
    return { stdout: args[0] === "run" ? `${id}\n` : "", stderr: "" };
  };
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    if (overrides.fetch) return overrides.fetch(url, options);
    return new Response(JSON.stringify(health), { status: url.endsWith("/health") ? 200 : 503 });
  };
  const run = (options = {}) => smokeWorkerContainer({ projectRoot: root, commandRunner, fetchImpl,
    environment: { PATH: "os-path", HOME: "docker-home", USERPROFILE: "windows-home", SystemRoot: "windows",
      DOCKER_CONTEXT: "desktop-linux", DOCKER_CONFIG: "docker-config", DOCKER_HOST: "unix:///docker.sock",
      DOCKER_TLS_VERIFY: "1", DOCKER_CERT_PATH: "docker-certs", SSH_AUTH_SOCK: "ssh-agent",
      DATABASE_URL: "private-db", OPENAI_API_KEY: "private-key", INNGEST_SIGNING_KEY: "private-signing",
      NODE_OPTIONS: "--require private-preload.cjs", DOCKER_AUTH_CONFIG: "private-auth", HTTP_PROXY: "private-proxy",
      AEVLO_WORKER_JOBS_ENABLED: "1", DOCKER_UNRELATED_SECRET: "private-secret" },
    timeouts: { build: 1000, command: 1000, startup: 1000, request: 1000, cleanup: 1000, poll: 1 }, ...options });
  return { commands, requests, run };
}

// Break caught: building a different context, enabling jobs, inheriting secrets,
// or publishing the worker to every network interface.
test("the smoke builds the project Dockerfile and starts an isolated no-jobs container", async () => {
  const f = fixture();
  assert.deepEqual(await f.run(), { health: "ok", jobsEnabled: false, nonRoot: true, productionDependencies: true, browserAssets: true });
  const build = f.commands.find(({ args }) => args[0] === "build");
  assert.equal(build.executable, "docker");
  assert.deepEqual(build.args.slice(0, 4), ["build", "--file", resolve(root, "Dockerfile"), "--tag"]);
  assert.equal(build.args.at(-1), root);
  const run = f.commands.find(({ args }) => args[0] === "run");
  assert.match(run.args[run.args.indexOf("--name") + 1], /^aevlo-worker-smoke-[a-f0-9-]{36}$/);
  assert.match(run.args[run.args.indexOf("--label") + 1], /^dev\.aevlo\.worker-smoke=[a-f0-9-]{36}$/);
  assert.deepEqual(run.args.slice(run.args.indexOf("--publish"), run.args.indexOf("--publish") + 2), ["--publish", "127.0.0.1::3001"]);
  assert.deepEqual(run.args.filter((arg, index) => run.args[index - 1] === "--env"), ["AEVLO_WORKER_JOBS_ENABLED=0"]);
  assert.equal(run.args.at(-1), build.args[4]);
  assert.ok(!run.args.includes("--env-file"));
  for (const { options } of f.commands) {
    assert.equal(options.shell, false);
    assert.equal(options.cwd, root);
    assert.ok(options.timeout > 0 && options.timeout <= 1000);
    assert.deepEqual(options.env, { PATH: "os-path", HOME: "docker-home", USERPROFILE: "windows-home", SystemRoot: "windows",
      DOCKER_CONTEXT: "desktop-linux", DOCKER_CONFIG: "docker-config", DOCKER_HOST: "unix:///docker.sock",
      DOCKER_TLS_VERIFY: "1", DOCKER_CERT_PATH: "docker-certs", SSH_AUTH_SOCK: "ssh-agent" });
  }
  assert.deepEqual(f.commands.filter(({ args }) => args[0] === "exec").map(({ args }) => args.slice(0, 5)), [["exec", id, "node", "--input-type=module", "-e"]]);
  assert.deepEqual(f.commands.filter(({ args }) => args[0] === "rm").map(({ args }) => args), [["rm", "--force", id]]);
  assert.ok(!f.commands.some(({ args }) => args.includes("logs") || args.includes("rmi") || args.includes("prune")));
});

// Break caught: a false health success or missing any disabled execution method.
test("health is exact and GET POST PUT all reject Inngest work", async () => {
  const f = fixture();
  await f.run();
  assert.deepEqual(f.requests.map(({ url, options }) => [url, options.method]), [
    ["http://127.0.0.1:49152/health", "GET"],
    ["http://127.0.0.1:49152/api/inngest", "GET"],
    ["http://127.0.0.1:49152/api/inngest", "POST"],
    ["http://127.0.0.1:49152/api/inngest", "PUT"],
  ]);
  for (const { options } of f.requests) {
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.body, undefined);
    assert.equal(options.headers, undefined);
  }
});

for (const body of [{ ...health, jobsEnabled: true }, { ...health, secret: "private-response" }, { status: "ok" }]) {
  test(`an incorrect health contract is rejected (${Object.keys(body).join(",")})`, async () => {
    const f = fixture({ fetch: async () => new Response(JSON.stringify(body)) });
    await assert.rejects(f.run(), /health contract/);
    assert.equal(f.commands.filter(({ args }) => args[0] === "rm").length, 1);
  });
}

for (const method of ["GET", "POST", "PUT"]) {
  test(`an enabled ${method} Inngest endpoint fails the smoke`, async () => {
    const f = fixture({ fetch: async (url, options) => new Response(JSON.stringify(health), {
      status: url.endsWith("/health") ? 200 : options.method === method ? 200 : 503,
    }) });
    await assert.rejects(f.run(), /Inngest/);
    assert.equal(f.commands.filter(({ args }) => args[0] === "rm").length, 1);
  });
}

for (const invalid of [
  { State: { Running: false } },
  { NetworkSettings: { Ports: { "3001/tcp": [{ HostIp: "0.0.0.0", HostPort: "49152" }] } } },
  { NetworkSettings: { Ports: { "3001/tcp": [{ HostIp: "127.0.0.1", HostPort: "not-a-port" }] } } },
]) {
  test("an invalid container state or published address cannot become an HTTP target", async () => {
    const f = fixture({ inspect: invalid });
    await assert.rejects(f.run(), /container/);
    assert.equal(f.requests.length, 0);
    assert.equal(f.commands.filter(({ args }) => args[0] === "rm").length, 1);
  });
}

test("cleanup refuses a container that lacks this run's ownership label", async () => {
  const f = fixture({ inspect: { Config: { Labels: { "dev.aevlo.worker-smoke": "another-run" } } } });
  await assert.rejects(f.run(), /ownership/);
  assert.equal(f.commands.filter(({ args }) => args[0] === "rm").length, 0);
});

for (const args0 of ["build", "run", "exec"]) {
  test(`${args0} failures are sanitized and clean up only after container startup was attempted`, async () => {
    const f = fixture({ command: (args) => {
      if (args[0] === args0) throw Object.assign(new Error("private-key private-db"), { stdout: "private-output", stderr: "private-log" });
    } });
    await assert.rejects(f.run(), (error) => {
      assert.ok(!String(error).includes("private"));
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.equal(f.commands.filter(({ args }) => args[0] === "rm").length, args0 === "build" ? 0 : 1);
  });
}

test("a missing container after failed startup never causes broad cleanup", async () => {
  const f = fixture({ command: (args) => {
    if (args[0] === "run") throw new Error("private daemon detail");
    if (args[0] === "container") return { stdout: "", stderr: "" };
  } });
  await assert.rejects(f.run({ timeouts: { cleanup: 35 } }), /startup/);
  assert.equal(f.commands.filter(({ args }) => args[0] === "rm").length, 0);
});

test("cleanup catches creation after a timed-out run beyond three empty inspections", async () => {
  let emptyInspections = 0;
  const f = fixture({ command: (args) => {
    if (args[0] === "run") return new Promise(() => {});
    // Make the daemon lag by four polls even under a heavily loaded runner.
    if (args[0] === "container" && emptyInspections < 4) {
      emptyInspections++;
      return { stdout: "", stderr: "" };
    }
  } });
  await assert.rejects(f.run({ timeouts: { command: 10, cleanup: 1000, poll: 1 } }), /startup/);
  assert.equal(emptyInspections, 4);
  assert.deepEqual(f.commands.filter(({ args }) => args[0] === "rm").map(({ args }) => args), [["rm", "--force", id]]);
});

test("an incomplete startup watches its cleanup budget without treating absence as cleanup failure", async () => {
  const f = fixture({ command: (args) => {
    if (args[0] === "run") throw new Error("private startup detail");
    if (args[0] === "container") return { stdout: "", stderr: "" };
  } });
  const started = Date.now();
  await assert.rejects(f.run({ timeouts: { cleanup: 50, poll: 1 } }), (error) => {
    assert.equal(error.code, "startup");
    assert.ok(!/cleanup/.test(error.message));
    return true;
  });
  assert.ok(Date.now() - started >= 50, "A missing container must be watched for the whole cleanup budget.");
  assert.equal(f.commands.filter(({ args }) => args[0] === "rm").length, 0);
});

for (const invalid of [{ ...runtime, nonRoot: false }, { ...runtime, productionDependencies: false }, { ...runtime, browserAssets: false }, {}]) {
  test("the runtime probe cannot certify missing production or non-root guarantees", async () => {
    const f = fixture({ command: (args) => args[0] === "exec" ? { stdout: JSON.stringify(invalid), stderr: "" } : undefined });
    await assert.rejects(f.run(), /runtime/);
    assert.equal(f.commands.filter(({ args }) => args[0] === "rm").length, 1);
  });
}

test("a transient connection refusal is retried within the startup deadline", async () => {
  let attempts = 0;
  const f = fixture({ fetch: async (url) => {
    if (url.endsWith("/health") && attempts++ === 0) throw new Error("private connection detail");
    return new Response(JSON.stringify(health), { status: url.endsWith("/health") ? 200 : 503 });
  } });
  await f.run();
  assert.equal(attempts, 2);
});

test("a hanging request stops at the startup deadline and cleans up", async () => {
  const f = fixture({ fetch: () => new Promise(() => {}) });
  await assert.rejects(f.run({ timeouts: { startup: 35, request: 10, poll: 1 } }), /startup/);
  assert.equal(f.commands.filter(({ args }) => args[0] === "rm").length, 1);
});

test("a hanging Docker command is bounded and leaves a cleanup path", async () => {
  const f = fixture({ command: (args) => args[0] === "run" ? new Promise(() => {}) : undefined });
  await assert.rejects(f.run({ timeouts: { command: 15 } }), /startup/);
  assert.equal(f.commands.filter(({ args }) => args[0] === "rm").length, 1);
});

test("abort during startup still removes the owned container without an aborted cleanup signal", async () => {
  const controller = new AbortController();
  const f = fixture({ fetch: () => { controller.abort(new Error("private signal detail")); return new Promise(() => {}); } });
  await assert.rejects(f.run({ signal: controller.signal }), /interrupted/);
  const cleanup = f.commands.find(({ args }) => args[0] === "rm");
  assert.ok(cleanup);
  assert.equal(cleanup.options.signal.aborted, false);
});

for (const stage of ["container", "rm"]) {
  test(`an interruption during cleanup ${stage} finishes removal and rejects success`, async () => {
    const controller = new AbortController();
    const f = fixture({ command: (args) => {
      if (args[0] === stage) controller.abort(new Error("private signal detail"));
    } });
    await assert.rejects(f.run({ signal: controller.signal }), (error) => {
      assert.equal(error.code, "interrupted");
      assert.match(error.message, /interrupted/);
      assert.ok(!/private/.test(String(error)));
      return true;
    });
    const removal = f.commands.filter(({ args }) => args[0] === "rm");
    assert.deepEqual(removal.map(({ args }) => args), [["rm", "--force", id]]);
    assert.equal(removal[0].options.signal.aborted, false);
  });
}

test("cleanup failure is reported without exposing daemon output", async () => {
  const f = fixture({ command: (args) => {
    if (args[0] === "rm") throw new Error("private daemon log");
  } });
  await assert.rejects(f.run(), (error) => /cleanup/.test(error.message) && !/private/.test(String(error)));
});

test("each run owns a distinct name image and label", async () => {
  const a = fixture(); const b = fixture();
  await a.run(); await b.run();
  const ar = a.commands.find(({ args }) => args[0] === "run").args;
  const br = b.commands.find(({ args }) => args[0] === "run").args;
  assert.notEqual(ar[ar.indexOf("--name") + 1], br[br.indexOf("--name") + 1]);
  assert.notEqual(ar[ar.indexOf("--label") + 1], br[br.indexOf("--label") + 1]);
  assert.notEqual(ar.at(-1), br.at(-1));
});

test("building the Docker environment does not read application secret values", async () => {
  const f = fixture();
  const environment = { PATH: "docker-path", HOME: "docker-home", DOCKER_CONTEXT: "desktop-linux",
    get DATABASE_URL() { assert.fail("Application secrets must not be read."); },
    get NODE_OPTIONS() { assert.fail("Application preload configuration must not be read."); },
  };
  assert.equal((await f.run({ environment })).health, "ok");
  assert.deepEqual(f.commands[0].options.env, { PATH: "docker-path", HOME: "docker-home", DOCKER_CONTEXT: "desktop-linux" });
});

test("importing the smoke CLI performs no Docker work", async () => {
  const url = pathToFileURL(resolve(root, "scripts/smoke-worker-container.mjs")).href;
  const result = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(url)}); console.log('import-only');`], {
    cwd: root, env: {}, timeout: 5000, windowsHide: true,
  });
  assert.equal(result.stdout.trim(), "import-only");
  assert.equal(result.stderr, "");
});
