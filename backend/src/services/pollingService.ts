/**
 * Polling_Fetcher.
 *
 * Primary ongoing ingestion mechanism for installations without webhook access.
 * A single `runPollingCycle(authorId)` call walks a tracked author's
 * recently-updated PRs through the platform adapter, applies comment-level
 * idempotency (hash match → skip; hash mismatch → call `editHandler.applyEdit`;
 * not seen → run the full pipeline), and on success advances
 * `Author.lastIngested` to the cycle's `startedAt` (anchoring the next cycle's
 * lookback so nothing posted mid-run is missed).
 *
 * We anchor `lastIngested` to the cycle's start, not its completion time -
 * comments arriving while the cycle was running are therefore covered by the
 * next cycle's lookback window. On failure `lastIngested` stays put so the next
 * cycle re-attempts the same window. Deletion is intentionally NOT inferred
 * from polling - it would be too destructive to react to a comment falling
 * outside the search window.
 */

import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { getAdapter } from '../platforms/registry.js';
import { getAdapterRequestContext } from './ingestionGitHubConfigService.js';
import {
  getProcessingProvider,
  getEmbeddingProvider,
} from './ingestionAIConfigService.js';
import {
  makePipeline,
  normalizeComment,
  type Pipeline,
} from './processingPipeline.js';
import { makeQualificationGate } from './qualificationGate.js';
import { makeEditHandler, type EditHandler } from './editHandler.js';
import { emit } from './ingestionEventService.js';
import { RateLimitError } from '../platforms/github/errors.js';
import { getConfig } from '../config/index.js';
import { ServiceUnavailableError, AIRateLimitError } from '../utils/errors.js';
import type {
  AdapterRequestContext,
  CommentKind,
  PlatformAdapter,
  RawComment,
} from '../platforms/types.js';

const prisma = new PrismaClient();

/**
 * The three comment surfaces walked per PR. Same canonical order as the
 * Historical_Fetcher. `review_thread_reply` is *not* listed because the GitHub
 * adapter promotes replies inline from inside `review_comment`.
 */
const COMMENT_KINDS: readonly CommentKind[] = [
  'pr_review_body',
  'review_comment',
  'issue_comment',
] as const;

/** Slack on top of `RateLimitError.resetAt` to absorb upstream clock skew. */
const RATE_LIMIT_RESUME_SLACK_MS = 5_000;

/**
 * Poll interval when an AI 429 carries no `Retry-After` hint. Modest so a
 * per-minute quota recovers quickly.
 */
const AI_RATE_LIMIT_POLL_MS = 30_000;

/**
 * Ceiling on cumulative AI rate-limit waiting within a single polling cycle.
 * Once exceeded (e.g. a per-day quota hours away) we rethrow so the cycle fails
 * cleanly without advancing `lastIngested` — the next scheduled cycle re-tries
 * the same window for free. Kept shorter than the historical fetcher's budget
 * because polling cycles are frequent and shouldn't park a worker for long.
 */
const AI_RATE_LIMIT_MAX_WAIT_MS = 2 * 60 * 1000;

/**
 * Outcome of a single polling cycle.
 *
 *   - `completed`              - cycle ran end-to-end without a fatal error.
 *   - `failed`                 - fatal error after work began (network blip, AI
 *                                provider down, etc.). `lastIngested` is NOT
 *                                advanced; next tick re-attempts the same
 *                                window.
 *   - `skipped_paused`         - `Author.pollingPaused === true`. No log row is
 *                                created; the scheduler suppresses this author
 *                                entirely until unpaused.
 *   - `skipped_missing_config` - IngestionGitHubConfig or IngestionAIConfig is
 *                                missing/invalid. A `failed` log is created so
 *                                operators see the run.
 */
export interface PollingCycleResult {
  ingestionLogId: string | null;
  status:
    | 'completed'
    | 'failed'
    | 'skipped_paused'
    | 'skipped_missing_config';
  /** Total comments seen in the cycle (post self-comment exclusion). */
  commentsTotal: number;
  /** Alias of `commentsTotal`, kept for explicit caller readability. */
  commentsSeen: number;
  /** Comments that hit `pipeline.processRawComment` as new work. */
  commentsCreated: number;
  /** Comments that hit `editHandler.applyEdit` due to upstream edits. */
  commentsUpdatedViaEdit: number;
  /** Comments skipped without any AI call (hash matched a known record). */
  commentsSkippedHashMatch: number;
  errorDetails?: string;
}

