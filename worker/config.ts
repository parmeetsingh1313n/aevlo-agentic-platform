import { workerReadiness, type WorkerEnvironment } from "./readiness";

function port(value: string | undefined): number {
  if (value === undefined) return 3001;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(number) || number < 1 || number > 65535) throw new Error("PORT must be an integer from 1 to 65535.");
  return number;
}

export function workerConfiguration(env: WorkerEnvironment = process.env) {
  const jobsEnabled = env.AEVLO_WORKER_JOBS_ENABLED !== "0";
  if (jobsEnabled && env.AEVLO_INNGEST_OWNER !== "worker") throw new Error("Set AEVLO_INNGEST_OWNER=worker on both deployments before enabling worker jobs.");
  if (jobsEnabled && env.NODE_ENV !== "development") {
    if (!env.INNGEST_SIGNING_KEY?.trim()) throw new Error("INNGEST_SIGNING_KEY is required for signed worker requests.");
    if (env.INNGEST_DEV && !["0", "false"].includes(env.INNGEST_DEV)) throw new Error("INNGEST_DEV must not enable unsigned development requests in production.");
  }
  const readiness = workerReadiness(env);
  if (jobsEnabled && readiness.status !== "ready") {
    throw new Error(`Required worker configuration is missing or invalid: ${readiness.issues.flatMap((issue) => "variable" in issue ? [issue.variable] : []).join(", ")}.`);
  }
  return {
    jobsEnabled, readiness, port: port(env.PORT), host: env.HOST?.trim() || "0.0.0.0",
    bodyLimitBytes: 2 * 1024 * 1024, bodyTimeoutMs: 30_000,
    // 900s browser work + 45s cleanup + 120s reporting fit inside this budget.
    requestTimeoutMs: 1_200_000, shutdownTimeoutMs: 1_200_000,
  };
}
