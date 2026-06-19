/**
 * Historical_Fetcher
 *
 * Walks every past PR opened by a Tracked_PR_Author through the platform
 * adapter, fetches the three flavors of review comment per PR, filters out
 * self-comments, skips comments already known to the system, and runs the
 * remaining ones through the shared Ingestion_Pipeline.
 *
 * Pagination is opaque-cursor based on both axes (PR search + per-kind
 * comments). The cursor is persisted to `IngestionLog.cursor` after each
 * comment-page page so a process restart (see task 11.7) can pick up where it
 * left off.
 *
 * Rate-limit handling lives in `callWithRateLimit`: the GitHub adapter raises
 * `RateLimitError` when its budget is exhausted; we transition the log to
 * `paused`, sleep until `resetAt + 5s`, transition back to `running`, and retry
 * the same call. Transient 5xx / network failures are already retried inside
 * `request()` (the GitHub HTTP client) up to `INGESTION_HISTORICAL_MAX_RETRIES`
 * attempts; if those retries exhaust, the resulting `GitHubRequestError`
 * propagates to the outer catch which marks the log `failed` and emits
 * `processing_failed`.
 */

import { PrismaClient, Prisma } from '@prisma/client';
import { enqueue } from './jobQueue.js';
import { getAdapter } from '../platforms/registry.js';
import { getAdapterRequestContext } from '../services/ingestionGitHubConfigService.js';
import {
  getProcessingProvider,
  getEmbeddingProvider,
} from '../services/ingestionAIConfigService.js';
import { makePipeline, type Pipeline } from '../services/processingPipeline.js';
import { makeQualificationGate } from '../services/qualificationGate.js';
import { emit } from '../services/ingestionEventService.js';
import { RateLimitError } from '../platforms/github/errors.js';
import { AIRateLimitError, NotFoundError, ValidationError } from '../utils/errors.js';
import { getConfig } from '../config/index.js';
import type { CommentKind, RawComment } from '../platforms/types.js';

const prisma = new PrismaClient();

/**
 * The three comment surfaces walked per PR. `review_thread_reply` is *not*
 * fetched here - replies in a review thread are surfaced by the adapter inside
 * `review_comment` (with the kind upgraded per item).
 */
const COMMENT_KINDS: readonly CommentKind[] = [
  'pr_review_body',
  'review_comment',
  'issue_comment',
] as const;

/** Slack on top of `RateLimitError.resetAt` to absorb upstream clock skew. */
const RATE_LIMIT_RESUME_SLACK_MS = 5_000;

/**
 * Fallback wait between AI rate-limit (429) retries when the provider gives no
 * `Retry-After` hint. We poll the provider at this cadence until it lifts the
 * limit. Kept modest (30s) so a per-minute quota recovers quickly.
 */
const AI_RATE_LIMIT_POLL_MS = 30_000;

/**
 * Ceiling on a single AI rate-limit wait. If the provider's `Retry-After`
 * exceeds this (e.g. a per-day quota that resets hours away), we stop blocking
 * the worker and let the run fail; the admin can re-run once quota is back.
 * Without a hint we keep polling at `AI_RATE_LIMIT_POLL_MS` up to this total.
 */
const AI_RATE_LIMIT_MAX_WAIT_MS = 15 * 60 * 1000;

/**
 * Sentinel raised internally when an admin requested a cooperative pause and
 * the historical worker has parked itself at a page boundary. Caught by
 * `runHistoricalIngestion` so the run exits without being marked `failed`.
 */
class AdminPauseSignal extends Error {
  constructor() {
    super('historical_fetch_paused_by_admin');
    this.name = 'AdminPauseSignal';
  }
}

/**
 * Resume cursor persisted on `IngestionLog.cursor`. All fields are optional; an
 * absent cursor means "start from scratch". Saved after each page so a crashed
 * run can pick back up without re-walking the whole history.
 */
interface FetchCursor {
  /**
   * Opaque cursor for the next PR-search page to fetch.
   */
  prSearchCursor?: string;
  /**
   * PR currently mid-walk; cleared once all its kinds finish.
   */
  currentPR?: {
    owner: string;
    repo: string;
    number: number;
    prAuthorUsername: string;
    prUrl: string;
  };
  /**
   * Comment kind currently mid-walk for `currentPR`.
   */
  currentKind?: CommentKind;
  /**
   * Opaque cursor for the next comment page within `(currentPR, currentKind)`.
   */
  currentCommentCursor?: string;
}

