import crypto from 'node:crypto';

import type { CommentKind, RawComment, WebhookParseResult } from '../types.js';

/**
 * Case-insensitive header lookup.
 *
 * Express normalizes incoming header names to lowercase, but the adapter
 * contract accepts a generic `Record<string, string>` so callers (tests, future
 * transports) may hand us mixed-case keys. We tolerate both rather than
 * coupling the adapter to Express's normalization.
 */
function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const direct = headers[name];
  if (typeof direct === 'string') return direct;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

/**
 * Verify a GitHub webhook delivery using the `X-Hub-Signature-256` header.
 *
 * GitHub signs the raw request body with HMAC-SHA-256 using the configured
 * shared secret. We re-compute the digest, prefix it with `sha256=`, and
 * compare via `crypto.timingSafeEqual` to avoid leaking the comparison timing.
 *
 * Returns `false` (rejecting the delivery) when:
 * - `WEBHOOK_SECRET` is not set in the environment (when no secret is
 *   configured, the optional Webhook_Handler is dormant and incoming deliveries
 *   are rejected; the Polling_Fetcher remains the ongoing path).
 * - The signature header is missing, malformed, or doesn't start with the
 *   expected `sha256=` prefix.
 * - The lengths differ (which would otherwise throw inside `timingSafeEqual`).
 * - The HMAC doesn't match.
 *
 * `WEBHOOK_SECRET` is read on every call so operators can rotate the secret
 * by updating the env and reloading without rebuilding this module's state.
 */
export function verifyWebhookSignature(
  headers: Record<string, string>,
  rawBody: Buffer,
): boolean {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) return false;

  const signatureHeader = getHeader(headers, 'x-hub-signature-256');
  if (typeof signatureHeader !== 'string' || !signatureHeader.startsWith('sha256=')) {
    return false;
  }

  const expected = `sha256=${crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex')}`;

  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;

  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Extract GitHub's per-delivery identifier from the `X-GitHub-Delivery`
 * header. The pipeline uses this to dedupe `WebhookDelivery` rows so a retry
 * from GitHub doesn't re-process the same payload.
 *
 * Returns `null` when the header is missing or empty so the caller can surface
 * a deterministic `missing_delivery_id` error rather than persisting an empty
 * key.
 */
