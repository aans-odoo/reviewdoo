/**
 * GitHub PR comment fetchers.
 *
 * Three flavors of "comment" live on a PR and each has its own REST endpoint:
 *
 *   - `pr_review_body` - the top-level summary written when a reviewer submits
 *     a review (`POST /reviews`). Pulled from
 *     `GET /repos/{owner}/{repo}/pulls/{number}/reviews`.
 *
 *   - `review_comment` - a file/line-anchored comment that's part of a review.
 *     Pulled from
 *     `GET /repos/{owner}/{repo}/pulls/{number}/comments`. Replies in a review
 *     thread show up in the same list with `in_reply_to_id` set; we promote
 *     those to `review_thread_reply` per item rather than hitting a separate
 *     endpoint (GitHub doesn't offer one).
 *
 *   - `issue_comment` - a free-floating comment on the PR conversation
 *     timeline. Pulled from
 *     `GET /repos/{owner}/{repo}/issues/{number}/comments` because GitHub
 *     models PRs as issues for this surface.
 *
 * The adapter is intentionally mechanical: it shapes upstream payloads into
 * `RawComment`s, leaves `contentHash` empty for the pipeline to compute, and
 * does NOT apply the self-comment exclusion (commentAuthor === prAuthor).
 * That filter lives in the historical/polling fetcher because skipping at the
 * adapter would hide legitimately-tracked records from idempotency lookups.
 */

import { getConfig } from '../../config/index.js';
import type {
  AdapterRequestContext,
  CommentKind,
  CommentPage,
  PullRequestRef,
  RawComment,
} from '../types.js';
import { request } from './client.js';

/** Shared shape of the user object on every GitHub comment payload. */
interface GitHubCommentUser {
  login: string;
  /** `'User' | 'Bot' | 'Mannequin' | ...` - we only branch on `'Bot'`. */
  type: string;
}

interface GitHubReview {
  id: number;
  body: string | null;
  user: GitHubCommentUser | null;
  state?: string;
  submitted_at?: string;
  html_url: string;
}

interface GitHubReviewComment {
  id: number;
  body: string | null;
  user: GitHubCommentUser | null;
  created_at: string;
  updated_at?: string;
  html_url: string;
  in_reply_to_id?: number;
}

interface GitHubIssueComment {
  id: number;
  body: string | null;
  user: GitHubCommentUser | null;
  created_at: string;
  updated_at?: string;
  html_url: string;
}

/**
 * Decode a page-number cursor. We mirror `search.ts`'s cursor encoding - a
 * decimal page number - so a corrupted `IngestionLog.cursor` clamps to page 1
 * instead of permanently wedging an author.
 */
function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 1;
  const parsed = parseInt(cursor, 10);
  return Math.max(1, Number.isFinite(parsed) ? parsed : 1);
}

/**
 * Build the next cursor by trusting the upstream `Link: rel="next"` header
 * (parsed by `request()`). Length-based heuristics would be wrong for the
 * Search-and-Reviews family of endpoints which can stop paginating before the
 * page is full.
 */
function nextCursorFrom(nextLink: string | undefined, currentPage: number): string | undefined {
  return nextLink ? String(currentPage + 1) : undefined;
}

/** Coerce GitHub's `'Bot'` user type into our boolean. */
function isBotUser(user: GitHubCommentUser | null | undefined): boolean {
  return user?.type === 'Bot';
}