/**
 * Run one polling cycle for `authorId`. See module docstring for the full
 * algorithm. Safe to call concurrently for different authors; calling it twice
 * for the same author at once is undefined (the in-process job queue already
 * serializes per-author cycles in production).
 */
export async function runPollingCycle(
  authorId: string,
): Promise<PollingCycleResult> {
  const author = await prisma.author.findUniqueOrThrow({
    where: { id: authorId },
  });

  // Step 1: paused authors short-circuit before any DB work. We don't create an
  // IngestionLog for skipped runs - the scheduler logs its own tick-level
  // telemetry, and pausing is meant to be silent.
  if (author.pollingPaused) {
    return emptyResult('skipped_paused');
  }

  // Step 2: window. `lastIngested - lookbackBufferMin`, clamped to the author's
  // `createdAt` so a freshly-onboarded author with no `lastIngested` yet
  // doesn't accidentally widen the search to "all of GitHub history".
  const startedAt = new Date();
  const lookbackBufferMs =
    getConfig().ingestion.pollingLookbackBufferMin * 60 * 1000;
  const baseLookback = author.lastIngested ?? author.createdAt;
  let lookbackStart = new Date(baseLookback.getTime() - lookbackBufferMs);
  if (lookbackStart.getTime() < author.createdAt.getTime()) {
    lookbackStart = author.createdAt;
  }

  // Step 3: persist a log row up front so any subsequent failure path has a
  // stable id to attach events to. Cursor carries the window so operators can
  // audit what was searched.
  const log = await prisma.ingestionLog.create({
    data: {
      status: 'running',
      source: 'polling:github',
      authorId,
      platform: author.platform,
      commentsTotal: 0,
      commentsFetched: 0,
      cursor: {
        lookbackStart: lookbackStart.toISOString(),
        startedAt: startedAt.toISOString(),
      },
      startedAt,
    },
  });

  // Step 4: resolve config + providers eagerly. We probe the AI providers here
  // (rather than letting them fail lazily inside the pipeline) so a missing
  // IngestionAIConfig surfaces as a single `skipped_missing_config` outcome
  // instead of N per-comment `processing_failed` events.
  let ctx: AdapterRequestContext;
  try {
    ctx = await getAdapterRequestContext();
    await getProcessingProvider();
    await getEmbeddingProvider();
  } catch (err) {
    if (err instanceof ServiceUnavailableError) {
      const errorDetails = err.message;
      await prisma.ingestionLog.update({
        where: { id: log.id },
        data: {
          status: 'failed',
          errorDetails,
          completedAt: new Date(),
        },
      });
      await emit({
        ingestionLogId: log.id,
        kind: 'polling_run_completed',
        errorDetails,
        meta: { status: 'failed', reason: 'missing_config' },
      });
      return {
        ingestionLogId: log.id,
        status: 'skipped_missing_config',
        commentsTotal: 0,
        commentsSeen: 0,
        commentsCreated: 0,
        commentsUpdatedViaEdit: 0,
        commentsSkippedHashMatch: 0,
        errorDetails,
      };
    }
    // Anything other than a missing-config signal is unexpected - let it
    // propagate so the outer error path marks the log failed and emits a real
    // error trail.
    throw err;
  }

  const pipeline = buildPipeline();
  const editHandler = buildEditHandler(pipeline);
  const adapter = getAdapter(author.platform);

  // Step 5: now that we've committed to running, announce it.
  await emit({
    ingestionLogId: log.id,
    kind: 'polling_run_started',
    meta: {
      lookbackStart: lookbackStart.toISOString(),
      startedAt: startedAt.toISOString(),
    },
  });

  const counters = {
    seen: 0,
    created: 0,
    edits: 0,
    skipped: 0,
  };

  // Step 6+7: walk PRs, then comments per kind, applying idempotency.
  try {
    await walkAndProcess({
      adapter,
      ctx,
      authorUsername: author.username,
      lookbackStart,
      logId: log.id,
      pipeline,
      editHandler,
      counters,
    });

    // Step 8: success. Advance lastIngested to the cycle's `startedAt` so the
    // next cycle's lookback window covers anything posted while this one was
    // running. Wrap the log completion and the lastIngested bump in a single
    // transaction so a partial commit can't leave the two out of sync.
    await prisma.$transaction([
      prisma.ingestionLog.update({
        where: { id: log.id },
        data: {
          status: 'completed',
          commentsTotal: counters.seen,
          commentsFetched: counters.created + counters.edits,
          completedAt: new Date(),
        },
      }),
      prisma.author.update({
        where: { id: authorId },
        data: { lastIngested: startedAt },
      }),
    ]);

    await emit({
      ingestionLogId: log.id,
      kind: 'polling_run_completed',
      meta: {
        status: 'completed',
        commentsTotal: counters.seen,
        commentsCreated: counters.created,
        commentsUpdatedViaEdit: counters.edits,
        commentsSkippedHashMatch: counters.skipped,
        startedAt: startedAt.toISOString(),
      },
    });

    return {
      ingestionLogId: log.id,
      status: 'completed',
      commentsTotal: counters.seen,
      commentsSeen: counters.seen,
      commentsCreated: counters.created,
      commentsUpdatedViaEdit: counters.edits,
      commentsSkippedHashMatch: counters.skipped,
    };
  } catch (err) {
    // Step 9: failure path. Mark the log failed, do NOT advance lastIngested,
    // emit the run-completed event so the timeline always closes. Counters
    // reflect partial progress.
    const errorDetails = formatError(err);
    await prisma.ingestionLog.update({
      where: { id: log.id },
      data: {
        status: 'failed',
        errorDetails,
        commentsTotal: counters.seen,
        commentsFetched: counters.created + counters.edits,
        completedAt: new Date(),
      },
    });
    await emit({
      ingestionLogId: log.id,
      kind: 'polling_run_completed',
      errorDetails,
      meta: {
        status: 'failed',
        commentsTotal: counters.seen,
        commentsCreated: counters.created,
        commentsUpdatedViaEdit: counters.edits,
        commentsSkippedHashMatch: counters.skipped,
      },
    });
    return {
      ingestionLogId: log.id,
      status: 'failed',
      commentsTotal: counters.seen,
      commentsSeen: counters.seen,
      commentsCreated: counters.created,
      commentsUpdatedViaEdit: counters.edits,
      commentsSkippedHashMatch: counters.skipped,
      errorDetails,
    };
  }
}

