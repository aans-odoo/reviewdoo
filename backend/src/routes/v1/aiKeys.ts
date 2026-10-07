import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  listKeys,
  getStatus,
  addKey,
  removeKey,
  recheckKey,
  acknowledgeMigrationNotice,
  hasActiveKey,
} from '../../services/keyPoolService.js';
import {
  requestRun as requestIndexerRun,
  getStatus as getIndexerStatus,
} from '../../services/indexer.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validateBody } from '../../middleware/validation.js';
import { AINotConfiguredError } from '../../utils/errors.js';

const router = Router();

router.use(authMiddleware);

/**
 * Only `apiKey` and `consent` are read. Any provider, model, or dimension
 * fields in the body are ignored (7.2). Length/trim checks live in the service.
 */
function validateAddKeyBody(body: unknown): string | null {
  if (!body || typeof body !== 'object') return 'Request body is required';
  const b = body as Record<string, unknown>;
  if (b.consent !== true) return 'Consent is required';
  if (typeof b.apiKey !== 'string' || !b.apiKey.trim()) return 'apiKey is required';
  return null;
}

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await listKeys(req.user!);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const status = await getStatus(req.user!);
    res.json(status);
  } catch (err) {
    next(err);
  }
});

router.post('/', validateBody(validateAddKeyBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { apiKey, consent } = req.body as { apiKey: unknown; consent: unknown };
    const key = await addKey(req.user!, { apiKey, consent });
    res.status(201).json({ key, hasActiveKey: await hasActiveKey() });
  } catch (err) {
    next(err);
  }
});

// Registered before the `/:id` routes so `migration-notice` is never read as an id.
router.post('/migration-notice/ack', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await acknowledgeMigrationNotice(req.user!);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// Indexer (Req 9.7, 9.8). Admin only; registered before the `/:id` routes so
// `indexer` is never read as an id.
router.get('/indexer', requireRole('admin'), async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await getIndexerStatus());
  } catch (err) {
    next(err);
  }
});

router.post('/indexer/run', requireRole('admin'), async (_req: Request, res: Response, next: NextFunction) => {
  try {
    if (!(await hasActiveKey())) throw new AINotConfiguredError();
    requestIndexerRun('admin');
    res.status(202).json(await getIndexerStatus());
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await removeKey(req.user!, req.params.id as string);
    res.json({ hasActiveKey: await hasActiveKey() });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/recheck', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await recheckKey(req.user!, req.params.id as string);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
