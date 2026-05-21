import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';

const prisma = new PrismaClient();

const router = Router();

router.use(authMiddleware);
router.use(requireRole('admin'));

/**
 * GET /api/v1/ingestion/polling/status
 *
 * Per-author snapshot used by the Frontend to display polling health:
 * - `lastIngested`   - newest comment timestamp seen for the author
 * - `pollingPaused`  - admin-controlled kill switch on the author
 * - `lastRunAt`      - `startedAt` of the most recent `polling:github` log
 * - `lastRunStatus`  - its terminal status (`completed` / `failed` / `running`)
 *
 * Restricted to admins because the underlying logs reveal ingestion errors.
 */
router.get('/status', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const authors = await prisma.author.findMany({
      where: { platform: 'github' },
      select: {
        id: true,
        username: true,
        lastIngested: true,
        pollingPaused: true,
      },
      orderBy: { username: 'asc' },
    });

    const status = await Promise.all(
      authors.map(async (author) => {
        const lastRun = await prisma.ingestionLog.findFirst({
          where: { authorId: author.id, source: 'polling:github' },
          orderBy: { startedAt: 'desc' },
          select: { startedAt: true, status: true },
        });

        return {
          authorId: author.id,
          username: author.username,
          lastIngested: author.lastIngested,
          pollingPaused: author.pollingPaused,
          lastRunAt: lastRun?.startedAt ?? null,
          lastRunStatus: lastRun?.status ?? null,
        };
      }),
    );

    res.json({ authors: status });
  } catch (err) {
    next(err);
  }
});

export default router;
