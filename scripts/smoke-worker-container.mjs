import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const execute = promisify(execFile);
const ownerLabel = "dev.aevlo.worker-smoke";
const defaults = { build: 600_000, command: 15_000, startup: 30_000, request: 2_000, cleanup: 10_000, poll: 250 };

// Resolve packages and exercise native image assets only. No browser launch,
// routine registration, database connection, website request, or provider call.
const runtimeProbe = String.raw`
import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, sep } from 'node:path';
try {
  const require = createRequire(resolve('package.json'));
  const uidLine = (await readFile('/proc/1/status', 'utf8')).split('\n').find(line => line.startsWith('Uid:'));
  const uid = Number(uidLine?.trim().split(/\s+/)[2]);
  if (!Number.isSafeInteger(uid) || uid <= 0 || typeof process.getuid !== 'function' || process.getuid() <= 0) throw new Error();
  if (process.env.NODE_ENV !== 'production' || process.env.AEVLO_WORKER_JOBS_ENABLED !== '0') throw new Error();
  for (const name of ['inngest', 'playwright', 'sharp', 'postgres', '@neondatabase/serverless', 'steel-sdk', '@openai/agents', 'openai', '@composio/core', '@e2b/desktop']) require.resolve(name);
  await access(resolve('build/worker/index.mjs'), constants.R_OK);
  const { chromium } = await import('playwright');
  const browserRoot = resolve(process.env.PLAYWRIGHT_BROWSERS_PATH || '/ms-playwright');
  const executable = resolve(chromium.executablePath());
  if (!executable.startsWith(browserRoot + sep)) throw new Error();
  await access(executable, constants.X_OK);
  const { default: sharp } = await import('sharp');
  const image = await sharp({ create: { width: 1, height: 1, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer();
  if (!image.length) throw new Error();
  console.log(JSON.stringify({ nonRoot: true, productionDependencies: true, browserAssets: true }));
} catch {
  console.error('Worker runtime asset verification failed.');
  process.exitCode = 1;
}
`;

class SmokeError extends Error {
  constructor(message, code) { super(message); this.name = "WorkerContainerSmokeError"; this.code = code; }
}

function dockerEnvironment(environment) {
  // HOME/USERPROFILE retain context discovery; SSH_AUTH_SOCK retains SSH-based
  // contexts. Keep Docker endpoint/TLS settings, never arbitrary DOCKER_* vars
  // such as inline credentials or application/service environment values.
  const allowed = new Set([
    "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR",
    "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
    "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "SSH_AUTH_SOCK",
    "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_HOST", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH", "DOCKER_API_VERSION",
  ]);
  return Object.fromEntries(Object.keys(environment).filter((key) => allowed.has(key.toUpperCase()))
    .map((key) => [key, environment[key]]).filter(([, value]) => typeof value === "string"));
}

function interrupted() { return new SmokeError("Worker container smoke interrupted.", "interrupted"); }

