/**
 * Low-level GitHub HTTP client.
 *
 * Single chokepoint for every outbound GitHub API call made by the platform
 * adapter. Responsibilities:
 *
 *   1. Attach the bearer credential and standard GitHub headers.
 *   2. Parse the `Link` header so callers can paginate without touching the
 *      response object.
 *   3. Surface rate-limit headers and convert "exhausted" responses into a
 *      typed `RateLimitError` carrying `resetAt`.
 *   4. Retry transient failures (network errors, 5xx) with exponential backoff
 *      up to `INGESTION_HISTORICAL_MAX_RETRIES` attempts; let deterministic
 *      failures (4xx other than rate-limit) bubble up immediately.
 */

import { getConfig } from '../../config/index.js';
import type { AdapterRequestContext, RateLimitInfo } from '../types.js';
import { GitHubRequestError, RateLimitError } from './errors.js';

const GITHUB_API_BASE = 'https://api.github.com';
const DEFAULT_ACCEPT = 'application/vnd.github+json';
const DEFAULT_API_VERSION = '2022-11-28';
const INITIAL_BACKOFF_MS = 1000;

export interface GitHubRequestOptions {
  /**
   * Optional JSON-serializable request body. Stringified into `body` and
   * content-typed automatically.
   */
  body?: unknown;
  /** Extra headers to merge over the defaults. Caller-provided headers win. */
  headers?: Record<string, string>;
}

export interface GitHubResponse<T = unknown> {
  status: number;
  data: T;
  /** Absolute URL of the next page from the `Link` header, if present. */
  nextLink?: string;
  rateLimit: RateLimitInfo;
}

/**
 * Perform a GitHub API request with auth, pagination parsing, rate-limit
 * detection, and retries.
 *
 * - `url` may be either an absolute URL (e.g. one returned in a previous
 *   `Link` header) or a path that gets prefixed with `https://api.github.com`.
 * - `Authorization: Bearer ${ctx.credential}` is attached automatically.
 * - On HTTP 403 with `X-RateLimit-Remaining: 0`, throws `RateLimitError`.
 * - On 5xx or network errors, retries up to `INGESTION_HISTORICAL_MAX_RETRIES`
 *   times with exponential backoff starting at 1s.
 * - On any other non-2xx response, throws `GitHubRequestError` immediately
 *   (deterministic failures don't benefit from retry).
 */
export async function request<T = unknown>(
  ctx: AdapterRequestContext,
  method: string,
  url: string,
  options: GitHubRequestOptions = {},
): Promise<GitHubResponse<T>> {
  const fullUrl = url.startsWith('http://') || url.startsWith('https://')
    ? url
    : `${GITHUB_API_BASE}${url.startsWith('/') ? url : `/${url}`}`;

  const maxRetries = getConfig().ingestion.historicalMaxRetries;
  // Total attempts = 1 initial + N retries; clamp `maxRetries` defensively.
  const totalAttempts = Math.max(1, maxRetries + 1);

  let lastTransientError: Error | undefined;
  let lastTransientStatus: number | undefined;

  for (let attempt = 0; attempt < totalAttempts; attempt++) {
    let response: Response;

    try {
      response = await fetch(fullUrl, {
        method,
        headers: buildHeaders(ctx, options),
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch (err) {
      // Network-level failure (DNS, connection reset, etc.) - retry.
      lastTransientError = err instanceof Error ? err : new Error(String(err));
      if (attempt < totalAttempts - 1) {
        await sleep(backoffMs(attempt));
        continue;
      }
      throw new GitHubRequestError(
        0,
        fullUrl,
        `network error after ${totalAttempts} attempt(s): ${lastTransientError.message}`,
      );
    }

    const rateLimit = parseRateLimit(response.headers);

    // 2xx happy path.
    if (response.status >= 200 && response.status < 300) {
      const data = await parseBody<T>(response);
      return {
        status: response.status,
        data,
        nextLink: parseNextLink(response.headers.get('link')),
        rateLimit,
      };
    }

    // 403 with no remaining quota → rate limit exhausted.
    if (response.status === 403 && rateLimit.remaining === 0) {
      // Drain the body to free the connection; ignore parse errors.
      await safeText(response);
      throw new RateLimitError(rateLimit.resetAt, fullUrl);
    }

    // 5xx → transient, retry.
    if (response.status >= 500 && response.status < 600) {
      lastTransientStatus = response.status;
      lastTransientError = new GitHubRequestError(
        response.status,
        fullUrl,
        await safeText(response),
      );
      if (attempt < totalAttempts - 1) {
        await sleep(backoffMs(attempt));
        continue;
      }
      // Retries exhausted.
      throw lastTransientError;
    }

    // Any other non-2xx (4xx other than rate-limit) is deterministic - don't
    // retry.
    const body = await safeText(response);
    throw new GitHubRequestError(response.status, fullUrl, body);
  }

  // Unreachable in practice: the loop always either returns or throws. Belt-
  // and-braces error so we never silently fall through.
  throw new GitHubRequestError(
    lastTransientStatus ?? 0,
    fullUrl,
    `retries exhausted: ${lastTransientError?.message ?? 'unknown error'}`,
  );
}

function buildHeaders(
  ctx: AdapterRequestContext,
  options: GitHubRequestOptions,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: DEFAULT_ACCEPT,
    'X-GitHub-Api-Version': DEFAULT_API_VERSION,
    Authorization: `Bearer ${ctx.credential}`,
    'User-Agent': 'reviewdoo-ingestion',
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (options.headers) {
    for (const [key, value] of Object.entries(options.headers)) {
      headers[key] = value;
    }
  }

  return headers;
}

function parseRateLimit(headers: Headers): RateLimitInfo {
  const remainingRaw = headers.get('x-ratelimit-remaining');
  const resetRaw = headers.get('x-ratelimit-reset');

  const remaining = remainingRaw !== null && remainingRaw !== ''
    ? Number(remainingRaw)
    : Number.NaN;

  const resetUnix = resetRaw !== null && resetRaw !== '' ? Number(resetRaw) : Number.NaN;

  return {
    // If GitHub didn't send the header, treat remaining as a large positive
    // number so we don't accidentally classify the response as rate-limited.
    remaining: Number.isFinite(remaining) ? remaining : Number.POSITIVE_INFINITY,
    resetAt: Number.isFinite(resetUnix) ? new Date(resetUnix * 1000) : new Date(),
  };
}

/**
 * Parses the `Link: <url>; rel="next", <url>; rel="last"` header that GitHub
 * uses for pagination, returning only the `next` URL if present. The URLs
 * GitHub returns are absolute, so callers can pass the result straight back
 * into `request()`.
 */
function parseNextLink(linkHeader: string | null): string | undefined {
  if (!linkHeader) return undefined;

  const parts = linkHeader.split(',');
  for (const part of parts) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="([^"]+)"/);
    if (match && match[2] === 'next') {
      return match[1];
    }
  }
  return undefined;
}

async function parseBody<T>(response: Response): Promise<T> {
  // 204 No Content and friends have no body.
  if (response.status === 204) return undefined as T;

  const text = await response.text();
  if (!text) return undefined as T;

  try {
    return JSON.parse(text) as T;
  } catch {
    // Some GitHub endpoints (e.g. raw blob downloads) return non-JSON; surface
    // the raw text so the caller can decide what to do with it.
    return text as unknown as T;
  }
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

function backoffMs(attemptIndex: number): number {
  // attemptIndex 0 → 1s, 1 → 2s, 2 → 4s, ...
  return INITIAL_BACKOFF_MS * 2 ** attemptIndex;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
