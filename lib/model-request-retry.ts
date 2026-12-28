import "server-only";

export const MODEL_REQUEST_MAX_ATTEMPTS = 8;
export const MODEL_REQUEST_RATE_LIMIT_MAX_ATTEMPTS = 10;
export const MODEL_REQUEST_RETRY_BUDGET_MS = 300_000;
type RetryEvent = { attempt: number; maxAttempts: number; status: number | null; delayMs: number; reason: "authentication" | "rate_limit" | "temporary_http" | "transport" };
type Options = {
  now?: () => number;
  random?: () => number;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  onRetry?: (event: RetryEvent) => void;
};
// Some configured gateways intermittently reject valid requests with 401.
// Retries preserve the exact authorization; they never rotate credentials.
const retryStatuses = new Set([401, 408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const aborted = () => { clearTimeout(timer); signal.removeEventListener("abort", aborted); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", aborted); resolve(); }, milliseconds);
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
  });
}

function providerDelay(headers: Headers, now: number): number | null {
  const milliseconds = headers.get("retry-after-ms");
  if (milliseconds && /^\d+(?:\.\d+)?$/.test(milliseconds.trim())) {
    const parsed = Number(milliseconds);
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  const value = headers.get("retry-after");
  if (!value) return null;
  if (/^\d+(?:\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value) * 1000;
    return Number.isFinite(parsed) ? Math.max(0, parsed) : null;
  }
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

/** Retries one JSON model request only. Never wrap an agent run or a tool action. */
export function createModelRetryFetch(transport: typeof fetch = globalThis.fetch, options: Options = {}): typeof fetch {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? wait;
  const onRetry = options.onRetry ?? (event => console.warn("[model-request] retrying", JSON.stringify(event)));
  return async (input, init) => {
    const request = new Request(input instanceof Request ? input.clone() : input, init);
    request.signal.throwIfAborted();
    const endpoint = new URL(request.url);
    const eligible = request.method === "POST" && /^https?:$/.test(endpoint.protocol) &&
      /\/responses\/?$/.test(endpoint.pathname) &&
      request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() === "application/json";
    if (!eligible) return transport(input, init);
    // SDK JSON bodies are immutable strings. Preserve their call shape for
    // adapters; Request/stream inputs use clones of the untouched original.
    const stringBody = !(input instanceof Request) && typeof init?.body === "string";
    const startedAt = now();
    for (let attempt = 1; ; attempt++) {
      request.signal.throwIfAborted();
      let response: Response | undefined;
      let failure: unknown;
      try {
        response = await (stringBody ? transport(input, { ...init, signal: request.signal }) : transport(request.clone()));
        request.signal.throwIfAborted();
        if (!retryStatuses.has(response.status) || response.headers.get("x-should-retry") === "false") return response;
      } catch (error) {
        request.signal.throwIfAborted();
        const networkFailure = error && typeof error === "object" && "name" in error && error.name === "TypeError" &&
          "message" in error && typeof error.message === "string" && /^(?:fetch failed|network request failed|failed to fetch)$/i.test(error.message);
        if (!networkFailure) throw error;
        failure = error;
      }
      const finish = () => { if (response) return response; throw failure; };
      const maxAttempts = response?.status === 429 ? MODEL_REQUEST_RATE_LIMIT_MAX_ATTEMPTS : MODEL_REQUEST_MAX_ATTEMPTS;
      if (attempt >= maxAttempts) return finish();
      const backoff = Math.round(Math.min(20_000, 2000 * 2 ** (attempt - 1)) * (0.75 + Math.max(0, Math.min(1, random())) * 0.5));
      const delayMs = Math.max(backoff, response ? providerDelay(response.headers, now()) ?? 0 : 0);
      // Do not shorten a provider cooldown when it cannot fit. The SDK's
      // request timeout and outer task cancellation remain authoritative.
      if (now() - startedAt + delayMs >= MODEL_REQUEST_RETRY_BUDGET_MS) return finish();
      onRetry({ attempt: attempt + 1, maxAttempts, status: response?.status ?? null,
        delayMs, reason: !response ? "transport" : response.status === 401 ? "authentication" : response.status === 429 ? "rate_limit" : "temporary_http" });
      await sleep(delayMs, request.signal);
      request.signal.throwIfAborted();
      // Timers can oversleep. Keep the last response readable until a retry is
      // still admissible after the actual delay has elapsed.
      if (now() - startedAt >= MODEL_REQUEST_RETRY_BUDGET_MS) return finish();
      if (response?.body) { try { await response.body.cancel(); } catch { /* The failed response will not be consumed. */ } }
    }
  };
}