// Bound injected dependencies too: the default execFile timeout kills the
// client, while this deadline also bounds a runner/fetch that ignores signals.
async function bounded(operation, timeout, signal, message, code) {
  if (signal?.aborted) throw interrupted();
  const controller = new AbortController();
  let timer;
  let onAbort;
  const deadline = new Promise((_, reject) => {
    onAbort = () => { controller.abort(); reject(interrupted()); };
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      controller.abort();
      reject(new SmokeError(message, code));
    }, timeout);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => operation(controller.signal)), deadline]);
  } catch (error) {
    if (signal?.aborted) throw interrupted();
    if (error instanceof SmokeError) throw error;
    throw new SmokeError(message, code);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function parseJson(text, message, code) {
  try { return JSON.parse(text); } catch { throw new SmokeError(message, code); }
}

function ownsContainer(container, name, token) {
  return container?.Name === `/${name}` && /^[a-f0-9]{64}$/.test(container?.Id)
    && container?.Config?.Labels?.[ownerLabel] === token;
}

function containerAddress(container) {
  const ports = container?.NetworkSettings?.Ports?.["3001/tcp"];
  if (container?.State?.Running !== true || !Array.isArray(ports) || ports.length !== 1
    || ports[0].HostIp !== "127.0.0.1" || !/^[0-9]{1,5}$/.test(ports[0].HostPort)
    || Number(ports[0].HostPort) < 1 || Number(ports[0].HostPort) > 65535) {
    throw new SmokeError("Worker container state or loopback port is invalid.", "container");
  }
  return `http://127.0.0.1:${ports[0].HostPort}`;
}

/** Build the actual project Dockerfile and smoke its no-jobs runtime.
 * commandRunner follows promisified execFile(executable, args, options).
 * fetchImpl follows fetch(url, options). Only these external boundaries are
 * replaceable; the orchestration, validation, deadlines, and cleanup are real.
 */
export async function smokeWorkerContainer({ projectRoot = root, commandRunner = execute,
  fetchImpl = globalThis.fetch, environment = process.env, signal, timeouts = {} } = {}) {
  const limits = { ...defaults, ...timeouts };
  for (const key of Object.keys(defaults)) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] <= 0 || limits[key] > defaults[key]) {
      throw new SmokeError("Worker container smoke deadline is invalid.", "configuration");
    }
  }
  const project = resolve(projectRoot);
  const env = dockerEnvironment(environment);
  const token = randomUUID();
  const name = `aevlo-worker-smoke-${token}`;
  const image = `aevlo-worker-smoke:${token}`;
  let startupAttempted = false;
  let startupCompleted = false;
  let failure;

  const command = (args, message, code, timeout = limits.command, commandSignal = signal) => bounded(
    (localSignal) => commandRunner("docker", args, { cwd: project, env, shell: false, windowsHide: true,
      timeout, killSignal: "SIGKILL", maxBuffer: 1024 * 1024, encoding: "utf8", signal: localSignal }),
    timeout, commandSignal, message, code,
  );
  const inspect = async (target, timeout, inspectionSignal = signal) => {
    const result = await command(["inspect", "--format", "{{json .}}", target],
      "Worker container inspection failed.", "container", timeout, inspectionSignal);
    return parseJson(result.stdout, "Worker container inspection is invalid.", "container");
  };

  const cleanup = async () => {
    // Listing an exact run name distinguishes 'never created' from daemon
    // errors without parsing or disclosing Docker's diagnostic output.
    const deadline = Date.now() + limits.cleanup;
    const remaining = () => {
      const value = deadline - Date.now();
      if (value <= 0) throw new SmokeError("Worker container cleanup timed out.", "cleanup");
      return Math.min(limits.command, value);
    };
    while (Date.now() < deadline) {
      const result = await command(["container", "ls", "--all", "--filter", `name=^/${name}$`, "--format", "{{json .ID}}"],
        "Worker container cleanup inspection failed.", "cleanup", remaining(), null);
      const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
      if (lines.length > 1) throw new SmokeError("Worker container cleanup ownership is ambiguous.", "ownership");
      if (lines.length === 0) {
        // A failed/aborted run client can race the daemon's container creation.
        // Watch the whole budget when its creation outcome is unknown. A
        // completed run has already proved creation, so absence is conclusive.
        if (startupCompleted) return;
        const delay = Math.min(limits.poll, deadline - Date.now());
        if (delay <= 0) return;
        await new Promise((done) => setTimeout(done, delay));
        continue;
      }
      const candidate = parseJson(lines[0], "Worker container cleanup inspection is invalid.", "cleanup");
      if (typeof candidate !== "string" || !/^[a-f0-9]{12,64}$/.test(candidate)) {
        throw new SmokeError("Worker container cleanup inspection is invalid.", "cleanup");
      }
      const container = await inspect(candidate, remaining(), null);
      if (!ownsContainer(container, name, token) || !container.Id.startsWith(candidate)) {
        throw new SmokeError("Worker container cleanup ownership check failed.", "ownership");
      }
      await command(["rm", "--force", container.Id], "Worker container cleanup failed.", "cleanup", remaining(), null);
      return;
    }
    // Repeated successful empty listings through the observation budget mean
    // no container was observed; they are not a failed cleanup command.
  };

  const request = (url, method, timeout, readHealth = false) => bounded(async (requestSignal) => {
    const response = await fetchImpl(url, { method, redirect: "error", signal: requestSignal });
    if (readHealth && response.status === 200) {
      const body = await response.text();
      if (body.length > 4096) throw new SmokeError("Worker health contract is invalid.", "health-contract");
      const value = parseJson(body, "Worker health contract is invalid.", "health-contract");
      if (!value || Array.isArray(value) || Object.keys(value).length !== 3 || value.status !== "ok"
        || value.service !== "aevlo-worker" || value.jobsEnabled !== false) {
        throw new SmokeError("Worker health contract is invalid.", "health-contract");
      }
    } else {
      await response.body?.cancel();
    }
    return response.status;
  }, timeout, signal, "Worker HTTP request failed or timed out.", "request");

  try {
    await command(["build", "--file", resolve(project, "Dockerfile"), "--tag", image, project],
      "Worker Docker image build failed or timed out.", "build", limits.build);
    startupAttempted = true;
    await command(["run", "--detach", "--name", name, "--label", `${ownerLabel}=${token}`,
      "--publish", "127.0.0.1::3001", "--env", "AEVLO_WORKER_JOBS_ENABLED=0", image],
    "Worker container startup failed or timed out.", "startup");
    startupCompleted = true;
    const container = await inspect(name, limits.command);
    if (!ownsContainer(container, name, token)) throw new SmokeError("Worker container ownership check failed.", "ownership");
    const address = containerAddress(container);
    const deadline = Date.now() + limits.startup;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new SmokeError("Worker container HTTP startup timed out.", "startup");
      try {
        if (await request(`${address}/health`, "GET", Math.min(limits.request, remaining), true) === 200) break;
      } catch (error) {
        if (error.code !== "request") throw error;
      }
      await bounded(() => new Promise((done) => setTimeout(done, Math.min(limits.poll, Math.max(1, deadline - Date.now())))),
        Math.max(1, deadline - Date.now()) + 1, signal, "Worker container HTTP startup timed out.", "startup");
    }
    for (const method of ["GET", "POST", "PUT"]) {
      if (await request(`${address}/api/inngest`, method, limits.request) !== 503) {
        throw new SmokeError("Worker Inngest endpoint accepted work with jobs disabled.", "inngest");
      }
    }
    const probe = await command(["exec", container.Id, "node", "--input-type=module", "-e", runtimeProbe],
      "Worker container runtime verification failed or timed out.", "runtime");
    const verified = parseJson(probe.stdout, "Worker container runtime verification is invalid.", "runtime");
    if (!verified || Object.keys(verified).length !== 3 || verified.nonRoot !== true
      || verified.productionDependencies !== true || verified.browserAssets !== true) {
      throw new SmokeError("Worker container runtime verification failed.", "runtime");
    }
  } catch (error) {
    failure = error instanceof SmokeError ? error : new SmokeError("Worker container smoke failed.", "smoke");
  } finally {
    if (startupAttempted) {
      try { await cleanup(); } catch (error) {
        const cleanupFailure = error instanceof SmokeError ? error : new SmokeError("Worker container cleanup failed.", "cleanup");
        failure = failure ? new SmokeError(`${failure.message} ${cleanupFailure.message}`, failure.code) : cleanupFailure;
      }
    }
  }
  // Cleanup deliberately ignores the parent signal so it can finish removal,
  // but a signal received there must still determine the final smoke outcome.
  if (signal?.aborted && failure?.code !== "interrupted") {
    failure = new SmokeError(`${interrupted().message}${failure ? ` ${failure.message}` : ""}`, "interrupted");
  }
  if (failure) throw failure;
  return { health: "ok", jobsEnabled: false, nonRoot: true, productionDependencies: true, browserAssets: true };
}

async function main() {
  if (process.argv.length !== 2) {
    console.error("Usage: node scripts/smoke-worker-container.mjs");
    process.exitCode = 1;
    return;
  }
  const controller = new AbortController();
  let receivedSignal;
  const handlers = ["SIGINT", "SIGTERM"].map((signalName) => {
    const handler = () => { receivedSignal ??= signalName; controller.abort(); };
    process.on(signalName, handler);
    return [signalName, handler];
  });
  try {
    console.log(JSON.stringify(await smokeWorkerContainer({ signal: controller.signal })));
  } catch (error) {
    console.error(error instanceof SmokeError ? error.message : "Worker container smoke failed.");
    process.exitCode = receivedSignal === "SIGINT" ? 130 : receivedSignal === "SIGTERM" ? 143 : 1;
  } finally {
    for (const [signalName, handler] of handlers) process.removeListener(signalName, handler);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
