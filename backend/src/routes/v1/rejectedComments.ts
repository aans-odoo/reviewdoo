import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  listRejected,
  deleteRejected,
  promoteRejected,
  type ProcessQualifiedComment,
} from '../../services/rejectedCommentService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { ValidationError } from '../../utils/errors.js';
import type { CommentKind } from '../../platforms/types.js';
import { makePipeline, type Pipeline } from '../../services/processingPipeline.js';
import { makeQualificationGate } from '../../services/qualificationGate.js';
import {
  getProcessingProvider,
  getEmbeddingProvider,
} from '../../services/ingestionAIConfigService.js';
import { getConfig } from '../../config/index.js';

const router = Router();

router.use(authMiddleware);
router.use(requireRole('admin'));

const SUPPORTED_COMMENT_KINDS: readonly CommentKind[] = [
  'pr_review_body',
  'review_comment',
  'issue_comment',
  'review_thread_reply',
];

/**
 * Lazy singleton pipeline. Construction itself is cheap (no I/O - the provider
 * thunks resolve the IngestionAIConfig only when a stage actually runs), but
 * reusing a single instance per process avoids redundant gate-factory
 * allocations across promote requests.
 *
 * Mirrors the pipeline construction in `pollingService` and
 * `historicalIngestion` so a promotion runs through the exact same post-gate
 * stages (extract → embed → dedup → persist) as automatic ingestion.
 */
let cachedPipeline: Pipeline | undefined;
function getPipeline(): Pipeline {
  if (!cachedPipeline) {
    cachedPipeline = makePipeline({
      gate: makeQualificationGate({ processingProvider: getProcessingProvider }),
      processingProvider: getProcessingProvider,
      embeddingProvider: getEmbeddingProvider,
      similarityThreshold: getConfig().ingestion.dedupSimilarityThreshold,
    });
  }
  return cachedPipeline;
}

/**
 * Skip-gate entry point used by `promoteRejected`. Promotion is the admin's
 * explicit override of a prior gate `discard`, so we route the synthetic
 * `RawComment` straight at `processQualifiedComment` (extract → embed → dedup →
 * persist).
 */
const processQualifiedComment: ProcessQualifiedComment = (rawComment, ingestionLogId) =>
  getPipeline().processQualifiedComment(rawComment, ingestionLogId);

function parsePageParam(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError(`${name} must be a positive integer`);
  }
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    throw new ValidationError(`${name} must be a positive integer`);
  }
  return num;
}

function parseStringFilter(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new ValidationError(`${name} must be a string`);
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function parseCommentKind(value: unknown): CommentKind | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  if (!SUPPORTED_COMMENT_KINDS.includes(value as CommentKind)) {
    throw new ValidationError(
      `commentKind must be one of: ${SUPPORTED_COMMENT_KINDS.join(', ')}`,
    );
  }
  return value as CommentKind;
}

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = parsePageParam(req.query.page, 'page');
    const pageSize = parsePageParam(req.query.pageSize, 'pageSize');
    const verdictReason = parseStringFilter(req.query.verdictReason, 'verdictReason');
    const commentAuthorUsername = parseStringFilter(
      req.query.commentAuthorUsername,
      'commentAuthorUsername',
    );
    const prAuthorUsername = parseStringFilter(
      req.query.prAuthorUsername,
      'prAuthorUsername',
    );
    const commentKind = parseCommentKind(req.query.commentKind);

    const result = await listRejected({
      page,
      pageSize,
      verdictReason,
      commentAuthorUsername,
      prAuthorUsername,
      commentKind,
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post(
  '/:id/promote',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id;
      if (typeof id !== 'string' || id.trim() === '') {
        throw new ValidationError('Rejected comment id is required');
      }

      const ingestionLogId =
        req.body && typeof req.body === 'object'
          ? parseStringFilter(
              (req.body as Record<string, unknown>).ingestionLogId,
              'ingestionLogId',
            )
          : undefined;

      const result = await promoteRejected(
        id,
        { processQualifiedComment },
        ingestionLogId,
      );

      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || id.trim() === '') {
      throw new ValidationError('Rejected comment id is required');
    }

    await deleteRejected(id);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

export default router;
