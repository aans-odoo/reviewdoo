import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import { createAuthor, listAuthors, deleteAuthor } from '../../services/authorService.js';
import { startHistoricalIngestion } from '../../jobs/historicalIngestion.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validateBody } from '../../middleware/validation.js';
import { NotFoundError } from '../../utils/errors.js';
import type { CreateAuthorInput } from '../../types/api.js';

const prisma = new PrismaClient();

const router = Router();

router.use(authMiddleware);

function validateCreateAuthorBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (typeof b.username !== 'string' || !b.username.trim()) return 'username is required';
  return null;
}

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const authors = await listAuthors();
    res.json({ authors });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireRole('admin'), validateBody(validateCreateAuthorBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = req.body as CreateAuthorInput;
    const userId = req.user!.id;
    const author = await createAuthor(input, userId);
    res.status(201).json({ author });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await deleteAuthor(req.params.id as string);
    res.json({ message: 'Author deleted successfully' });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/:id/refetch',
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id as string;

      const author = await prisma.author.findUnique({ where: { id } });
      if (!author) {
        throw new NotFoundError(`Author with id "${id}" not found`);
      }

      const userId = req.user!.id;
      const jobId = await startHistoricalIngestion(author.id, userId);

      res.status(202).json({ jobId });
    } catch (err) {
      next(err);
    }
  }
);

async function setPollingPaused(
  req: Request,
  res: Response,
  next: NextFunction,
  pollingPaused: boolean
) {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !id.trim()) {
      throw new NotFoundError('Author id is required');
    }

    const existing = await prisma.author.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundError(`Author with id "${id}" not found`);
    }

    const author = await prisma.author.update({
      where: { id },
      data: { pollingPaused },
    });

    res.json({ author });
  } catch (err) {
    next(err);
  }
}

router.post(
  '/:id/polling/pause',
  requireRole('admin'),
  (req: Request, res: Response, next: NextFunction) => setPollingPaused(req, res, next, true)
);

router.post(
  '/:id/polling/resume',
  requireRole('admin'),
  (req: Request, res: Response, next: NextFunction) => setPollingPaused(req, res, next, false)
);

export default router;
