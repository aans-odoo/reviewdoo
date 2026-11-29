import { getReleaseCatalog } from '../../services/odooReleaseService.js';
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
  exportReviewChecklists,
  importReviewChecklists,
  EXPORT_FORMAT_VERSION,
  type ImportedReviewChecklist,
} from '../../services/reviewChecklistService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validateBody } from '../../middleware/validation.js';

import { validateVersionRange } from '../../utils/checklistVersions.js';
import { clip, logActivity, userActor } from '../../services/activityService.js';
import { renderShareHtml, renderShareImage } from '../../services/sharePreview.js';
import { getConfig } from '../../config/index.js';

/**
 * Checklist plus the next release for link previews. Runbot is only awaited for
 * versioned checklists (it only drives the "master (x)" label) and for at most 1s,
 * so a slow or down Runbot never delays the preview; the version then shows unlabeled.
 */
async function loadPreview(id: string) {
  const catalog = getReleaseCatalog().catch(() => undefined); // started early so it overlaps the DB read
  const item = await getById(id);
  const nextRelease = item.minVersion || item.maxVersion
    ? await Promise.race([catalog.then((c) => c?.nextRelease), new Promise<undefined>((r) => setTimeout(r, 1000))])
    : undefined;
  return { item, nextRelease };
}

// Browsers keep previews 5 min; Vercel's CDN keeps them 1h and then serves the stale
// copy instantly for up to a day while it refreshes in the background.
const PREVIEW_CACHE = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

const router = Router();

// --- Public routes (no authentication required) ---
// The single-checklist detail view is intentionally public so it can be shared
// with anyone. Write actions below remain behind authMiddleware.
//
// `/export` is registered here (with its own auth) purely so it is matched
// before the public `/:id` route and never treated as an id of "export".
router.get('/export', authMiddleware, requireRole('admin'), async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await exportReviewChecklists();
    logActivity('checklist.export', { actor: userActor(_req.user!), metadata: { count: data.length }, request: _req });
    res.setHeader('Content-Disposition', 'attachment; filename="review-checklists-export.json"');
    res.json({ reviewChecklists: data, exportedAt: new Date().toISOString(), version: EXPORT_FORMAT_VERSION });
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

// Link-preview endpoints hit by chat crawlers through the frontend's vercel.json.
router.get('/:id/share', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { item, nextRelease } = await loadPreview(req.params.id as string);
    res.set('Cache-Control', PREVIEW_CACHE);
    res.type('html').send(renderShareHtml(item, getConfig().frontendUrl, nextRelease));
  } catch (err) {
    next(err);
  }
});

router.get('/:id/og.png', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { item, nextRelease } = await loadPreview(req.params.id as string);
    res.set('Cache-Control', PREVIEW_CACHE);
    res.type('png').send(await renderShareImage(item, nextRelease));
  } catch (err) {
    next(err);
  }
});

// --- Authenticated routes ---
router.use(authMiddleware);
// Populate current examples before synchronous request validation. A Runbot outage
// must not prevent saving a numbered version; validation uses generic guidance then.
router.use(async (req, _res, next) => {
  if (req.body && (req.body.minVersion !== undefined || req.body.maxVersion !== undefined || Array.isArray(req.body.reviewChecklists))) {
    try { await getReleaseCatalog(); } catch { /* Numbered-version validation remains available. */ }
  }
  next();
});

const VALID_SCOPES = ['code', 'commit_message', 'comment', 'general'];
const UPDATABLE_FIELDS = new Set([
  'description', 'severity', 'scope', 'category', 'languages', 'filePatterns',
  'minVersion', 'maxVersion', 'references',
]);

function validateCreateBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  const versionError = validateVersionRange(b);
  if (versionError) return versionError;
  if (typeof b.description !== 'string' || !b.description.trim()) return 'description is required';
  if (typeof b.severity !== 'string' || !b.severity.trim()) return 'severity is required';
  if (b.scope !== undefined && (typeof b.scope !== 'string' || !VALID_SCOPES.includes(b.scope)))
    return `scope must be one of: ${VALID_SCOPES.join(', ')}`;
  if (b.category !== undefined && b.category !== null && typeof b.category !== 'string')
    return 'category must be a string';
  if (!Array.isArray(b.languages)) return 'languages must be an array';
  if (!Array.isArray(b.filePatterns)) return 'filePatterns must be an array';
  // `code` checklists are matched by language, so a language is mandatory.
  // (scope defaults to `code` when omitted.)
  if ((b.scope ?? 'code') === 'code' && (b.languages as unknown[]).length === 0)
    return 'at least one language is required for code checklists';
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
  const versionError = validateVersionRange(b);
  if (versionError) return versionError;
  const hasField =
    b.description !== undefined ||
    b.severity !== undefined ||
    b.scope !== undefined ||
    b.category !== undefined ||
    b.languages !== undefined ||
    b.filePatterns !== undefined || b.minVersion !== undefined || b.maxVersion !== undefined;
  if (!hasField) return 'At least one field must be provided for update';
  if (b.description !== undefined && (typeof b.description !== 'string' || !b.description.trim()))
    return 'description must be a non-empty string';
  if (b.severity !== undefined && (typeof b.severity !== 'string' || !b.severity.trim()))
    return 'severity must be a non-empty string';
  if (b.scope !== undefined && (typeof b.scope !== 'string' || !VALID_SCOPES.includes(b.scope)))
    return `scope must be one of: ${VALID_SCOPES.join(', ')}`;
  // If this update makes the checklist a `code` item and clears its languages,
  // reject it — code checklists must keep at least one language.
  if (b.scope === 'code' && Array.isArray(b.languages) && b.languages.length === 0)
    return 'at least one language is required for code checklists';
  if (b.category !== undefined && b.category !== null && typeof b.category !== 'string')
    return 'category must be a string';
  if (b.languages !== undefined && !Array.isArray(b.languages))
    return 'languages must be an array';
  if (b.filePatterns !== undefined && !Array.isArray(b.filePatterns))
    return 'filePatterns must be an array';
  return null;
}

function validateReferenceBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  const versionError = validateVersionRange(b);
  if (versionError) return versionError;
  if (typeof b.url !== 'string' || !b.url.trim()) return 'url is required';
  return null;
}

function validateSemanticSearchBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  const versionError = validateVersionRange(b);
  if (versionError) return versionError;
  if (typeof b.query !== 'string' || !b.query.trim()) return 'query is required';
  if (b.limit !== undefined && (typeof b.limit !== 'number' || b.limit < 1))
    return 'limit must be a positive number';
  return null;
}

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = req.query.page ? Number(req.query.page) : undefined;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : undefined;
    const offset = req.query.offset !== undefined ? Number(req.query.offset) : undefined;
    const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
    const language = req.query.language as string | undefined;
    const category = req.query.category as string | undefined;
    const severity = req.query.severity as string | undefined;
    const fileType = req.query.fileType as string | undefined;
    const search = req.query.search as string | undefined;
    const sortBy = req.query.sortBy as string | undefined;
    const sortOrder = req.query.sortOrder === 'asc' ? 'asc' : req.query.sortOrder === 'desc' ? 'desc' : undefined;

    const scope = req.query.scope;
    const version = req.query.version;
    if (scope !== undefined && (typeof scope !== 'string' || !VALID_SCOPES.includes(scope))) {
      res.status(400).json({ error: { message: 'Invalid applicability scope' } });
      return;
    }
    if (version !== undefined && (typeof version !== 'string' || !version || validateVersionRange({ minVersion: version }))) {
      res.status(400).json({ error: { message: 'Invalid applicability version' } });
      return;
    }
    const arrays: { languages?: string[]; filePatterns?: string[] } = {};
    for (const key of ['languages', 'filePatterns'] as const) {
      if (req.query[key] === undefined) continue;
      try {
        const values = typeof req.query[key] === 'string' ? JSON.parse(req.query[key] as string) : null;
        if (!Array.isArray(values) || values.length > 100 || values.some(value => typeof value !== 'string' || !value.trim() || value.length > 500)) throw new Error('Invalid values');
        arrays[key] = values;
      } catch {
        res.status(400).json({ error: { message: `${key} must be a JSON array of non-empty strings` } });
        return;
      }
    }

    const result = await list({
      ...arrays,
      scope: scope as string | undefined,
      version: version as string | undefined,
      page,
      pageSize,
      offset: Number.isFinite(offset) ? offset : undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
      language,
      category,
      severity,
      fileType,
      search,
      sortBy,
      sortOrder,
    });
    // Log a text search once per query (first window only), not on every page.
    if (search?.trim() && result.offset === 0) {
      logActivity('checklist.search', {
        actor: userActor(req.user!),
        metadata: { query: clip(search.trim()), resultCount: result.total },
        request: req,
      });
    }
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/import', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    // `generateMissingEmbeddings` (v1 clients) is ignored: the Indexer embeds
    // imported items in the background.
    const { reviewChecklists, skipDuplicates } = req.body as {
      reviewChecklists: ImportedReviewChecklist[];
      skipDuplicates?: boolean;
    };

    if (!Array.isArray(reviewChecklists) || reviewChecklists.length === 0) {
      res.status(400).json({ error: { message: 'reviewChecklists array is required and must not be empty' } });
      return;
    }

    // Basic validation
    for (let i = 0; i < reviewChecklists.length; i++) {
      const c = reviewChecklists[i];
      const versionError = c && validateVersionRange(c);
      if (versionError) {
        res.status(400).json({ error: { message: `reviewChecklists[${i}]: ${versionError}` } });
        return;
      }
      if (!c.description || typeof c.description !== 'string') {
        res.status(400).json({ error: { message: `reviewChecklists[${i}].description is required` } });
        return;
      }
      if (!c.severity || typeof c.severity !== 'string') {
        res.status(400).json({ error: { message: `reviewChecklists[${i}].severity is required` } });
        return;
      }
      if (c.category !== undefined && c.category !== null && typeof c.category !== 'string') {
        res.status(400).json({ error: { message: `reviewChecklists[${i}].category must be a string` } });
        return;
      }
    }

    const result = await importReviewChecklists(
      reviewChecklists.map((c) => ({
        ...c,
        languages: c.languages ?? [],
        filePatterns: c.filePatterns ?? [],
        references: c.references ?? [],
      })),
      userId,
      { skipDuplicates: skipDuplicates ?? true }
    );
    logActivity('checklist.import', {
      actor: userActor(req.user!),
      metadata: { imported: result.imported, skipped: result.skipped },
      request: req,
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/', validateBody(validateCreateBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const item = await create(req.body, userId);
    logActivity('checklist.create', {
      actor: userActor(req.user!),
      target: { type: 'review_checklist', id: item.id },
      metadata: { description: clip(item.description) },
      request: req,
    });
    res.status(201).json({ item });
  } catch (err) {
    next(err);
  }
});

router.put('/:id', validateBody(validateUpdateBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const item = await update(req.params.id as string, req.body, userId);
    logActivity('checklist.update', {
      actor: userActor(req.user!),
      target: { type: 'review_checklist', id: item.id },
      metadata: {
        description: clip(item.description),
        fields: Object.keys(req.body as Record<string, unknown>).filter((k) => UPDATABLE_FIELDS.has(k)),
      },
      request: req,
    });
    res.json({ item });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await getById(req.params.id as string);
    const user = req.user!;

    if (user.role !== 'admin' && item.createdById !== user.id) {
      res.status(403).json({ error: { message: 'Only admins or the creator can delete a guideline' } });
      return;
    }

    await deleteItem(req.params.id as string);
    logActivity('checklist.delete', {
      actor: userActor(user),
      target: { type: 'review_checklist', id: item.id },
      metadata: { description: clip(item.description) },
      request: req,
    });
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
    const { query, limit, excludeId, purpose } = req.body as {
      query: string;
      limit?: number;
      excludeId?: string;
      purpose?: string;
    };
    const results = await semanticSearch(query, { limit, excludeId, usedById: req.user!.id });
    // The editor's duplicate check is not a user search; don't log it.
    if (purpose !== 'duplicate_check') {
      logActivity('checklist.semantic_search', {
        actor: userActor(req.user!),
        metadata: { query: clip(query.trim()), resultCount: results.length },
        request: req,
      });
    }
    res.json({ results });
  } catch (err) {
    next(err);
  }
});

export default router;
