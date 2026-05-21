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
    data: { status: 'running' },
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
              const counters = await processOneComment({
                rawComment,
                authorUsername: author.username,
                pipeline,
                ingestionLogId: logId,
              });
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
