import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/deploy-worker-cloud-run.ps1", import.meta.url));
const shell = process.platform === "win32" ? "powershell.exe" : "pwsh";
const environment = Object.fromEntries(["SystemRoot", "WINDIR", "TEMP", "TMP", "PATH"]
  .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));

function preview(...parameters) {
  return spawnSync(shell, ["-NoProfile", "-NonInteractive", "-File", script, "-ProjectId", "demo-project", ...parameters], {
    encoding: "utf8", windowsHide: true, timeout: 30_000, env: environment,
  });
}

test("Cloud Run deployment defaults to a dry run with pinned worker secret references", (t) => {
  const result = preview("-ImageTag", "v1.2.3");
  if (result.error?.code === "ENOENT") return t.skip(`${shell} is unavailable`);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const [notice, build, push, deploy] = result.stdout.trim().split(/\r?\n/);
  const image = "asia-south1-docker.pkg.dev/demo-project/aevlo/aevlo-worker:v1.2.3";
  assert.match(notice, /^Dry run/);
  assert.equal(build, `docker build --target cloud --platform linux/amd64 --load --tag ${image} .`);
  assert.equal(push, `docker push ${image}`);
  const args = deploy.split(" ");
  assert.deepEqual(args.slice(0, 4), ["gcloud", "run", "deploy", "aevlo-worker"]);
  for (const flag of [
    "--project=demo-project", "--region=asia-south1", `--image=${image}`,
    "--service-account=aevlo-worker@demo-project.iam.gserviceaccount.com",
    "--port=3001", "--timeout=1300s", "--cpu=1", "--memory=2Gi", "--min=0", "--max=5",
    "--concurrency=1", "--cpu-throttling", "--ingress=all", "--allow-unauthenticated",
    "--set-env-vars=AEVLO_INNGEST_OWNER=worker,AEVLO_WORKER_SCHEDULE=compact,INNGEST_DEV=0,BROWSER_LOCAL_ENABLED=0",
  ]) assert.ok(args.includes(flag), flag);
  const secrets = ["DATABASE_URL", "INNGEST_EVENT_KEY", "INNGEST_SIGNING_KEY", "APIXU_API_KEY",
    "STEEL_API_KEY", "COMPOSIO_API_KEY", "BROWSER_SESSION_ENCRYPTION_KEY",
    "AI_SERVICE_URL", "AEVLO_AI_TOKEN"];
  assert.ok(args.includes("--set-secrets=" + secrets.map(name => `${name}=${name}:1`).join(",")));

  const custom = preview("-ImageTag", "deadbeef", "-Region", "us-central1", "-SecretVersion", "7");
  assert.equal(custom.status, 0, custom.stderr);
  assert.match(custom.stdout, /us-central1-docker\.pkg\.dev\/demo-project\/aevlo\/aevlo-worker:deadbeef/);
  for (const name of secrets) assert.ok(custom.stdout.includes(`${name}=${name}:7`));
  for (const params of [["-ImageTag", "latest"], ["-ImageTag", "v1", "-SecretVersion", "1,UNREVIEWED=other:2"]]) {
    const rejected = preview(...params);
    assert.ifError(rejected.error);
    assert.notEqual(rejected.status, 0);
    assert.doesNotMatch(rejected.stdout, /docker build|gcloud run deploy/);
  }
});
