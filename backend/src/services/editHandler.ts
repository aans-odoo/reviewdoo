import { PrismaClient, Prisma } from '@prisma/client';
import type { CommentKind, RawComment } from '../platforms/types.js';
import type { AIProvider } from '../providers/aiProvider.js';
import type { PipelineOutcome, QualificationVerdict } from '../types/domain.js';
import type { Pipeline } from './processingPipeline.js';
import { normalizeComment } from './processingPipeline.js';
import type { QualificationGate } from './qualificationGate.js';
import { emit } from './ingestionEventService.js';
import crypto from 'node:crypto';

const prisma = new PrismaClient();

/**
 * Either a `PrismaClient` or the transactional handle Prisma exposes inside
 * `$transaction((tx) => ...)`. Accepting both lets `applyEdit` / `applyDelete`
 * run cleanup inside a larger transaction without us having to know about it.
 */
export type PrismaLike = PrismaClient | Prisma.TransactionClient;

export interface OrphanCleanupResult {
  /** Whether the checklist was deleted because no references remained. */
  deleted: boolean;
  /** Remaining reference count at the time of the check (0 if deleted). */
  remainingReferences: number;
}

/**
 * If the given `ReviewChecklist` has no remaining `Reference` rows pointing
 * at it, delete it. The `onDelete: Cascade` on `ReviewChecklistEmbedding`
 * removes the embedding row as part of the same statement.
 *
 * Should be called inside a transaction by the caller (`applyEdit` /
 * `applyDelete`) to avoid a race where another comment is ingested and inserts
 * a new Reference between our `count` and our `delete`. We accept a
 * `Prisma.TransactionClient` for that case; when called outside a transaction
 * we fall back to the module-level `PrismaClient`.
 *
 * Concurrent deletes (the parent checklist already removed by another caller)
 * are swallowed: Prisma raises `P2025 - Record to delete does not exist` and we
 * treat that as a no-op success since the post-condition ("no orphan checklist
 * remains for this id") still holds.
 */