// ---------------------------------------------------------------------------
// Inner walk
// ---------------------------------------------------------------------------

interface WalkInput {
  adapter: PlatformAdapter;
  ctx: AdapterRequestContext;
  authorUsername: string;
  lookbackStart: Date;
  logId: string;
  pipeline: Pipeline;
  editHandler: EditHandler;
  counters: { seen: number; created: number; edits: number; skipped: number };
}

/**
 * Walk all updated PRs in the lookback window, then walk every comment surface
 * for each PR, dispatching each comment to the right idempotency branch.
 * Mutates `input.counters` so the outer success/failure handler can record
 * partial progress on the log. Throws on fatal errors so the outer try/catch
 * can mark the log failed.
 */
async function walkAndProcess(input: WalkInput): Promise<void> {
  let prSearchCursor: string | undefined;

  while (true) {
    const prPage = await callWithRateLimit(input.logId, () =>
      input.adapter.searchPullRequestsByAuthor(
        input.ctx,
        input.authorUsername,
        prSearchCursor,
        { updatedSince: input.lookbackStart },
      ),
    );

    await emit({
      ingestionLogId: input.logId,
      kind: 'page_fetched',
      meta: { surface: 'pr_search', count: prPage.pullRequests.length },
    });

    for (const pr of prPage.pullRequests) {
      for (const kind of COMMENT_KINDS) {
        let commentCursor: string | undefined;

        while (true) {
          const commentPage = await callWithRateLimit(input.logId, () =>
            input.adapter.fetchCommentsForPR(
              input.ctx,
              pr,
              kind,
              commentCursor,
            ),
          );

          await emit({
            ingestionLogId: input.logId,
            kind: 'page_fetched',
            meta: {
              surface: 'comments',
              kind,
              pr: pr.number,
              count: commentPage.comments.length,
            },
          });

          for (const rawComment of commentPage.comments) {
            await withAIRateLimit(input.logId, () =>
              processOneComment({
                rawComment,
                authorUsername: input.authorUsername,
                pipeline: input.pipeline,
                editHandler: input.editHandler,
                ingestionLogId: input.logId,
                counters: input.counters,
              }),
            );
          }

          // Update progress on every comment page so observers get a live
          // counter view and a crash leaves the log close to truth.
          await prisma.ingestionLog.update({
            where: { id: input.logId },
            data: {
              commentsTotal: input.counters.seen,
              commentsFetched:
                input.counters.created + input.counters.edits,
            },
          });

          commentCursor = commentPage.nextCursor;
          if (!commentCursor) break;
        }
      }
    }

    prSearchCursor = prPage.nextCursor;
    if (!prSearchCursor) break;
  }
}

