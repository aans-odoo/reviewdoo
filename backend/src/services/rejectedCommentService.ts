import { PrismaClient, Prisma, type RejectedComment } from '@prisma/client';
import type { CommentKind, RawComment } from '../platforms/types.js';
import type { PipelineOutcome } from '../types/domain.js';
import { NotFoundError } from '../utils/errors.js';
import { emit } from './ingestionEventService.js';

const prisma = new PrismaClient();

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

const SUPPORTED_COMMENT_KINDS: ReadonlySet<CommentKind> = new Set<CommentKind>([
  'pr_review_body',
  'review_comment',
  'issue_comment',
  'review_thread_reply',
]);

export interface ListRejectedParams {
  /** 1-based page number; clamped to a minimum of 1. */
  page?: number;
  /** Items per page; clamped to [1, 200]. */
  pageSize?: number;
  /** Exact-match filter on `verdictReason` (e.g. `pr_specific_nit`). */
  verdictReason?: string;
  /** Case-insensitive substring match on the comment author's username. */
  commentAuthorUsername?: string;
  /** Case-insensitive substring match on the PR author's username. */
  prAuthorUsername?: string;
  /** Exact-match filter on `commentKind`. */
  commentKind?: CommentKind;
}

export interface ListRejectedResult {
  data: RejectedComment[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

/**
 * Paginated, filterable list of `RejectedComment` rows.
 *
 * Supports filtering by `verdictReason` (exact), `commentKind` (exact), and
 * substring/case-insensitive search on `commentAuthorUsername` and
 * `prAuthorUsername`. Rows are ordered by `createdAt DESC` so the most
 * recent rejections appear first - admins primarily inspect this list when
 * tuning the gate after a fresh polling cycle.
 */
export async function listRejected(
  params: ListRejectedParams = {},
): Promise<ListRejectedResult> {
  const page = Math.max(params.page ?? DEFAULT_PAGE, 1);
  const pageSize = Math.min(
    Math.max(params.pageSize ?? DEFAULT_PAGE_SIZE, 1),
    MAX_PAGE_SIZE,
  );
  const skip = (page - 1) * pageSize;

  const where: Prisma.RejectedCommentWhereInput = {};

  if (params.verdictReason) {
    where.verdictReason = params.verdictReason;
  }
  if (params.commentKind) {
    if (!SUPPORTED_COMMENT_KINDS.has(params.commentKind)) {
      // Unknown kinds yield no rows - treat as an explicit empty filter.
      where.commentKind = '__never__';
    } else {
      where.commentKind = params.commentKind;
    }
  }
  if (params.commentAuthorUsername) {
    where.commentAuthorUsername = {
      contains: params.commentAuthorUsername,
      mode: 'insensitive',
    };
  }
  if (params.prAuthorUsername) {
    where.prAuthorUsername = {
      contains: params.prAuthorUsername,
      mode: 'insensitive',
    };
  }

  const [data, total] = await Promise.all([
    prisma.rejectedComment.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize,
    }),
    prisma.rejectedComment.count({ where }),
  ]);

  return {
    data,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
    },
  };
}

/**
 * Hard-delete a `RejectedComment` row by id. Throws `NotFoundError` if the row
 * does not exist so the route layer can surface a clean 404.
 */
export async function deleteRejected(id: string): Promise<void> {
  try {
    await prisma.rejectedComment.delete({ where: { id } });
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2025'
    ) {
      throw new NotFoundError(`Rejected comment with id "${id}" not found`);
    }
    throw err;
  }
}

/**
 * The pipeline's post-gate entry point. The full factory lives in
 * `processingPipeline.ts`. We accept it as an injected dep so the service stays
 * decoupled from the pipeline's construction.
 */
export type ProcessQualifiedComment = (
  comment: RawComment,
  ingestionLogId?: string,
) => Promise<PipelineOutcome>;

export interface PromoteRejectedDeps {
  /**
   * Skip-gate variant of the pipeline: runs `extractInsight → embed → dedup →
   * persistCreate | persistMerge` exactly as if the gate had emitted `save`.
   */
  processQualifiedComment: ProcessQualifiedComment;
}

export interface PromoteRejectedResult {
  /** The id of the deleted `RejectedComment` row. */
  rejectedCommentId: string;
  /** Set when promotion produced or merged into a checklist. */
  reviewChecklistId?: string;
  /** Set when promotion attached a new Reference. */
  referenceId?: string;
  /** The pipeline's terminal action - useful for client toasts. */
  action: PipelineOutcome['action'];
}

/**
 * Promote a previously-rejected comment into a `ReviewChecklist` (or merge it
 * as a `Reference` onto an existing one), then delete the `RejectedComment`
 * row. This is the "tuning loop" admins use when the gate over-discards.
 *
 * Implementation:
 *   1. Load the row by id; 404 if missing.
 *   2. Build a synthetic `RawComment` from its persisted fields.
 *      `commentAuthorIsBot` is hard-coded to `false`: bot authors are
 *      auto-rejected, and a manual promotion is an explicit override.
 *   3. Call the injected post-gate pipeline. If the pipeline reports `failed`,
 *      surface the error and leave the row in place so the admin can retry once
 *      the underlying issue (AI provider, DB) is resolved. Idempotent outcomes
 *      (`reference_already_exists`) still count as success - the comment *is*
 *      already represented.
 *   4. On success, delete the `RejectedComment` row and emit a
 *      `promoted_from_rejected` event when a log id is supplied.
 */
export async function promoteRejected(
  id: string,
  deps: PromoteRejectedDeps,
  ingestionLogId?: string,
): Promise<PromoteRejectedResult> {
  const row = await prisma.rejectedComment.findUnique({ where: { id } });
  if (!row) {
    throw new NotFoundError(`Rejected comment with id "${id}" not found`);
  }

  const synthetic: RawComment = {
    externalCommentId: row.externalCommentId,
    commentKind: row.commentKind as CommentKind,
    body: row.body,
    contentHash: row.contentHash,
    commentAuthorUsername: row.commentAuthorUsername,
    // Bots are auto-rejected upstream - manual promotion is an explicit
    // override of that decision, so we strip the bot flag.
    commentAuthorIsBot: false,
    prAuthorUsername: row.prAuthorUsername ?? '',
    prUrl: row.prUrl,
    commentUrl: row.commentUrl,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };

  const outcome = await deps.processQualifiedComment(synthetic, ingestionLogId);

  if (outcome.action === 'failed') {
    // Leave the row in place so the admin can retry. Bubble the error up - the
    // route layer maps it to a 502 / 503 as appropriate.
    throw new Error(outcome.error ?? 'Pipeline failed during promotion');
  }

  await prisma.rejectedComment.delete({ where: { id } });

  if (ingestionLogId) {
    await emit({
      ingestionLogId,
      kind: 'promoted_from_rejected',
      externalCommentId: row.externalCommentId,
      commentKind: row.commentKind as CommentKind,
      reviewChecklistId: outcome.reviewChecklistId,
      referenceId: outcome.referenceId,
      meta: { rejectedCommentId: id, action: outcome.action },
    });
  }

  return {
    rejectedCommentId: id,
    reviewChecklistId: outcome.reviewChecklistId,
    referenceId: outcome.referenceId,
    action: outcome.action,
  };
}
