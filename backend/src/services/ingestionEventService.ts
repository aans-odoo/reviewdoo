import { PrismaClient, Prisma } from '@prisma/client';
import type { CommentKind } from '../platforms/types.js';
import type { Verdict } from '../types/domain.js';

const prisma = new PrismaClient();

/**
 * Pipeline event kinds. The list is authoritative - bumped only when new stages
 * are added. See design.md §10 (Ingestion Events).
 */
export type EventKind =
  | 'page_fetched'
  | 'comment_seen'
  | 'comment_qualified'
  | 'comment_rejected'
  | 'dedup_matched'
  | 'checklist_created'
  | 'reference_added'
  | 'reference_already_exists'
  | 'rejected_already_exists'
  | 'rejected_already_exists_updated'
  | 'processing_failed'
  | 'rate_limited'
  | 'paused'
  | 'resumed'
  | 'edit_applied'
  | 'delete_applied'
  | 'edit_for_unknown_comment'
  | 'promoted_from_rejected'
  | 'polling_run_started'
  | 'polling_run_completed'
  | 'polling_skipped';

export interface EmitEventInput {
  ingestionLogId: string;
  kind: EventKind;
  externalCommentId?: string;
  commentKind?: CommentKind;
  verdict?: Verdict;
  verdictReason?: string;
  verdictConfidence?: number;
  reviewChecklistId?: string;
  referenceId?: string;
  errorDetails?: string;
  meta?: Record<string, unknown>;
}

/**
 * Fire-and-forget event emitter for the ingestion pipeline.
 *
 * Telemetry must never break the pipeline, so any persistence failure (DB
 * unavailable, FK violation against a missing IngestionLog, etc.) is caught and
 * logged via console.error; the caller continues unaffected.
 */
export async function emit(input: EmitEventInput): Promise<void> {
  try {
    await prisma.ingestionEvent.create({
      data: {
        ingestionLogId: input.ingestionLogId,
        kind: input.kind,
        externalCommentId: input.externalCommentId,
        commentKind: input.commentKind,
        verdict: input.verdict,
        verdictReason: input.verdictReason,
        verdictConfidence: input.verdictConfidence,
        reviewChecklistId: input.reviewChecklistId,
        referenceId: input.referenceId,
        errorDetails: input.errorDetails,
        meta: input.meta as Prisma.InputJsonValue | undefined,
      },
    });
  } catch (err) {
    console.error('[ingestionEventService.emit] failed:', err);
  }
}

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

export interface ListEventsParams {
  /** 1-based page number; clamped to a minimum of 1. */
  page?: number;
  /** Items per page; clamped to [1, 200]. */
  pageSize?: number;
  /** Optional filter by event kind. */
  kind?: EventKind;
}

/**
 * Paginated list of IngestionEvents for a given IngestionLog.
 *
 * Events are ordered by `createdAt DESC` so the most recent activity appears
 * first - operators watching a live run want the newest events at the top.
 * Filterable by `kind` for noise control.
 */
export async function listEvents(logId: string, params: ListEventsParams = {}) {
  const page = Math.max(params.page ?? DEFAULT_PAGE, 1);
  const pageSize = Math.min(
    Math.max(params.pageSize ?? DEFAULT_PAGE_SIZE, 1),
    MAX_PAGE_SIZE
  );
  const skip = (page - 1) * pageSize;

  const where: Prisma.IngestionEventWhereInput = { ingestionLogId: logId };
  if (params.kind) {
    where.kind = params.kind;
  }

  const [events, total] = await Promise.all([
    prisma.ingestionEvent.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize,
    }),
    prisma.ingestionEvent.count({ where }),
  ]);

  return {
    data: events,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    },
  };
}
