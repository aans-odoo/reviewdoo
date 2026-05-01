import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { createAuthor, listAuthors, deleteAuthor } from '../../services/authorService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validation.js';
import type { CreateAuthorInput } from '../../types/api.js';

const router = Router();

router.use(authMiddleware);

function validateCreateAuthorBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (typeof b.username !== 'string' || !b.username.trim()) return 'username is required';
  if (typeof b.platform !== 'string' || !b.platform.trim()) return 'platform is required';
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

router.post('/', validateBody(validateCreateAuthorBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = req.body as CreateAuthorInput;
    const userId = req.user!.id;
    const author = await createAuthor(input, userId);
    res.status(201).json({ author });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await deleteAuthor(req.params.id as string);
    res.json({ message: 'Author deleted successfully' });
  } catch (err) {
    next(err);
  }
});

export default router;
