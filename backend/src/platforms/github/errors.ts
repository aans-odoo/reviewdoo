/**
 * GitHub-specific error types.
 *
 * Kept separate from `backend/src/utils/errors.ts` because these are platform-
 * adapter concerns that the rest of the system should only know about through
 * the adapter boundary.
 */

/**
 * Thrown by the GitHub HTTP client when GitHub responds with HTTP 403 and
 * `X-RateLimit-Remaining: 0`. Carries the upstream rate-limit reset moment so
 * the caller (e.g. the historical fetch loop) can pause and resume cleanly.
 */
export class RateLimitError extends Error {
  readonly resetAt: Date;
  readonly url: string | undefined;

  constructor(resetAt: Date, url?: string) {
    super(`GitHub rate limit exhausted; resets at ${resetAt.toISOString()}`);
    this.name = 'RateLimitError';
    this.resetAt = resetAt;
    this.url = url;
  }
}

/**
 * Thrown by the GitHub HTTP client when a non-rate-limit HTTP error response
 * (4xx other than 403/rate-limit, or a 5xx that survived all retries) is
 * received. Includes the HTTP status, the request URL, and a snippet of the
 * response body for diagnostics.
 */
export class GitHubRequestError extends Error {
  readonly status: number;
  readonly url: string;
  readonly responseBody: string;

  constructor(status: number, url: string, responseBody: string) {
    super(`GitHub request failed: ${status} ${url}`);
    this.name = 'GitHubRequestError';
    this.status = status;
    this.url = url;
    this.responseBody = responseBody;
  }
}
