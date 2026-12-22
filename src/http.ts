// HTTP transport for the etilbudsavis.dk / Tjek API: request timeouts, retries
// with exponential backoff, and a concurrency limiter for fanned-out batches.

import { SERVER_VERSION } from "./version.js";

const USER_AGENT = `tilbudstrolden-mcp/${SERVER_VERSION}`;
const FETCH_TIMEOUT_MS = 8000;
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 500;

/** Upper bound on in-flight requests when fanning out a batch. */
export const MAX_CONCURRENT = 4;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Exponential backoff: 500ms, 1s, 2s... */
const backoffDelay = (attempt: number) => RETRY_BASE_MS * 2 ** attempt;

/** The API is open to anonymous requests, so 401 and 403 mean this tool itself is refused. */
const accessRefusedMessage = (status: number) =>
  `the offer provider, Tjek (etilbudsavis.dk), refuses requests from this tool (${status}). ` +
  "Retrying or reinstalling will not help.";

/** A failure that retrying cannot fix, such as a 4xx client error. */
class NonRetryableError extends Error {}

type FetchAttempt<T> = { retryable: false; body: T } | { retryable: true; error: Error };

/**
 * One request attempt. Rate limits and server errors come back as retryable;
 * any other non-OK status throws, since retrying will not help.
 */
async function attemptFetch<T>(url: string): Promise<FetchAttempt<T>> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { "User-Agent": USER_AGENT },
  });

  if (res.status === 429 || res.status >= 500) {
    return { retryable: true, error: new Error(`API returned ${res.status}`) };
  }
  if (res.status === 401 || res.status === 403) {
    throw new NonRetryableError(accessRefusedMessage(res.status));
  }
  if (!res.ok) {
    throw new NonRetryableError(`API request failed (${res.status})`);
  }
  return { retryable: false, body: (await res.json()) as T };
}

/** Normalise a thrown value for a retry, rethrowing failures a retry cannot fix. */
function retryableError(err: unknown): Error {
  if (err instanceof NonRetryableError) throw err;
  return err instanceof Error ? err : new Error(String(err));
}

export async function fetchJson<T>(url: string): Promise<T> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const result = await attemptFetch<T>(url);
      if (!result.retryable) return result.body;
      lastError = result.error;
      await sleep(backoffDelay(attempt));
    } catch (err) {
      lastError = retryableError(err);
      if (attempt < MAX_RETRIES - 1) {
        await sleep(backoffDelay(attempt));
      }
    }
  }

  throw lastError ?? new Error("API request failed after retries");
}

/**
 * How long an API response is reused. Flyers change daily at most, and planning
 * a week, tweaking it and planning again should not ask for the same offers twice.
 */
export const CACHE_TTL_MS = 3 * 60 * 60 * 1000;

const responseCache = new Map<string, { expires: number; body: Promise<unknown> }>();

/** Forget every cached response (for testing). */
export function clearResponseCache(): void {
  responseCache.clear();
}

function dropExpired(now: number): void {
  for (const [url, entry] of responseCache) {
    if (entry.expires <= now) responseCache.delete(url);
  }
}

/**
 * fetchJson, reusing a response for CACHE_TTL_MS. Held in memory only, never on
 * disk. Two callers asking at once share one request; a failure is not cached.
 */
export function fetchJsonCached<T>(url: string): Promise<T> {
  const now = Date.now();
  dropExpired(now);
  const cached = responseCache.get(url);
  if (cached) return cached.body as Promise<T>;

  const body = fetchJson<T>(url);
  const entry = { expires: now + CACHE_TTL_MS, body };
  responseCache.set(url, entry);
  body.catch(() => {
    if (responseCache.get(url) === entry) responseCache.delete(url);
  });
  return body;
}

/**
 * Run tasks with at most `limit` in flight, returning results in task order.
 * Rejects with the first task error; no new tasks start after a failure.
 */
export async function withConcurrencyLimit<T>(
  tasks: (() => Promise<T>)[],
  limit: number,
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  let failed = false;

  const worker = async () => {
    while (!failed && next < tasks.length) {
      const idx = next++;
      try {
        results[idx] = await tasks[idx]();
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };

  const workerCount = Math.min(Math.max(1, limit), tasks.length);
  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}