/**
 * Public entry point. Creates a `pending` IngestionLog row, then enqueues the
 * actual fetch onto the in-memory job queue. Returns the new log id so callers
 * can poll status.
 *
 * The `userId` parameter is preserved for backwards compatibility with the
 * existing route handler but is no longer used — ingestion now uses the
 * system-wide IngestionAIConfig rather than the triggering user's personal AI
 * configs.
 */
export async function startHistoricalIngestion(
  authorId: string,
  _userId?: string,
): Promise<string> {
  const author = await prisma.author.findUniqueOrThrow({
    where: { id: authorId },
  });

  const log = await prisma.ingestionLog.create({
    data: {
      status: 'pending',
      source: 'historical',
      authorId,
      platform: author.platform,
      commentsTotal: 0,
      commentsFetched: 0,
      cursor: {},
    },
  });

  enqueue(() => runHistoricalIngestion(log.id, authorId));

  return log.id;
}

/**
 * Request a cooperative pause of a running historical fetch. Sets
 * `pauseRequested=true`; the worker notices at its next page-boundary
 * checkpoint, persists `status='paused'`, and exits cleanly. Idempotent — safe
 * to call on an already-paused or already-finished log.
 *
 * Returns the resulting log status so the route can report what happened.
 */
export async function pauseHistoricalIngestion(logId: string): Promise<string> {
  const log = await prisma.ingestionLog.findUnique({
    where: { id: logId },
    select: { status: true, source: true },
  });
  if (!log) {
    throw new NotFoundError(`Ingestion log with id "${logId}" not found`);
  }
  if (log.source !== 'historical') {
    throw new ValidationError('Only historical fetch runs can be paused');
  }
  // Only an in-flight run is pausable. pending/running can be parked; a
  // terminal log (completed/failed) is left untouched.
  if (log.status !== 'running' && log.status !== 'pending') {
    return log.status;
  }

  await prisma.ingestionLog.update({
    where: { id: logId },
    data: { pauseRequested: true },
  });
  return 'pausing';
}

/**
 * Resume a paused historical fetch by re-enqueuing the worker from its
 * persisted cursor. Clears `pauseRequested` and flips the log back to
 * `pending` so the queued run is visibly waiting. Throws if the log isn't in a
 * resumable (`paused`) state.
 */
export async function resumeHistoricalIngestion(logId: string): Promise<string> {
  const log = await prisma.ingestionLog.findUnique({
    where: { id: logId },
    select: { status: true, source: true, authorId: true },
  });
  if (!log) {
    throw new NotFoundError(`Ingestion log with id "${logId}" not found`);
  }
  if (log.source !== 'historical') {
    throw new ValidationError('Only historical fetch runs can be resumed');
  }
  if (!log.authorId) {
    throw new ValidationError('Cannot resume a historical run with no author');
  }
  if (log.status !== 'paused') {
    throw new ValidationError(
      `Ingestion log is not paused (status="${log.status}")`,
    );
  }

  await prisma.ingestionLog.update({
    where: { id: logId },
    data: { status: 'pending', pauseRequested: false },
  });

  const authorId = log.authorId;
  enqueue(() => runHistoricalIngestion(logId, authorId));

  return 'resuming';
}

/**
 * Worker driving the historical fetch loop for `(logId, authorId)`. Exported so
 * `jobBootstrap` (task 11.7) can re-enqueue resumable runs after a process
 * restart.
 */
