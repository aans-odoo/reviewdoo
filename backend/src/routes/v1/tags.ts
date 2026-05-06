import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { listTags, createTag, updateTag, deleteTag } from '../../services/guidelineService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validation.js';

const router = Router();

router.use(authMiddleware);

function validateCreateTagBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (typeof b.name !== 'string' || !b.name.trim()) return 'name is required';
  return null;
}

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const tags = await listTags();
    res.json({ tags });
  } catch (err) {
    next(err);
  }
});

router.post('/', validateBody(validateCreateTagBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tag = await createTag(req.body.name);
    res.status(201).json({ tag });
  } catch (err) {
    next(err);
  }
});

router.put('/:id', validateBody(validateCreateTagBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tag = await updateTag(req.params.id as string, req.body.name);
    res.json({ tag });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await deleteTag(req.params.id as string);
    res.json({ message: 'Tag deleted successfully' });
  } catch (err) {
    next(err);
  }
});

export default router;
