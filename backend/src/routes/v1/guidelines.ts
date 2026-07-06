import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  listGuidelines,
  getGuidelineById,
  createGuideline,
  updateGuideline,
  deleteGuideline,
  semanticSearch,
  exportGuidelines,
  importGuidelines,
} from '../../services/guidelineService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validateBody } from '../../middleware/validation.js';

const router = Router();

// --- Public routes (no authentication required) ---
// The single-guideline detail view is intentionally public so it can be shared
// with anyone. Write actions below remain behind authMiddleware.
//
// `/export` is registered here (with its own auth) purely so it is matched
// before the public `/:id` route and never treated as an id of "export".
router.get('/export', authMiddleware, requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await exportGuidelines();
    res.setHeader('Content-Disposition', 'attachment; filename="guidelines-export.json"');
    res.json({ guidelines: data, exportedAt: new Date().toISOString(), version: 1 });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const guideline = await getGuidelineById(req.params.id as string);
    res.json({ guideline });
  } catch (err) {
    next(err);
  }
});

// --- Authenticated routes ---
router.use(authMiddleware);

function validateCreateGuidelineBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (typeof b.content !== 'string' || !b.content.trim()) return 'content is required';
  if (typeof b.severity !== 'string' || !b.severity.trim()) return 'severity is required';
  if (b.tagIds !== undefined && !Array.isArray(b.tagIds)) return 'tagIds must be an array';
  return null;
}

function validateUpdateGuidelineBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  const hasField =
    b.content !== undefined ||
    b.severity !== undefined ||
    b.tagIds !== undefined;
  if (!hasField) return 'At least one field must be provided for update';
  if (b.content !== undefined && (typeof b.content !== 'string' || !b.content.trim()))
    return 'content must be a non-empty string';
  if (b.severity !== undefined && (typeof b.severity !== 'string' || !b.severity.trim()))
    return 'severity must be a non-empty string';
  if (b.tagIds !== undefined && !Array.isArray(b.tagIds))
    return 'tagIds must be an array';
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
    const tagId = req.query.tagId as string | undefined;
    const search = req.query.search as string | undefined;
    const guidelines = await listGuidelines(tagId, search);
    res.json({ guidelines });
  } catch (err) {
    next(err);
  }
});

router.post('/', validateBody(validateCreateGuidelineBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const guideline = await createGuideline(req.body, userId);
    res.status(201).json({ guideline });
  } catch (err) {
    next(err);
  }
});

router.put('/:id', validateBody(validateUpdateGuidelineBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const guideline = await updateGuideline(req.params.id as string, req.body, userId);
    res.json({ guideline });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await deleteGuideline(req.params.id as string);
    res.json({ message: 'Guideline deleted successfully' });
  } catch (err) {
    next(err);
  }
});

router.post('/semantic-search', validateBody(validateSemanticSearchBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const { query, limit, tagId, excludeId } = req.body as { query: string; limit?: number; tagId?: string; excludeId?: string };
    const results = await semanticSearch(query, userId, { limit, tagId, excludeId });
    res.json({ results });
  } catch (err) {
    next(err);
  }
});

router.post('/import', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const { guidelines, skipDuplicates, generateMissingEmbeddings } = req.body as {
      guidelines: Array<{ content: string; severity: string; tags: string[]; embedding?: number[] }>;
      skipDuplicates?: boolean;
      generateMissingEmbeddings?: boolean;
    };

    if (!Array.isArray(guidelines) || guidelines.length === 0) {
      res.status(400).json({ error: { message: 'guidelines array is required and must not be empty' } });
      return;
    }

    // Basic validation
    for (let i = 0; i < guidelines.length; i++) {
      const g = guidelines[i];
      if (!g.content || typeof g.content !== 'string') {
        res.status(400).json({ error: { message: `guidelines[${i}].content is required` } });
        return;
      }
      if (!g.severity || typeof g.severity !== 'string') {
        res.status(400).json({ error: { message: `guidelines[${i}].severity is required` } });
        return;
      }
    }

    const result = await importGuidelines(guidelines, userId, {
      skipDuplicates: skipDuplicates ?? true,
      generateMissingEmbeddings: generateMissingEmbeddings ?? true,
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