/** Tolerate bad/missing date strings rather than throwing during ingestion. */
function parseDate(...candidates: Array<string | undefined>): Date {
  for (const candidate of candidates) {
    if (!candidate) continue;
    const d = new Date(candidate);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

/**
 * `GET /repos/{owner}/{repo}/pulls/{number}/reviews` - emits one `RawComment`
 * per review whose body is non-empty. GitHub returns "approval-only" reviews
 * (state `APPROVED`, `COMMENTED`, etc.) with empty bodies; those carry no
 * signal for the checklist and are filtered here.
 */
async function fetchReviewBodies(
  ctx: AdapterRequestContext,
  pr: PullRequestRef,
  cursor: string | undefined,
): Promise<CommentPage> {
  const page = decodeCursor(cursor);
  const pageSize = getConfig().ingestion.historicalPageSize;
  const url = `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/pulls/${pr.number}/reviews?per_page=${pageSize}&page=${page}`;

  const response = await request<GitHubReview[]>(ctx, 'GET', url);
  const items = Array.isArray(response.data) ? response.data : [];

  const comments: RawComment[] = [];
  for (const item of items) {
    const body = item.body ?? '';
    // Reviews can be submitted with no body (pure approval/changes-requested
    // signals). Drop those - there's nothing for the pipeline to learn from.
    if (!body.trim()) continue;

    comments.push({
      externalCommentId: String(item.id),
      commentKind: 'pr_review_body',
      body,
      contentHash: '',
      commentAuthorUsername: item.user?.login ?? '',
      commentAuthorIsBot: isBotUser(item.user),
      prAuthorUsername: pr.prAuthorUsername,
      prUrl: pr.prUrl,
      commentUrl: item.html_url,
      // Reviews don't expose `created_at`/`updated_at` separately; the
      // submission moment is the only timestamp we get.
      createdAt: parseDate(item.submitted_at),
      updatedAt: parseDate(item.submitted_at),
    });
  }

  return { comments, nextCursor: nextCursorFrom(response.nextLink, page) };
}

/**
 * `GET /repos/{owner}/{repo}/pulls/{number}/comments` - file-anchored review
 * comments AND in-thread replies share this list. We split them per-item: an
 * `in_reply_to_id` makes the comment a `review_thread_reply` and populates
 * `parentExternalCommentId`; otherwise it's a `review_comment`.
 */
async function fetchReviewComments(
  ctx: AdapterRequestContext,
  pr: PullRequestRef,
  cursor: string | undefined,
): Promise<CommentPage> {
  const page = decodeCursor(cursor);
  const pageSize = getConfig().ingestion.historicalPageSize;
  const url = `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/pulls/${pr.number}/comments?per_page=${pageSize}&page=${page}`;

  const response = await request<GitHubReviewComment[]>(ctx, 'GET', url);
  const items = Array.isArray(response.data) ? response.data : [];

  const comments: RawComment[] = items.map((item) => {
    const isReply = typeof item.in_reply_to_id === 'number';
    const commentKind: CommentKind = isReply ? 'review_thread_reply' : 'review_comment';
    const parentExternalCommentId = isReply ? String(item.in_reply_to_id) : undefined;

    return {
      externalCommentId: String(item.id),
      commentKind,
      body: item.body ?? '',
      contentHash: '',
      commentAuthorUsername: item.user?.login ?? '',
      commentAuthorIsBot: isBotUser(item.user),
      prAuthorUsername: pr.prAuthorUsername,
      prUrl: pr.prUrl,
      commentUrl: item.html_url,
      ...(parentExternalCommentId ? { parentExternalCommentId } : {}),
      createdAt: parseDate(item.created_at),
      updatedAt: parseDate(item.updated_at, item.created_at),
    };
  });

  return { comments, nextCursor: nextCursorFrom(response.nextLink, page) };
}

/**
 * `GET /repos/{owner}/{repo}/issues/{number}/comments` - top-level PR
 * conversation comments. GitHub models PRs as issues for this surface, hence
 * the `/issues/` path even though we're fetching from a pull request.
 */
async function fetchIssueComments(
  ctx: AdapterRequestContext,
  pr: PullRequestRef,
  cursor: string | undefined,
): Promise<CommentPage> {
  const page = decodeCursor(cursor);
  const pageSize = getConfig().ingestion.historicalPageSize;
  const url = `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/issues/${pr.number}/comments?per_page=${pageSize}&page=${page}`;

  const response = await request<GitHubIssueComment[]>(ctx, 'GET', url);
  const items = Array.isArray(response.data) ? response.data : [];

  const comments: RawComment[] = items.map((item) => ({
    externalCommentId: String(item.id),
    commentKind: 'issue_comment',
    body: item.body ?? '',
    contentHash: '',
    commentAuthorUsername: item.user?.login ?? '',
    commentAuthorIsBot: isBotUser(item.user),
    prAuthorUsername: pr.prAuthorUsername,
    prUrl: pr.prUrl,
    commentUrl: item.html_url,
    createdAt: parseDate(item.created_at),
    updatedAt: parseDate(item.updated_at, item.created_at),
  }));

  return { comments, nextCursor: nextCursorFrom(response.nextLink, page) };
}

/**
 * Dispatch entry point used by the adapter. The caller picks a `kind` from the
 * canonical fetch order (`['pr_review_body', 'review_comment',
 * 'issue_comment']`), and we route to the right endpoint.
 *
 * Note that `'review_comment'` and `'review_thread_reply'` collapse to the same
 * upstream call: GitHub doesn't separate replies from top-level review comments
 * at the API level, so the per-item `in_reply_to_id` is the only way to
 * distinguish them. Callers that pass `'review_thread_reply'` get the same list
 * back; the per-item `commentKind` will reflect the actual nature of each row.
 */
export async function fetchCommentsForPR(
  ctx: AdapterRequestContext,
  pr: PullRequestRef,
  kind: CommentKind,
  cursor?: string,
): Promise<CommentPage> {
  switch (kind) {
    case 'pr_review_body':
      return fetchReviewBodies(ctx, pr, cursor);
    case 'review_comment':
    case 'review_thread_reply':
      return fetchReviewComments(ctx, pr, cursor);
    case 'issue_comment':
      return fetchIssueComments(ctx, pr, cursor);
    default: {
      // Exhaustiveness check - if `CommentKind` grows, TypeScript surfaces the
      // missing case here at compile time.
      const _exhaustive: never = kind;
      throw new Error(`Unsupported CommentKind: ${String(_exhaustive)}`);
    }
  }
}