interface ProcessOneCommentInput {
  rawComment: RawComment;
  authorUsername: string;
  pipeline: Pipeline;
  editHandler: EditHandler;
  ingestionLogId: string;
  counters: { seen: number; created: number; edits: number; skipped: number };
}

/**
 * Per-comment idempotency dispatch:
 *
 *   1. Self-comment exclusion - drop before counting.
 *   2. Compute normalized body + contentHash.
 *   3. Reference exists?
 *      - hash match → skip (no AI), emit `reference_already_exists`.
 *      - hash mismatch → `editHandler.applyEdit`.
 *   4. Else RejectedComment exists?
 *      - hash match → skip (no AI), emit `rejected_already_exists`.
 *      - hash mismatch → `editHandler.applyEdit`.
 *   5. Otherwise → `pipeline.processRawComment`.
 *
 * The `pipeline` and `editHandler` already emit their own per-comment events;
 * we only emit the `*_already_exists` events here because they represent a path
 * that doesn't reach either component.
 */
async function processOneComment(
  input: ProcessOneCommentInput,
): Promise<void> {
  const { rawComment, authorUsername, pipeline, editHandler, ingestionLogId } =
    input;

  // (1) self-comment exclusion - don't even count these.
  if (
    rawComment.commentAuthorUsername.toLowerCase() ===
    authorUsername.toLowerCase()
  ) {
    return;
  }

  input.counters.seen += 1;

  // (2) normalize + hash for the idempotency lookup. We pass the original
  // (unnormalized) `rawComment` to the pipeline / editHandler downstream
  // because both re-normalize internally; pre-normalizing here would
  // double-up the work but not break anything. The contentHash we compute here
  // must use the same normalization the pipeline uses, otherwise the cache
  // lookup would never hit.
  const normalizedBody = normalizeComment(rawComment.body);
  const contentHash = sha256Hex(normalizedBody);

  // (3) reference lookup. Reference's unique key is a *partial* index (only
  // enforced when both columns are non-null), so we use findFirst here instead
  // of findUnique. The btree index on the same columns makes this cheap.
  const existingRef = await prisma.reference.findFirst({
    where: {
      externalCommentId: rawComment.externalCommentId,
      commentKind: rawComment.commentKind,
    },
    select: { id: true, contentHash: true, reviewChecklistId: true },
  });

  if (existingRef) {
    if (existingRef.contentHash === contentHash) {
      await emit({
        ingestionLogId,
        kind: 'reference_already_exists',
        externalCommentId: rawComment.externalCommentId,
        commentKind: rawComment.commentKind,
        referenceId: existingRef.id,
        reviewChecklistId: existingRef.reviewChecklistId,
      });
      input.counters.skipped += 1;
      return;
    }

    // hash mismatch (or null hash on a legacy row) - defer to the edit handler,
    // which re-runs the gate and decides whether to update in place, reattach
    // to a different checklist, or demote to a RejectedComment.
    await editHandler.applyEdit(rawComment, ingestionLogId);
    input.counters.edits += 1;
    return;
  }

  // (4) rejected-comment lookup. RejectedComment has a real Prisma `@@unique`,
  // so `findUnique` works directly.
  const existingRejected = await prisma.rejectedComment.findUnique({
    where: {
      externalCommentId_commentKind: {
        externalCommentId: rawComment.externalCommentId,
        commentKind: rawComment.commentKind,
      },
    },
    select: { id: true, contentHash: true },
  });

  if (existingRejected) {
    if (existingRejected.contentHash === contentHash) {
      await emit({
        ingestionLogId,
        kind: 'rejected_already_exists',
        externalCommentId: rawComment.externalCommentId,
        commentKind: rawComment.commentKind,
        meta: { rejectedCommentId: existingRejected.id },
      });
      input.counters.skipped += 1;
      return;
    }

    // hash mismatch - let the edit handler decide whether the edit promotes the
    // comment from rejected to saved.
    await editHandler.applyEdit(rawComment, ingestionLogId);
    input.counters.edits += 1;
    return;
  }

  // (5) brand-new comment - full pipeline.
  const outcome = await pipeline.processRawComment({
    rawComment,
    ingestionLogId,
  });
  if (outcome.action !== 'failed') {
    input.counters.created += 1;
  }
}

