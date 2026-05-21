import type { AdapterRequestContext, CommentKind, PlatformAdapter } from '../types.js';
import { request } from './client.js';
import { fetchCommentsForPR } from './comments.js';
import { GitHubRequestError } from './errors.js';
import { searchPullRequestsByAuthor } from './search.js';
import { getDeliveryId, parseWebhookPayload, verifyWebhookSignature } from './webhook.js';

/**
 * GitHub user payload - only the fields we actually care about.
 *
 * GitHub returns a much richer object; we narrow to what's needed so we don't
 * implicitly depend on undocumented fields.
 */
interface GitHubUser {
  login: string;
  type: string;
}

/**
 * `GET /users/{username}` - confirm the username resolves and detect bots.
 *
 * Returns `{ exists: false, isBot: false }` on a deterministic 404 from GitHub.
 * Any other error (rate limiting, 5xx after retries, network) is left to bubble
 * up so the caller can decide how to surface it.
 */
async function validateUser(
  ctx: AdapterRequestContext,
  username: string,
): Promise<{ exists: boolean; isBot: boolean }> {
  try {
    const response = await request<GitHubUser>(
      ctx,
      'GET',
      `/users/${encodeURIComponent(username)}`,
    );
    return {
      exists: true,
      isBot: response.data?.type === 'Bot',
    };
  } catch (err) {
    if (err instanceof GitHubRequestError && err.status === 404) {
      return { exists: false, isBot: false };
    }
    throw err;
  }
}

/**
 * `GET /user` - verify the configured credential is usable and recover the
 * authenticated identity.
 *
 * GitHub App installation support (`GET /app/installations/{id}`) is deferred:
 * the credential kind is not currently propagated through
 * `AdapterRequestContext`, and the PAT path covers the only credential kind
 * this iteration ships. Once App credentials are introduced, branch on the
 * credential kind here.
 *
 * On a 401/403/404 we surface the GitHub message via `error` rather than
 * throwing - the caller (admin "Test connection" UX) wants to render that
 * message, not see an exception. Other failures (rate limit, retried 5xx,
 * network) bubble up so they're handled like every other transport problem.
 */
async function validateCredential(
  ctx: AdapterRequestContext,
): Promise<{ ok: boolean; identity?: string; error?: string }> {
  try {
    const response = await request<GitHubUser>(ctx, 'GET', '/user');
    return { ok: true, identity: response.data?.login };
  } catch (err) {
    if (
      err instanceof GitHubRequestError
      && (err.status === 401 || err.status === 403 || err.status === 404)
    ) {
      return { ok: false, error: extractGitHubErrorMessage(err) };
    }
    throw err;
  }
}

/**
 * GitHub error responses are JSON like
 * `{"message": "...", "documentation_url": "..."}`.
 * Surface the `message` field if we can parse it; otherwise fall back to the
 * raw body, then to the generic `Error.message`.
 */
function extractGitHubErrorMessage(err: GitHubRequestError): string {
  if (err.responseBody) {
    try {
      const parsed = JSON.parse(err.responseBody) as { message?: unknown };
      if (typeof parsed.message === 'string' && parsed.message.length > 0) {
        return parsed.message;
      }
    } catch {
      // Body wasn't JSON; use as-is below.
    }
    return err.responseBody;
  }
  return err.message;
}

/**
 * GitHub platform adapter.
 *
 * Implements every method on `PlatformAdapter` by composing the focused helpers
 * in this folder (`client`, `search`, `comments`, `webhook`). The registry
 * (`platforms/registry.ts`) wires this object under the `'github'` key so the
 * rest of the system can look it up without importing GitHub specifics
 * directly.
 */
export const gitHubAdapter: PlatformAdapter = {
  platform: 'github',

  validateUser,

  validateCredential,

  searchPullRequestsByAuthor,

  fetchCommentsForPR,

  verifyWebhookSignature,

  parseWebhookPayload,

  getDeliveryId,
};

/**
 * Parse a GitHub PR comment URL and extract the external comment id and kind.
 *
 * Supports the three URL fragments GitHub emits for PR-related comments:
 *   - `#discussion_r<id>`        → inline review comment (`review_comment`)
 *   - `#pullrequestreview-<id>`  → review summary body (`pr_review_body`)
 *   - `#issuecomment-<id>`       → top-level PR conversation (`issue_comment`)
 *
 * Used only by the URL-backfill admin endpoint (task 12.1); intentionally not
 * part of the `PlatformAdapter` interface since it's a GitHub-specific helper.
 *
 * Returns `null` for any URL that doesn't match a supported pattern.
 */
export function parseCommentUrl(
  url: string,
): { externalCommentId: string; commentKind: CommentKind } | null {
  const reviewComment = url.match(/\/pull\/\d+#discussion_r(\d+)/);
  if (reviewComment) {
    return { externalCommentId: reviewComment[1], commentKind: 'review_comment' };
  }

  const reviewBody = url.match(/\/pull\/\d+#pullrequestreview-(\d+)/);
  if (reviewBody) {
    return { externalCommentId: reviewBody[1], commentKind: 'pr_review_body' };
  }

  const issueComment = url.match(/\/pull\/\d+#issuecomment-(\d+)/);
  if (issueComment) {
    return { externalCommentId: issueComment[1], commentKind: 'issue_comment' };
  }

  return null;
}
