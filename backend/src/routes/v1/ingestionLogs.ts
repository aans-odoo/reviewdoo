import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { listLogs, getLogDetail } from '../../services/ingestionService.js';
import { authMiddleware } from '../../middleware/auth.js';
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

export default router;
