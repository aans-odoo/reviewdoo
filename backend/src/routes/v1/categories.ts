import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
} from '../../services/categoryService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validateBody } from '../../middleware/validation.js';

const router = Router();

router.use(authMiddleware);

function validateNameBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (typeof b.name !== 'string' || !b.name.trim()) return 'name is required';
  return null;
}

// Readable by any authenticated user so dropdowns can be populated.
router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const categories = await listCategories();
    res.json({ categories });
  } catch (err) {
    next(err);
  }
});

// Mutations are admin-only.
router.post(
  '/',
  requireRole('admin'),
  validateBody(validateNameBody),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const category = await createCategory(req.body.name);
      res.status(201).json({ category });
    } catch (err) {
      next(err);
    }
  }
);

router.put(
  '/:id',
  requireRole('admin'),
  validateBody(validateNameBody),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const category = await updateCategory(req.params.id as string, req.body.name);
      res.json({ category });
    } catch (err) {
      next(err);
    }
  }
);

router.delete(
  '/:id',
  requireRole('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await deleteCategory(req.params.id as string);
      res.json({ message: 'Category deleted successfully' });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