export async function orphanCleanup(
  reviewChecklistId: string,
  client?: PrismaLike,
): Promise<OrphanCleanupResult> {
  const db = client ?? prisma;

  const remainingReferences = await db.reference.count({
    where: { reviewChecklistId },
  });

  if (remainingReferences > 0) {
    return { deleted: false, remainingReferences };
  }

  try {
    await db.reviewChecklist.delete({ where: { id: reviewChecklistId } });
    return { deleted: true, remainingReferences: 0 };
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2025'
    ) {
      // Already deleted by a concurrent caller - post-condition still holds.
      return { deleted: false, remainingReferences: 0 };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Edit and delete handler
// ---------------------------------------------------------------------------

export interface EditHandlerDeps {
  pipeline: Pipeline;
  gate: QualificationGate;
  /** For re-extracting an edited comment's insight (processing AI). */
  processingProvider: () => Promise<AIProvider>;
  /** For re-embedding the re-extracted insight. */
  embeddingProvider: () => Promise<AIProvider>;
  /** Cosine similarity threshold for the dedup-during-edit check. */
  similarityThreshold: number;
}

export type EditOutcome =
  /**
   * Existing Reference: gate still says save, dedup landed on the same parent.
   */
  | { action: 'updated_in_place'; referenceId: string }
  /**
   * Existing Reference: gate still says save, dedup landed on a different
   * parent.
   */
  | {
      action: 'reattached';
      referenceId: string;
      oldParentId: string;
      newParentId: string;
    }
  /** Existing Reference: gate now says discard. */
  | { action: 'rejected_after_edit'; rejectedCommentId: string }
  /** Existing RejectedComment: gate now says save. */
  | {
      action: 'promoted_after_edit';
      reviewChecklistId?: string;
      referenceId?: string;
      pipelineAction: PipelineOutcome['action'];
    }
  /** Existing RejectedComment: gate still says discard. */
  | { action: 'rejected_unchanged'; rejectedCommentId: string }
  /** Neither Reference nor RejectedComment existed; processed as new. */
  | { action: 'unknown_then_processed'; outcome: PipelineOutcome }
  /** Pipeline retries exhausted on save path. */
  | { action: 'failed'; error: string };

export type DeleteOutcome = { deleted: 'reference' | 'rejected' | 'none' };

export interface EditHandler {
  applyEdit(
    rawComment: RawComment,
    ingestionLogId: string,
  ): Promise<EditOutcome>;
  applyDelete(
    externalCommentId: string,
    commentKind: CommentKind,
    ingestionLogId: string,
  ): Promise<DeleteOutcome>;
}

/**
 * SHA-256 of a UTF-8 string, hex-encoded. Mirrors the helper used by the
 * pipeline so an edit and a fresh ingest of the same body compute the same
 * `contentHash`.
 */
function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/**
 * Run the existing pgvector cosine query against `ReviewChecklistEmbedding` but
 * exclude a specific checklist id (the comment's current parent). Used in
 * `applyEdit`'s save path - we want to know whether the *edited* body now
 * better matches some *other* checklist; if not, we leave it attached to the
 * same parent.
 *
 * Returns `null` when no other embeddings exist (single-checklist instance).
 */
async function findNearestChecklistExcluding(
  vector: number[],
  excludeChecklistId: string,
): Promise<{ reviewChecklistId: string; similarity: number } | null> {
  const vectorStr = `[${vector.join(',')}]`;
  const rows = await prisma.$queryRawUnsafe<
    Array<{ reviewChecklistId: string; similarity: number }>
  >(
    `SELECT "reviewChecklistId", 1 - (vector <=> $1::vector) AS similarity
     FROM "ReviewChecklistEmbedding"
     WHERE "reviewChecklistId" <> $2
     ORDER BY vector <=> $1::vector
     LIMIT 1`,
    vectorStr,
    excludeChecklistId,
  );

  if (rows.length === 0) return null;

  return {
    reviewChecklistId: rows[0].reviewChecklistId,
    similarity: Number(rows[0].similarity),
  };
}

/**
 * Look up an existing `Reference` by `(externalCommentId, commentKind)`.
 *
 * Reference's unique key is a *partial* unique index (created via raw SQL in
 * the migration - only enforced when both columns are non-null), so Prisma's
 * generated client does not expose a compound `findUnique` variant. We use
 * `findFirst` with both columns; the partial index guarantees at most one row,
 * and the `[externalCommentId, commentKind]` btree index makes the lookup
 * cheap.
 */
async function findReferenceByKey(
  externalCommentId: string,
  commentKind: CommentKind,
): Promise<{ id: string; reviewChecklistId: string } | null> {
  const ref = await prisma.reference.findFirst({
    where: { externalCommentId, commentKind },
    select: { id: true, reviewChecklistId: true },
  });
  return ref;
}

/**
 * Look up an existing `RejectedComment` by `(externalCommentId, commentKind)`.
 * RejectedComment has a real Prisma `@@unique`, so we can use `findUnique` via
 * the generated compound-key alias.
 */
async function findRejectedByKey(
  externalCommentId: string,
  commentKind: CommentKind,
) {
  return prisma.rejectedComment.findUnique({
    where: {
      externalCommentId_commentKind: { externalCommentId, commentKind },
    },
  });
}

/**
 * Build the comment we'll feed into the gate / pipeline / persistence.
 *
 * We re-normalize and re-hash defensively so the handler is correct regardless
 * of source: the polling fetcher already normalizes upstream (so this is a
 * no-op there), but a webhook payload arrives raw. Either way, downstream
 * stages see a single canonical form.
 */
function prepareComment(rawComment: RawComment): RawComment {
  const body = normalizeComment(rawComment.body);
  return {
    ...rawComment,
    body,
    contentHash: sha256Hex(body),
  };
}

/**
 * Build a `RejectedComment` upsert payload from a comment + verdict.
 * Centralized so the create / update branches stay in lockstep.
 */
function buildRejectedUpsertData(
  comment: RawComment,
  verdict: QualificationVerdict,
) {
  return {
    create: {
      externalCommentId: comment.externalCommentId,
      commentKind: comment.commentKind,
      body: comment.body,
      contentHash: comment.contentHash,
      commentAuthorUsername: comment.commentAuthorUsername,
      prAuthorUsername: comment.prAuthorUsername || null,
      prUrl: comment.prUrl,
      commentUrl: comment.commentUrl,
      verdictReason: verdict.verdictReason,
      verdictConfidence: verdict.verdictConfidence,
      gateVersion: verdict.gateVersion,
    },
    update: {
      body: comment.body,
      contentHash: comment.contentHash,
      commentAuthorUsername: comment.commentAuthorUsername,
      prAuthorUsername: comment.prAuthorUsername || null,
      prUrl: comment.prUrl,
      commentUrl: comment.commentUrl,
      verdictReason: verdict.verdictReason,
      verdictConfidence: verdict.verdictConfidence,
      gateVersion: verdict.gateVersion,
    },
  };
}

/**
 * Build a Edit_Handler bound to the given pipeline, gate, and providers.
 *
 * Decoupling construction this way lets callers (the polling fetcher and the
 * optional webhook handler) share a single handler instance per request scope
 * and lets tests inject fakes for the gate and providers.
 */
export function makeEditHandler(deps: EditHandlerDeps): EditHandler {
  /**
   * Source-agnostic upstream-edit handler - called from both the
   * Polling_Fetcher (on contentHash mismatch) and the optional
   * Webhook_Handler (on `*.edited` events).
   *
   * Decision tree:
   *   1. Reference exists?
   *      a. Re-run gate.
   *      b. discard → delete Reference, upsert RejectedComment, orphan-cleanup
   *         old parent.
   *      c. save → re-extract + re-embed. If nearest-other-checklist ≥
   *         threshold, reattach Reference to it and orphan-cleanup old parent.
   *         Else update Reference fields in place (description, contentHash);
   *         the parent's body is *not* touched.
   *   2. Else RejectedComment exists?
   *      a. Re-run gate.
   *      b. save → delete RejectedComment, run skip-gate pipeline.
   *      c. discard → update RejectedComment in place.
   *   3. Else: emit `edit_for_unknown_comment`, run full pipeline.
   *
   * On save-path failure inside the existing-Reference branch (AI provider
   * down, DB blip), we leave the Reference in place and bubble a `failed`
   * outcome - the next polling cycle will pick the edit up again via
   * contentHash mismatch.
   */
  async function applyEdit(
    rawComment: RawComment,
    ingestionLogId: string,
  ): Promise<EditOutcome> {
    const comment = prepareComment(rawComment);
    const existingRef = await findReferenceByKey(
      comment.externalCommentId,
      comment.commentKind,
    );

    if (existingRef) {
      return handleEditOfExistingReference(comment, existingRef, ingestionLogId);
    }

    const existingRejected = await findRejectedByKey(
      comment.externalCommentId,
      comment.commentKind,
    );

    if (existingRejected) {
      return handleEditOfExistingRejected(comment, existingRejected, ingestionLogId);
    }

    // Neither - likely an edit fired before the create event reached us (or the
    // create was lost). Telemetry-only emit, then process as new.
    await emit({
      ingestionLogId,
      kind: 'edit_for_unknown_comment',
      externalCommentId: comment.externalCommentId,
      commentKind: comment.commentKind,
    });

    const outcome = await deps.pipeline.processRawComment({
      rawComment: comment,
      ingestionLogId,
    });

    return { action: 'unknown_then_processed', outcome };
  }

  async function handleEditOfExistingReference(
    comment: RawComment,
    existingRef: { id: string; reviewChecklistId: string },
    ingestionLogId: string,
  ): Promise<EditOutcome> {
    const verdict = await deps.gate(comment);

    if (verdict.verdict === 'discard') {
      // Move the comment from the saved corpus into the rejected pile.
      // Reference delete + RejectedComment upsert + orphan cleanup all run
      // inside a single tx so we never observe an intermediate "neither
      // Reference nor RejectedComment" state.
      const rejectedRow = await prisma.$transaction(async (tx) => {
        await tx.reference.delete({ where: { id: existingRef.id } });
        const upsertData = buildRejectedUpsertData(comment, verdict);
        const rejected = await tx.rejectedComment.upsert({
          where: {
            externalCommentId_commentKind: {
              externalCommentId: comment.externalCommentId,
              commentKind: comment.commentKind,
            },
          },
          create: upsertData.create,
          update: upsertData.update,
        });
        await orphanCleanup(existingRef.reviewChecklistId, tx);
        return rejected;
      });

      await emit({
        ingestionLogId,
        kind: 'edit_applied',
        externalCommentId: comment.externalCommentId,
        commentKind: comment.commentKind,
        verdict: verdict.verdict,
        verdictReason: verdict.verdictReason,
        verdictConfidence: verdict.verdictConfidence,
        meta: {
          rejectedCommentId: rejectedRow.id,
          oldParentChecklistId: existingRef.reviewChecklistId,
          source: verdict.source,
          transition: 'reference_to_rejected',
        },
      });

      return { action: 'rejected_after_edit', rejectedCommentId: rejectedRow.id };
    }

    // Save path: re-extract + re-embed, then dedup against *other* checklists.
    // We protect against transient AI / DB failures here because, unlike the
    // rejection path, we'd otherwise leave the Reference pointing at a stale
    // body.
    try {
      const processingProvider = await deps.processingProvider();
      const insight = await processingProvider.extractInsight(comment.body);

      const embeddingProvider = await deps.embeddingProvider();
      const vector = await embeddingProvider.generateEmbedding(insight.description);

      const nearest = await findNearestChecklistExcluding(
        vector,
        existingRef.reviewChecklistId,
      );

      if (nearest && nearest.similarity >= deps.similarityThreshold) {
        // Reattach: update the Reference's parent + bump the new parent's
        // updatedAt + orphan-cleanup the old parent. The new parent's *body* is
        // intentionally not modified - the merged comment is one of many
        // references.
        await prisma.$transaction(async (tx) => {
          await tx.reference.update({
            where: { id: existingRef.id },
            data: {
              reviewChecklistId: nearest.reviewChecklistId,
              contentHash: comment.contentHash,
              description: insight.description,
            },
          });
          await tx.reviewChecklist.update({
            where: { id: nearest.reviewChecklistId },
            data: { updatedAt: new Date() },
          });
          await orphanCleanup(existingRef.reviewChecklistId, tx);
        });

        await emit({
          ingestionLogId,
          kind: 'edit_applied',
          externalCommentId: comment.externalCommentId,
          commentKind: comment.commentKind,
          verdict: verdict.verdict,
          verdictReason: verdict.verdictReason,
          verdictConfidence: verdict.verdictConfidence,
          reviewChecklistId: nearest.reviewChecklistId,
          referenceId: existingRef.id,
          meta: {
            oldParentChecklistId: existingRef.reviewChecklistId,
            newParentChecklistId: nearest.reviewChecklistId,
            similarity: nearest.similarity,
            source: verdict.source,
            reattached: true,
          },
        });

        return {
          action: 'reattached',
          referenceId: existingRef.id,
          oldParentId: existingRef.reviewChecklistId,
          newParentId: nearest.reviewChecklistId,
        };
      }

      // In-place update: only the Reference's contentHash and description
      // change. The parent ReviewChecklist's body stays untouched ("only
      // Reference fields update").
      await prisma.$transaction(async (tx) => {
        await tx.reference.update({
          where: { id: existingRef.id },
          data: {
            contentHash: comment.contentHash,
            description: insight.description,
          },
        });
        // Bump the parent's updatedAt so timeline / cache invalidation sees the
        // activity even though no fields on the parent changed.
        await tx.reviewChecklist.update({
          where: { id: existingRef.reviewChecklistId },
          data: { updatedAt: new Date() },
        });
      });

      await emit({
        ingestionLogId,
        kind: 'edit_applied',
        externalCommentId: comment.externalCommentId,
        commentKind: comment.commentKind,
        verdict: verdict.verdict,
        verdictReason: verdict.verdictReason,
        verdictConfidence: verdict.verdictConfidence,
        reviewChecklistId: existingRef.reviewChecklistId,
        referenceId: existingRef.id,
        meta: {
          source: verdict.source,
          reattached: false,
        },
      });

      return { action: 'updated_in_place', referenceId: existingRef.id };
    } catch (err) {
      const errorDetails = err instanceof Error ? err.message : String(err);
      await emit({
        ingestionLogId,
        kind: 'processing_failed',
        externalCommentId: comment.externalCommentId,
        commentKind: comment.commentKind,
        errorDetails,
        meta: { stage: 'edit_save_path' },
      });
      return { action: 'failed', error: errorDetails };
    }
  }

  async function handleEditOfExistingRejected(
    comment: RawComment,
    existingRejected: { id: string },
    ingestionLogId: string,
  ): Promise<EditOutcome> {
    const verdict = await deps.gate(comment);

    if (verdict.verdict === 'discard') {
      // Refresh the rejection record in place so later inspection / promotion
      // sees the new body and the most recent gate decision.
      await prisma.rejectedComment.update({
        where: { id: existingRejected.id },
        data: buildRejectedUpsertData(comment, verdict).update,
      });

      await emit({
        ingestionLogId,
        kind: 'edit_applied',
        externalCommentId: comment.externalCommentId,
        commentKind: comment.commentKind,
        verdict: verdict.verdict,
        verdictReason: verdict.verdictReason,
        verdictConfidence: verdict.verdictConfidence,
        meta: {
          rejectedCommentId: existingRejected.id,
          source: verdict.source,
          updatedRejected: true,
        },
      });

      return {
        action: 'rejected_unchanged',
        rejectedCommentId: existingRejected.id,
      };
    }

    // The edit changed the verdict from discard to save: drop the
    // RejectedComment row and run the skip-gate pipeline (the gate has already
    // been satisfied above; re-running it would waste an AI call).
    await prisma.rejectedComment.delete({ where: { id: existingRejected.id } });

    const outcome = await deps.pipeline.processQualifiedComment(
      comment,
      ingestionLogId,
    );

    await emit({
      ingestionLogId,
      kind: 'edit_applied',
      externalCommentId: comment.externalCommentId,
      commentKind: comment.commentKind,
      verdict: verdict.verdict,
      verdictReason: verdict.verdictReason,
      verdictConfidence: verdict.verdictConfidence,
      reviewChecklistId: outcome.reviewChecklistId,
      referenceId: outcome.referenceId,
      meta: {
        source: verdict.source,
        promotedFromRejected: true,
        pipelineAction: outcome.action,
      },
    });

    return {
      action: 'promoted_after_edit',
      reviewChecklistId: outcome.reviewChecklistId,
      referenceId: outcome.referenceId,
      pipelineAction: outcome.action,
    };
  }

  /**
   * Webhook-only delete handler. The Polling_Fetcher does NOT call this:
   * a comment that disappears from search results is assumed to have moved
   * outside the lookback window, not deleted.
   *
   * Decision tree:
   *   1. Reference exists? → delete it + orphan-cleanup parent.
   *   2. Else RejectedComment exists? → delete it.
   *   3. Else: emit `edit_for_unknown_comment` (telemetry only).
   */
  async function applyDelete(
    externalCommentId: string,
    commentKind: CommentKind,
    ingestionLogId: string,
  ): Promise<DeleteOutcome> {
    const existingRef = await findReferenceByKey(externalCommentId, commentKind);

    if (existingRef) {
      await prisma.$transaction(async (tx) => {
        await tx.reference.delete({ where: { id: existingRef.id } });
        await orphanCleanup(existingRef.reviewChecklistId, tx);
      });

      await emit({
        ingestionLogId,
        kind: 'delete_applied',
        externalCommentId,
        commentKind,
        meta: {
          referenceId: existingRef.id,
          parentChecklistId: existingRef.reviewChecklistId,
          target: 'reference',
        },
      });

      return { deleted: 'reference' };
    }

    const existingRejected = await findRejectedByKey(externalCommentId, commentKind);

    if (existingRejected) {
      await prisma.rejectedComment.delete({ where: { id: existingRejected.id } });

      await emit({
        ingestionLogId,
        kind: 'delete_applied',
        externalCommentId,
        commentKind,
        meta: {
          rejectedCommentId: existingRejected.id,
          target: 'rejected',
        },
      });

      return { deleted: 'rejected' };
    }

    // Unknown comment - never seen by the pipeline (or already cleaned up).
    // Telemetry-only emit so admins can audit unmatched deletes.
    await emit({
      ingestionLogId,
      kind: 'edit_for_unknown_comment',
      externalCommentId,
      commentKind,
      meta: { trigger: 'delete' },
    });

    return { deleted: 'none' };
  }

  return { applyEdit, applyDelete };
}
