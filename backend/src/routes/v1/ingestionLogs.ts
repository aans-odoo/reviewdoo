import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { listLogs, getLogDetail } from '../../services/ingestionService.js';
import {
  pauseHistoricalIngestion,
  resumeHistoricalIngestion,
} from '../../jobs/historicalIngestion.js';
import {
  listEvents,
  type EventKind,
} from '../../services/ingestionEventService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { ValidationError } from '../../utils/errors.js';
import type { IngestionStatus } from '@prisma/client';

const router = Router();

router.use(authMiddleware);

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = req.query.page ? Number(req.query.page) : undefined;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : undefined;
    const status = req.query.status as IngestionStatus | undefined;
    const authorId = req.query.authorId as string | undefined;

    const result = await listLogs({ page, pageSize, status, authorId });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const log = await getLogDetail(req.params.id as string);
    res.json({ log });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /:id/pause — request a cooperative pause of a running historical fetch.
 * Admin-only. The worker parks at its next page boundary and the run can be
 * resumed later from its persisted cursor.
 */
router.post(
  '/:id/pause',
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id;
      if (typeof id !== 'string' || id.length === 0) {
        throw new ValidationError('Ingestion log id is required');
      }
      const status = await pauseHistoricalIngestion(id);
      res.json({ status });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * POST /:id/resume — resume a paused historical fetch from its cursor.
 * Admin-only.
 */
router.post(
  '/:id/resume',
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id;
      if (typeof id !== 'string' || id.length === 0) {
        throw new ValidationError('Ingestion log id is required');
      }
      const status = await resumeHistoricalIngestion(id);
      res.json({ status });
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  '/:id/events',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id;
      if (typeof id !== 'string' || id.length === 0) {
        throw new ValidationError('Ingestion log id is required');
      }

      const page = req.query.page ? Number(req.query.page) : undefined;
      const pageSize = req.query.pageSize
        ? Number(req.query.pageSize)
        : undefined;
      const kind =
        typeof req.query.kind === 'string' && req.query.kind.length > 0
          ? (req.query.kind as EventKind)
          : undefined;

      const result = await listEvents(id, { page, pageSize, kind });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

export default router;