// ---------------------------------------------------------------------------
// Construction helpers
// ---------------------------------------------------------------------------

/**
 * Build a fresh pipeline bound to the system-wide IngestionAIConfig providers.
 * Each cycle gets its own instance so per-cycle deps stay isolated; the
 * providers themselves are resolved lazily on first use.
 */
function buildPipeline(): Pipeline {
  return makePipeline({
    gate: makeQualificationGate({ processingProvider: getProcessingProvider }),
    processingProvider: getProcessingProvider,
    embeddingProvider: getEmbeddingProvider,
    similarityThreshold: getConfig().ingestion.dedupSimilarityThreshold,
  });
}

/**
 * Build an edit handler sharing the same provider thunks as the pipeline so
 * re-extraction / re-embedding on edits hits the same upstream models as the
 * create path.
 */
function buildEditHandler(pipeline: Pipeline): EditHandler {
  return makeEditHandler({
    pipeline,
    gate: makeQualificationGate({ processingProvider: getProcessingProvider }),
    processingProvider: getProcessingProvider,
    embeddingProvider: getEmbeddingProvider,
    similarityThreshold: getConfig().ingestion.dedupSimilarityThreshold,
  });
}

// ---------------------------------------------------------------------------
// Rate-limit handling (mirrors historicalIngestion's helper)
// ---------------------------------------------------------------------------

/**
 * Wrap a single adapter call with rate-limit recovery.
 *
 * On `RateLimitError` we move the IngestionLog to `paused`, emit the
 * `rate_limited` and `paused` events, sleep until `resetAt + 5s`, move the log
 * back to `running`, emit `resumed`, and retry the same call.
 * Non-rate-limit errors propagate unchanged.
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

      const waitMs =
        Math.max(0, err.resetAt.getTime() - Date.now()) +
        RATE_LIMIT_RESUME_SLACK_MS;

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
    }
  }
}

/**
 * Wrap per-comment pipeline work with AI rate-limit (429) recovery, mirroring
 * the historical fetcher's helper.
 *
 * The `FailoverProvider` already tries every key in the pool before raising
 * `AIRateLimitError`, so reaching here means *all* ingestion AI configs are
 * rate limited. We pause the log, wait (honoring a provider `Retry-After` hint
 * when present, else polling at `AI_RATE_LIMIT_POLL_MS`), resume, and retry the
 * *same* comment — safe because writes are idempotent on
 * `(externalCommentId, commentKind)`.
 *
 * To avoid parking the worker on a per-day quota that resets hours away, once
 * cumulative waiting exceeds `AI_RATE_LIMIT_MAX_WAIT_MS` we rethrow. The outer
 * cycle handler then marks the run `failed` without advancing `lastIngested`,
 * so the next scheduled cycle re-attempts the same window.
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

      if (waitedMs >= AI_RATE_LIMIT_MAX_WAIT_MS) {
        throw err;
      }

      const hintedMs = err.retryAfterMs ?? AI_RATE_LIMIT_POLL_MS;
      const waitMs = Math.min(hintedMs, AI_RATE_LIMIT_MAX_WAIT_MS);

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

      await prisma.ingestionLog.update({
        where: { id: logId },
        data: { status: 'running' },
      });
      await emit({ ingestionLogId: logId, kind: 'resumed', meta: { provider: 'ai' } });
      // Loop and retry the same comment.
    }
  }
}

// ---------------------------------------------------------------------------
// Misc helpers
// ---------------------------------------------------------------------------

function emptyResult(
  status: PollingCycleResult['status'],
): PollingCycleResult {
  return {
    ingestionLogId: null,
    status,
    commentsTotal: 0,
    commentsSeen: 0,
    commentsCreated: 0,
    commentsUpdatedViaEdit: 0,
    commentsSkippedHashMatch: 0,
  };
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return err.name === 'Error' ? err.message : `${err.name}: ${err.message}`;
  }
  return String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