export function getDeliveryId(headers: Record<string, string>): string | null {
  const id = getHeader(headers, 'x-github-delivery');
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/**
 * Webhook payload typings.
 *
 * GitHub returns a much richer object on each delivery; we narrow to the fields
 * we actually consume so an undocumented field change upstream doesn't silently
 * widen our parser. Anything we don't read explicitly stays unmodeled.
 */
interface GitHubWebhookUser {
  login?: string;
  type?: string;
}

interface GitHubWebhookPullRequest {
  user?: GitHubWebhookUser | null;
  html_url?: string;
}

interface GitHubWebhookIssue {
  user?: GitHubWebhookUser | null;
  html_url?: string;
  /** Present and non-null on PR-style issue comments; we use it as the gate. */
  pull_request?: unknown;
}

interface GitHubWebhookReview {
  id?: number;
  body?: string | null;
  user?: GitHubWebhookUser | null;
  submitted_at?: string;
  html_url?: string;
}

interface GitHubWebhookComment {
  id?: number;
  body?: string | null;
  user?: GitHubWebhookUser | null;
  created_at?: string;
  updated_at?: string;
  html_url?: string;
  /** Set on review thread replies (`pull_request_review_comment` only). */
  in_reply_to_id?: number;
}

/**
 * The shape we narrow incoming GitHub webhook bodies to. We keep this loose
 * (`unknown` for anything we don't read) so a stricter type doesn't reject
 * payloads that GitHub later extends.
 */
interface GitHubWebhookBody {
  action?: string;
  review?: GitHubWebhookReview;
  comment?: GitHubWebhookComment;
  pull_request?: GitHubWebhookPullRequest;
  issue?: GitHubWebhookIssue;
  changes?: { body?: { from?: string } };
}

/**
 * Parse a date safely; falls back to "now" so the pipeline never crashes here.
 */
function parseDate(...candidates: Array<string | undefined>): Date {
  for (const candidate of candidates) {
    if (!candidate) continue;
    const d = new Date(candidate);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

function isBotUser(user: GitHubWebhookUser | null | undefined): boolean {
  return user?.type === 'Bot';
}

function ignored(reason: string): WebhookParseResult {
  return { kind: 'ignored', reason };
}

/**
 * Build a `RawComment` from a `pull_request_review` payload. The `submitted`
 * action carries the only timestamp GitHub gives us (`submitted_at`); reviews
 * have no separate `created_at`/`updated_at` fields.
 *
 * Returns `null` when the payload is missing the IDs/URLs we depend on, or
 * when the review body is empty (matches the historical fetcher's filter at
 * `comments.ts:fetchReviewBodies`: pure approval/changes-requested signals
 * carry no learning content).
 */
function reviewToRawComment(body: GitHubWebhookBody): RawComment | null {
  const review = body.review;
  const pr = body.pull_request;
  if (!review || !pr) return null;
  if (typeof review.id !== 'number') return null;

  const reviewBody = review.body ?? '';
  if (!reviewBody.trim()) return null;

  const prAuthor = pr.user?.login;
  if (!prAuthor) return null;

  return {
    externalCommentId: String(review.id),
    commentKind: 'pr_review_body',
    body: reviewBody,
    contentHash: '',
    commentAuthorUsername: review.user?.login ?? '',
    commentAuthorIsBot: isBotUser(review.user),
    prAuthorUsername: prAuthor,
    prUrl: pr.html_url ?? '',
    commentUrl: review.html_url ?? '',
    createdAt: parseDate(review.submitted_at),
    updatedAt: parseDate(review.submitted_at),
  };
}

/**
 * Build a `RawComment` from a `pull_request_review_comment` payload. The
 * `in_reply_to_id` field promotes the comment to a `review_thread_reply`
 * with `parentExternalCommentId` populated - same split as the historical
 * fetcher does in `comments.ts:fetchReviewComments`.
 */
function reviewCommentToRawComment(body: GitHubWebhookBody): RawComment | null {
  const comment = body.comment;
  const pr = body.pull_request;
  if (!comment || !pr) return null;
  if (typeof comment.id !== 'number') return null;

  const prAuthor = pr.user?.login;
  if (!prAuthor) return null;

  const isReply = typeof comment.in_reply_to_id === 'number';
  const commentKind: CommentKind = isReply ? 'review_thread_reply' : 'review_comment';
  const parentExternalCommentId = isReply ? String(comment.in_reply_to_id) : undefined;

  return {
    externalCommentId: String(comment.id),
    commentKind,
    body: comment.body ?? '',
    contentHash: '',
    commentAuthorUsername: comment.user?.login ?? '',
    commentAuthorIsBot: isBotUser(comment.user),
    prAuthorUsername: prAuthor,
    prUrl: pr.html_url ?? '',
    commentUrl: comment.html_url ?? '',
    ...(parentExternalCommentId ? { parentExternalCommentId } : {}),
    createdAt: parseDate(comment.created_at),
    updatedAt: parseDate(comment.updated_at, comment.created_at),
  };
}

/**
 * Build a `RawComment` from an `issue_comment` payload that we've already
 * confirmed is PR-attached (`issue.pull_request != null`). The PR author is
 * `issue.user.login` here - `pull_request` is a stub link, not a full PR
 * object - and the PR URL we expose is `issue.html_url` so the consumer lands
 * on the conversation tab where this comment lives.
 */
function issueCommentToRawComment(body: GitHubWebhookBody): RawComment | null {
  const comment = body.comment;
  const issue = body.issue;
  if (!comment || !issue) return null;
  if (typeof comment.id !== 'number') return null;

  const prAuthor = issue.user?.login;
  if (!prAuthor) return null;

  return {
    externalCommentId: String(comment.id),
    commentKind: 'issue_comment',
    body: comment.body ?? '',
    contentHash: '',
    commentAuthorUsername: comment.user?.login ?? '',
    commentAuthorIsBot: isBotUser(comment.user),
    prAuthorUsername: prAuthor,
    prUrl: issue.html_url ?? '',
    commentUrl: comment.html_url ?? '',
    createdAt: parseDate(comment.created_at),
    updatedAt: parseDate(comment.updated_at, comment.created_at),
  };
}

/**
 * Pull a `comment_deleted` shape from a delete payload, regardless of which of
 * the three event types fired. We need only the keys the idempotency layer
 * uses: `(externalCommentId, commentKind)`.
 */
function deletedKeysFor(
  eventType: string,
  body: GitHubWebhookBody,
): { externalCommentId: string; commentKind: CommentKind } | null {
  if (eventType === 'pull_request_review') {
    const id = body.review?.id;
    if (typeof id !== 'number') return null;
    return { externalCommentId: String(id), commentKind: 'pr_review_body' };
  }

  if (eventType === 'pull_request_review_comment') {
    const id = body.comment?.id;
    if (typeof id !== 'number') return null;
    const isReply = typeof body.comment?.in_reply_to_id === 'number';
    return {
      externalCommentId: String(id),
      commentKind: isReply ? 'review_thread_reply' : 'review_comment',
    };
  }

  if (eventType === 'issue_comment') {
    const id = body.comment?.id;
    if (typeof id !== 'number') return null;
    return { externalCommentId: String(id), commentKind: 'issue_comment' };
  }

  return null;
}

/**
 * Parse a GitHub webhook payload into the platform-agnostic
 * `WebhookParseResult` the pipeline operates on.
 *
 * The three supported event types map onto Comment_Kinds as follows (the
 * historical fetcher in `comments.ts` uses the same mapping, so a comment
 * arriving via webhook and the same comment arriving via polling produce
 * identical idempotency keys):
 *
 *   - `pull_request_review`         → `pr_review_body`
 *   - `pull_request_review_comment` → `review_comment`, or
 *                                     `review_thread_reply` when the upstream
 *                                     payload has `comment.in_reply_to_id`
 *   - `issue_comment`               → `issue_comment` (only when
 *                                     `issue.pull_request != null`; pure
 *                                     issues are out of scope)
 *
 * Action handling:
 *   - `created` / `submitted`  → `comment_created` (`submitted` is the
 *     review-submission analogue of "created")
 *   - `edited`                 → `comment_edited` (`previousContentHash` is
 *     left undefined; `changes.body.from` is the *previous body*, not a
 *     hash, so propagating it as a hash would be a category error - the
 *     edit handler computes a fresh content hash from the current body)
 *   - `deleted`                → `comment_deleted`, populated only with the
 *     idempotency keys
 *   - `dismissed` (review-only) → `ignored` - dismissals don't change comment
 *     content
 *
 * Anything that doesn't fit (unknown event type, `issue_comment` without an
 * attached PR, malformed payload) returns `{ kind: 'ignored', reason }` so the
 * caller can ack with HTTP 200 without raising.
 */
export function parseWebhookPayload(
  eventType: string,
  body: unknown,
): WebhookParseResult {
  if (!body || typeof body !== 'object') {
    return ignored('malformed_payload');
  }
  const payload = body as GitHubWebhookBody;
  const action = typeof payload.action === 'string' ? payload.action : '';

  if (eventType === 'pull_request_review') {
    if (action === 'submitted') {
      const comment = reviewToRawComment(payload);
      if (!comment) return ignored('empty_review_body_or_missing_fields');
      return { kind: 'comment_created', comment };
    }

    if (action === 'edited') {
      const comment = reviewToRawComment(payload);
      if (!comment) return ignored('empty_review_body_or_missing_fields');
      return { kind: 'comment_edited', comment };
    }

    if (action === 'dismissed') {
      // Dismissal flips review state without touching the body - nothing to do
      // for the checklist pipeline.
      return ignored('review_dismissed');
    }

    if (action === 'deleted') {
      const keys = deletedKeysFor(eventType, payload);
      if (!keys) return ignored('missing_review_id');
      return { kind: 'comment_deleted', ...keys };
    }

    return ignored(`unhandled_action_${action || 'unknown'}`);
  }

  if (eventType === 'pull_request_review_comment') {
    if (action === 'created') {
      const comment = reviewCommentToRawComment(payload);
      if (!comment) return ignored('missing_fields_on_review_comment');
      return { kind: 'comment_created', comment };
    }

    if (action === 'edited') {
      const comment = reviewCommentToRawComment(payload);
      if (!comment) return ignored('missing_fields_on_review_comment');
      return { kind: 'comment_edited', comment };
    }

    if (action === 'deleted') {
      const keys = deletedKeysFor(eventType, payload);
      if (!keys) return ignored('missing_review_comment_id');
      return { kind: 'comment_deleted', ...keys };
    }

    return ignored(`unhandled_action_${action || 'unknown'}`);
  }

  if (eventType === 'issue_comment') {
    // Filter out true issues - only PR-attached issue comments are in scope for
    // the checklist pipeline.
    if (payload.issue?.pull_request == null) {
      return ignored('not_a_pull_request');
    }

    if (action === 'created') {
      const comment = issueCommentToRawComment(payload);
      if (!comment) return ignored('missing_fields_on_issue_comment');
      return { kind: 'comment_created', comment };
    }

    if (action === 'edited') {
      const comment = issueCommentToRawComment(payload);
      if (!comment) return ignored('missing_fields_on_issue_comment');
      return { kind: 'comment_edited', comment };
    }

    if (action === 'deleted') {
      const keys = deletedKeysFor(eventType, payload);
      if (!keys) return ignored('missing_issue_comment_id');
      return { kind: 'comment_deleted', ...keys };
    }

    return ignored(`unhandled_action_${action || 'unknown'}`);
  }

  return ignored(`unhandled_event_${eventType || 'unknown'}`);
}
