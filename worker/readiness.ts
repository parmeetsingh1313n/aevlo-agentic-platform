export type WorkerEnvironment = Record<string, string | undefined>;
type ConfigurationVariable = "AEVLO_INNGEST_OWNER" | "AEVLO_WORKER_SCHEDULE" | "INNGEST_SIGNING_KEY" | "INNGEST_DEV" | "DATABASE_URL" | "INNGEST_EVENT_KEY";
type ReadinessIssue = { code: "JOBS_DISABLED" | "WORKER_SHUTTING_DOWN" } | {
  code: "CONFIGURATION_MISSING" | "CONFIGURATION_INVALID"; variable: ConfigurationVariable;
};
type ProviderVariable = "APIXU_API_KEY" | "STEEL_API_KEY" | "COMPOSIO_API_KEY" | "AI_SERVICE_URL" | "AEVLO_AI_TOKEN";
export type WorkerReadinessReport = {
  status: "ready" | "not-ready";
  service: "aevlo-worker";
  scope: "configuration-only";
  connectivity: "not-checked";
  registration: "not-checked";
  jobsEnabled: boolean;
  issues: ReadinessIssue[];
  advisories: ({ code: "PROVIDER_NOT_CONFIGURED"; variables: ProviderVariable[] } |
    { code: "PROVIDER_CONFIGURATION_INVALID"; variables: "AGENT_MODEL_API"[] })[];
};

// Recognize setup examples without echoing arbitrary configuration or parser errors.
function scaffold(value: string): boolean {
  return /^(?:your(?:[-_ ]|$)|placeholder(?:[-_ ]|$)|default(?:[-_ ]|$)|change[-_ ]?me(?:[-_ ]|$)|replace[-_ ]?me(?:[-_ ]|$)|example(?:[-_ .]|$)|todo$|<.*>)/i.test(value);
}

function whitespaceOrControl(value: string): boolean {
  return /\s/.test(value) || Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code >= 127 && code <= 159;
  });
}

function eventKey(value: string): boolean {
  // The SDK embeds the raw key in `new URL(e/key, base)`. No trimming or
  // escaping here may hide a different key or a normalized URL path.
  return !scaffold(value) && value !== "." && value !== ".." && !/[\/\\?#%]/.test(value) && !whitespaceOrControl(value);
}

function postgresUrl(value: string): boolean {
  try {
    if (/\s/.test(value)) return false;
    const url = new URL(value);
    // The installed Postgres driver leaves the URL hostname encoded for DNS.
    if (url.hostname.includes("%")) return false;
    const hostname = decodeURIComponent(url.hostname);
    if (whitespaceOrControl(hostname) || /[\/\\?#%@]/.test(hostname)) return false;
    // PostgreSQL is a non-special URL scheme; validate the decoded authority
    // too, so percent escapes cannot hide an unusable host or setup example.
    const hostUrl = new URL(`http://${hostname}`);
    if (hostUrl.port || hostname.includes(":") && !(hostname.startsWith("[") && hostname.endsWith("]"))) return false;
    const database = decodeURIComponent(url.pathname.slice(1));
    return ["postgres:", "postgresql:"].includes(url.protocol) && Boolean(url.hostname) && Boolean(database) &&
      !database.includes("/") && !url.hash && (!url.port || Number(url.port) >= 1 && Number(url.port) <= 65535) &&
      [hostname, database, decodeURIComponent(url.username), decodeURIComponent(url.password)].every((part) => !scaffold(part));
  } catch { return false; }
}

/** Pure presence/format checks only. Never contacts or imports service clients. */
export function workerReadiness(env: WorkerEnvironment, { shuttingDown = false }: { shuttingDown?: boolean } = {}): WorkerReadinessReport {
  const jobsEnabled = env.AEVLO_WORKER_JOBS_ENABLED !== "0";
  const report: WorkerReadinessReport = {
    status: "not-ready", service: "aevlo-worker", scope: "configuration-only",
    connectivity: "not-checked", registration: "not-checked", jobsEnabled, issues: [], advisories: [],
  };
  // Neither disabled jobs nor shutdown probes require any credential reads.
  if (shuttingDown) { report.issues.push({ code: "WORKER_SHUTTING_DOWN" }); return report; }
  if (!jobsEnabled) { report.issues.push({ code: "JOBS_DISABLED" }); return report; }

  function required(variable: ConfigurationVariable, valid: (value: string) => boolean) {
    const value = env[variable];
    if (!value?.trim()) report.issues.push({ code: "CONFIGURATION_MISSING", variable });
    else if (!valid(value)) report.issues.push({ code: "CONFIGURATION_INVALID", variable });
  }
  required("AEVLO_INNGEST_OWNER", () => env.AEVLO_INNGEST_OWNER === "worker");
  if (env.AEVLO_WORKER_SCHEDULE !== undefined && !["standard", "compact"].includes(env.AEVLO_WORKER_SCHEDULE)) {
    report.issues.push({ code: "CONFIGURATION_INVALID", variable: "AEVLO_WORKER_SCHEDULE" });
  }
  if (env.NODE_ENV !== "development") {
    required("INNGEST_SIGNING_KEY", (value) => !scaffold(value.trim()));
    if (env.INNGEST_DEV && !["0", "false"].includes(env.INNGEST_DEV)) report.issues.push({ code: "CONFIGURATION_INVALID", variable: "INNGEST_DEV" });
    required("DATABASE_URL", (value) => postgresUrl(value.trim()));
    required("INNGEST_EVENT_KEY", eventKey);
  }

  // Only advise about optional services so unrelated jobs can still run.
  const api = env.AGENT_MODEL_API?.trim();
  const groups: ProviderVariable[][] = [["APIXU_API_KEY"], ["STEEL_API_KEY"], ["COMPOSIO_API_KEY"], ["AI_SERVICE_URL"], ["AEVLO_AI_TOKEN"]];
  if (api && api !== "responses") report.advisories.push({ code: "PROVIDER_CONFIGURATION_INVALID", variables: ["AGENT_MODEL_API"] });
  for (const variables of groups) {
    if (!variables.some((variable) => env[variable]?.trim())) report.advisories.push({ code: "PROVIDER_NOT_CONFIGURED", variables });
  }
  report.status = report.issues.length ? "not-ready" : "ready";
  return report;
}
