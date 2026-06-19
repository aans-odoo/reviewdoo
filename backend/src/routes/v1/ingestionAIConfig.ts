import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  getConfig,
  upsertConfig,
  getHealth,
  listOptions,
} from '../../services/ingestionAIConfigService.js';
import type { IngestionAIConfigInput } from '../../services/ingestionAIConfigService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validateBody } from '../../middleware/validation.js';

const router = Router();

router.use(authMiddleware);
router.use(requireRole('admin'));

function validateUpsertBody(body: unknown): string | null {
  const b = body as Record<string, unknown> | null | undefined;
  if (!b) return 'Request body is required';

  for (const key of ['processing', 'embedding'] as const) {
    const value = b[key];
    if (!Array.isArray(value)) {
      return `${key} must be an array of config ids`;
    }
    if (value.some((id) => typeof id !== 'string' || !id.trim())) {
      return `${key} must contain only non-empty config id strings`;
    }
  }
  return null;
}

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const config = await getConfig();
    res.json({ config });
  } catch (err) {
    next(err);
  }
});

router.put('/', validateBody(validateUpsertBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = req.body as IngestionAIConfigInput;
    const config = await upsertConfig(input);
    res.json({ config });
  } catch (err) {
    next(err);
  }
});

router.get('/health', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const health = await getHealth();
    res.json(health);
  } catch (err) {
    next(err);
  }
});

router.get('/options', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const options = await listOptions();
    res.json({ options });
  } catch (err) {
    next(err);
  }
});

export default router;
