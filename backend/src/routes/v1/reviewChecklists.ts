import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  create,
  update,
  deleteItem,
  getById,
  list,
  addReference,
  removeReference,
  semanticSearch,
} from '../../services/reviewChecklistService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validation.js';

const router = Router();

router.use(authMiddleware);

function validateCreateBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (typeof b.description !== 'string' || !b.description.trim()) return 'description is required';
  if (typeof b.severity !== 'string' || !b.severity.trim()) return 'severity is required';
  if (typeof b.category !== 'string' || !b.category.trim()) return 'category is required';
  if (!Array.isArray(b.languages)) return 'languages must be an array';
  if (!Array.isArray(b.filePatterns)) return 'filePatterns must be an array';
  if (b.references !== undefined) {
    if (!Array.isArray(b.references)) return 'references must be an array';
    for (const ref of b.references as unknown[]) {
      const r = ref as Record<string, unknown>;
      if (typeof r.url !== 'string' || !r.url.trim()) return 'each reference must have a url';
    }
  }
  return null;
}

function validateUpdateBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  const hasField =
    b.description !== undefined ||
    b.severity !== undefined ||
    b.category !== undefined ||
    b.languages !== undefined ||
    b.filePatterns !== undefined;
  if (!hasField) return 'At least one field must be provided for update';
  if (b.description !== undefined && (typeof b.description !== 'string' || !b.description.trim()))
    return 'description must be a non-empty string';
  if (b.severity !== undefined && (typeof b.severity !== 'string' || !b.severity.trim()))
    return 'severity must be a non-empty string';
  if (b.category !== undefined && (typeof b.category !== 'string' || !b.category.trim()))
    return 'category must be a non-empty string';
  if (b.languages !== undefined && !Array.isArray(b.languages))
    return 'languages must be an array';
  if (b.filePatterns !== undefined && !Array.isArray(b.filePatterns))
    return 'filePatterns must be an array';
  return null;
}

function validateReferenceBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (typeof b.url !== 'string' || !b.url.trim()) return 'url is required';
  return null;
}

function validateSemanticSearchBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (typeof b.query !== 'string' || !b.query.trim()) return 'query is required';
  if (b.limit !== undefined && (typeof b.limit !== 'number' || b.limit < 1))
    return 'limit must be a positive number';
  return null;
}

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = req.query.page ? Number(req.query.page) : undefined;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : undefined;
    const language = req.query.language as string | undefined;
    const category = req.query.category as string | undefined;
    const severity = req.query.severity as string | undefined;
    const fileType = req.query.fileType as string | undefined;
    const source = req.query.source as string | undefined;
    const search = req.query.search as string | undefined;

    const result = await list({ page, pageSize, language, category, severity, fileType, source, search });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await getById(req.params.id as string);
    res.json({ item });
  } catch (err) {
    next(err);
  }
});

router.post('/', validateBody(validateCreateBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const item = await create(req.body, userId);
    res.status(201).json({ item });
  } catch (err) {
    next(err);
  }
});

router.put('/:id', validateBody(validateUpdateBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const item = await update(req.params.id as string, req.body, userId);
    res.json({ item });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await deleteItem(req.params.id as string);
    res.json({ message: 'Review checklist deleted successfully' });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/references', validateBody(validateReferenceBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const reference = await addReference(req.params.id as string, req.body);
    res.status(201).json({ reference });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id/references/:refId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await removeReference(req.params.refId as string);
    res.json({ message: 'Reference removed successfully' });
  } catch (err) {
    next(err);
  }
});

router.post('/semantic-search', validateBody(validateSemanticSearchBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const { query, limit } = req.body as { query: string; limit?: number };
    const results = await semanticSearch(query, userId, { limit });
    res.json({ results });
  } catch (err) {
    next(err);
  }
});

export default router;