export async function runHistoricalIngestion(
  logId: string,
  authorId: string,
): Promise<void> {
  const author = await prisma.author.findUniqueOrThrow({
    where: { id: authorId },
  });

  // Build a per-run pipeline. Provider thunks resolve lazily on first use, so a
  // missing IngestionAIConfig doesn't fail until the first qualified comment -
  // at which point the pipeline emits `processing_failed` and returns
  // `{ action: 'failed' }`, which is caught below and surfaced.
  const pipeline: Pipeline = makePipeline({
    gate: makeQualificationGate({ processingProvider: getProcessingProvider }),
    processingProvider: getProcessingProvider,
    embeddingProvider: getEmbeddingProvider,
    similarityThreshold: getConfig().ingestion.dedupSimilarityThreshold,
  });

  await prisma.ingestionLog.update({
    where: { id: logId },
    data: { status: 'running', pauseRequested: false },
  });

  // Counters:
  //   commentsTotal    - comments that hit the pipeline as new work
  //                      (post self-comment exclusion, post idempotency skip)
  //   commentsFetched  - every comment we touched (commentsTotal + skips)
  //
  // Skipped (already-ingested) comments bump `commentsFetched` only, never
  // `commentsTotal`. We honor that by incrementing `total` only on the new-work
  // branch below.
  let commentsTotal = 0;
  let commentsFetched = 0;

  try {
    const ctx = await getAdapterRequestContext();
    const adapter = getAdapter(author.platform);

    const log = await prisma.ingestionLog.findUniqueOrThrow({
      where: { id: logId },
    });
    // Resume state — consulted only at the boundary where each (pr, kind)
    // starts. Once we move past `currentPR` we never look at it again, so the
    // natural progression of the loops clears it for us.
    const resume: FetchCursor = (log.cursor as FetchCursor | null) ?? {};

    let prSearchCursor = resume.prSearchCursor;

    while (true) {
      const prPage = await callWithRateLimit(logId, () =>
        adapter.searchPullRequestsByAuthor(
          ctx,
          author.username,
          prSearchCursor,
        ),
      );

      await emit({
        ingestionLogId: logId,
        kind: 'page_fetched',
        meta: { surface: 'pr_search', count: prPage.pullRequests.length },
      });

      for (const pr of prPage.pullRequests) {
        for (const kind of COMMENT_KINDS) {
          // Resume only on the *exact* PR + kind that crashed last time.
          let commentCursor: string | undefined =
            resume.currentPR?.owner === pr.owner &&
            resume.currentPR?.repo === pr.repo &&
            resume.currentPR?.number === pr.number &&
            resume.currentKind === kind
              ? resume.currentCommentCursor
              : undefined;

          while (true) {
            const commentPage = await callWithRateLimit(logId, () =>
              adapter.fetchCommentsForPR(ctx, pr, kind, commentCursor),
            );

            await emit({
              ingestionLogId: logId,
              kind: 'page_fetched',
              meta: {
                surface: 'comments',
                kind,
                pr: pr.number,
                count: commentPage.comments.length,
              },
            });

            for (const rawComment of commentPage.comments) {
              const counters = await withAIRateLimit(logId, () =>
                processOneComment({
                  rawComment,
                  authorUsername: author.username,
                  pipeline,
                  ingestionLogId: logId,
                }),
              );
              commentsTotal += counters.totalDelta;
              commentsFetched += counters.fetchedDelta;
            }

            // Persist progress + cursor for resume after every comment page.
            commentCursor = commentPage.nextCursor;
            await persistProgress(logId, {
              commentsTotal,
              commentsFetched,
              cursor: {
                prSearchCursor,
                currentPR: pr,
                currentKind: kind,
                currentCommentCursor: commentCursor,
              },
            });

            // Cooperative admin-pause checkpoint. The cursor above is already
            // persisted, so parking here is safe and resumable.
            await throwIfAdminPaused(logId);

            if (!commentCursor) break;
          }
        }
      }

      prSearchCursor = prPage.nextCursor;
      await persistProgress(logId, {
        commentsTotal,
        commentsFetched,
        cursor: { prSearchCursor },
      });

      // Cooperative admin-pause checkpoint at the PR-search page boundary too,
      // so a pause requested between comment pages is honored promptly.
      await throwIfAdminPaused(logId);

      if (!prSearchCursor) break;
    }

    await prisma.$transaction([
      prisma.ingestionLog.update({
        where: { id: logId },
        data: {
          status: 'completed',
          commentsTotal,
          commentsFetched,
          completedAt: new Date(),
        },
      }),
      prisma.author.update({
        where: { id: authorId },
        data: { lastIngested: new Date() },
      }),
    ]);
  } catch (err) {
    // Admin-requested pause is a clean, resumable stop — not a failure. The
    // cursor is already persisted; leave status='paused' (set by the pause
    // endpoint / checkpoint) so an admin resume re-enqueues from here.
    if (err instanceof AdminPauseSignal) {
      await emit({ ingestionLogId: logId, kind: 'paused', meta: { reason: 'admin_request' } });
      await prisma.ingestionLog.update({
        where: { id: logId },
        data: { status: 'paused' },
      });
      return;
    }
    const errorDetails = formatError(err);
    await emit({
      ingestionLogId: logId,
      kind: 'processing_failed',
      errorDetails,
    });
    await prisma.ingestionLog.update({
      where: { id: logId },
      data: {
        status: 'failed',
        errorDetails,
        completedAt: new Date(),
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Per-comment handling
// ---------------------------------------------------------------------------

interface ProcessOneCommentInput {
  rawComment: RawComment;
  authorUsername: string;
  pipeline: Pipeline;
  ingestionLogId: string;
}

interface CounterDeltas {
  totalDelta: number;
  fetchedDelta: number;
}

/**
 * Apply the historical fetcher's per-comment policy:
 *
 *   1. Self-comment exclusion - ignored entirely.
 *   2. Already-ingested skip - `commentsFetched++`, no pipeline call, no events
 *      from this layer.
 *   3. Otherwise - run the pipeline and increment counters based on the
 *      outcome.
 *
 * Returns the delta to apply to the loop-level counters so the caller can
 * persist consolidated progress after the page completes.
 */
async function processOneComment(
  input: ProcessOneCommentInput,
): Promise<CounterDeltas> {
  const { rawComment, authorUsername, pipeline, ingestionLogId } = input;

  // Self-comment exclusion. Comments authored by the tracked PR author
  // themselves are not learnings - drop before anything touches the pipeline or
  // even the idempotency check.
  if (
    rawComment.commentAuthorUsername.toLowerCase() ===
    authorUsername.toLowerCase()
  ) {
    return { totalDelta: 0, fetchedDelta: 0 };
  }

  // Idempotency skip. If we already have a Reference or a RejectedComment for
  // this `(externalCommentId, commentKind)`, reuse that decision and never call
  // the gate or any AI. The pipeline's own unique-key safeguards would catch
  // the race anyway, but the explicit skip avoids paying the AI cost on
  // re-runs.
  if (
    await isAlreadyIngested(rawComment.externalCommentId, rawComment.commentKind)
  ) {
    return { totalDelta: 0, fetchedDelta: 1 };
  }

  // New work - run the full pipeline. The pipeline itself emits the
  // `comment_seen` / `comment_qualified` / `comment_rejected` / etc. events; we
  // only need to update counters.
  const outcome = await pipeline.processRawComment({
    rawComment,
    ingestionLogId,
  });

  // A failed comment still counts as "seen" but not as "successfully fetched" -
  // operators reading the log want a clear signal that some work is incomplete.
  // The pipeline already emits `processing_failed` for the comment, so we don't
  // re-emit here.
  if (outcome.action === 'failed') {
    return { totalDelta: 1, fetchedDelta: 0 };
  }

  return { totalDelta: 1, fetchedDelta: 1 };
}

/**
 * Returns true iff a Reference *or* a RejectedComment already exists for the
 * given `(externalCommentId, commentKind)`. Both lookups run in parallel - the
 * cost is two indexed selects, well below the AI calls we skip when the answer
 * is yes.
 */
async function isAlreadyIngested(
  externalCommentId: string,
  commentKind: CommentKind,
): Promise<boolean> {
  const [reference, rejected] = await Promise.all([
    prisma.reference.findFirst({
      where: { externalCommentId, commentKind },
      select: { id: true },
    }),
    prisma.rejectedComment.findFirst({
      where: { externalCommentId, commentKind },
      select: { id: true },
    }),
  ]);
  return Boolean(reference || rejected);
}

// ---------------------------------------------------------------------------
// Cursor + progress persistence
// ---------------------------------------------------------------------------

interface PersistProgressInput {
  commentsTotal: number;
  commentsFetched: number;
  cursor: FetchCursor;
}

/**
 * Single update covering counters and cursor. We intentionally write both
 * fields together so a partially-applied update can't leave the cursor
 * pointing past comments that weren't actually counted yet.
 */
async function persistProgress(
  logId: string,
  input: PersistProgressInput,
): Promise<void> {
  await prisma.ingestionLog.update({
    where: { id: logId },
    data: {
      commentsTotal: input.commentsTotal,
      commentsFetched: input.commentsFetched,
      cursor: input.cursor as unknown as Prisma.InputJsonValue,
    },
  });
}

// ---------------------------------------------------------------------------
// Rate-limit handling
// ---------------------------------------------------------------------------

/**
 * Wrap a single adapter call with rate-limit recovery.
 *
 * On `RateLimitError` we:
 *   1. Move the IngestionLog to `paused`.
 *   2. Emit `rate_limited` and `paused` events with the upstream reset time.
 *   3. Sleep until `resetAt + 5s` (slack for clock skew).
 *   4. Move the IngestionLog back to `running` and emit `resumed`.
 *   5. Retry the *same* call. The retry loop has no upper bound — once GitHub's
 *      window resets the next call should succeed. If it fails with a
 *      non-rate-limit error, that bubbles up.
 *
 * 5xx / network retries are already handled inside the GitHub HTTP client
 * (`request()`), so they don't reach this layer; on retry exhaustion the client
 * throws `GitHubRequestError`, which we let propagate to the top-level catch.
 */
async function callWithRateLimit<T>(
  logId: string,
  fn: () => Promise<T>,
): Promise<T> {
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof RateLimitError)) throw err;

      const waitMs = Math.max(
        0,
        err.resetAt.getTime() - Date.now(),
      ) + RATE_LIMIT_RESUME_SLACK_MS;

      await prisma.ingestionLog.update({
        where: { id: logId },
        data: { status: 'paused' },
      });
      await emit({
        ingestionLogId: logId,
        kind: 'rate_limited',
        errorDetails: `resetAt=${err.resetAt.toISOString()}`,
        meta: { url: err.url, waitMs },
      });
      await emit({
        ingestionLogId: logId,
        kind: 'paused',
        meta: { resetAt: err.resetAt.toISOString() },
      });

      await sleep(waitMs);

      await prisma.ingestionLog.update({
        where: { id: logId },
        data: { status: 'running' },
      });
      await emit({ ingestionLogId: logId, kind: 'resumed' });
      // Loop and retry the same call.
    }
  }
}

/**
 * Wrap per-comment pipeline work with AI rate-limit (429) recovery.
 *
 * On `AIRateLimitError` we pause the log, sleep, resume, and retry the *same*
 * unit of work — the same pause/resume shape as `callWithRateLimit`, but for AI
 * provider quota instead of GitHub. Two differences:
 *
 *   1. Wait strategy. If the provider sent `Retry-After` we honor it (capped at
 *      `AI_RATE_LIMIT_MAX_WAIT_MS`); otherwise we poll at `AI_RATE_LIMIT_POLL_MS`
 *      and retry, since the provider gave no reset hint.
 *   2. Total budget. We don't block the worker indefinitely. Once cumulative
 *      wait exceeds `AI_RATE_LIMIT_MAX_WAIT_MS` (e.g. a per-day quota that's
 *      hours away), we rethrow so the run fails cleanly and the admin can
 *      re-run later — better than a worker parked for hours.
 *
 * The comment is idempotent on `(externalCommentId, commentKind)`, so retrying
 * the same unit after a pause never double-writes.
 */
async function withAIRateLimit<T>(
  logId: string,
  fn: () => Promise<T>,
): Promise<T> {
  let waitedMs = 0;

  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof AIRateLimitError)) throw err;

      const hintedMs = err.retryAfterMs ?? AI_RATE_LIMIT_POLL_MS;
      // Clamp a single wait so one absurd hint can't park the worker for hours.
      const waitMs = Math.min(hintedMs, AI_RATE_LIMIT_MAX_WAIT_MS);

      // Bail once cumulative waiting blows the ceiling (e.g. a per-day quota
      // that's hours away) — better to fail cleanly and let the admin re-run
      // than hold the worker hostage. We always make at least one wait+retry.
      if (waitedMs >= AI_RATE_LIMIT_MAX_WAIT_MS) {
        throw err;
      }

      await prisma.ingestionLog.update({
        where: { id: logId },
        data: { status: 'paused' },
      });
      await emit({
        ingestionLogId: logId,
        kind: 'rate_limited',
        errorDetails: err.message,
        meta: {
          provider: 'ai',
          waitMs,
          retryAfterProvided: err.retryAfterMs !== undefined,
        },
      });
      await emit({
        ingestionLogId: logId,
        kind: 'paused',
        meta: { provider: 'ai', waitMs },
      });

      await sleep(waitMs);
      waitedMs += waitMs;

      // An admin may have requested a pause while we slept — honor it instead
      // of resuming. The cursor is persisted at the page boundary, so parking
      // here is safe (this throws AdminPauseSignal).
      await throwIfAdminPaused(logId);

      await prisma.ingestionLog.update({
        where: { id: logId },
        data: { status: 'running' },
      });
      await emit({ ingestionLogId: logId, kind: 'resumed', meta: { provider: 'ai' } });
      // Loop and retry the same comment.
    }
  }
}

/**
 * Cooperative admin-pause checkpoint. If the log's `pauseRequested` flag is set,
 * throw `AdminPauseSignal` to unwind the worker cleanly. Callers must only
 * invoke this at points where the resume cursor is already persisted, so the
 * resumed run picks up exactly where it parked.
 */
async function throwIfAdminPaused(logId: string): Promise<void> {
  const row = await prisma.ingestionLog.findUnique({
    where: { id: logId },
    select: { pauseRequested: true },
  });
  if (row?.pauseRequested) {
    throw new AdminPauseSignal();
  }
}

// ---------------------------------------------------------------------------
// Misc helpers
// ---------------------------------------------------------------------------

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return err.name === 'Error' ? err.message : `${err.name}: ${err.message}`;
  }
  return String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
