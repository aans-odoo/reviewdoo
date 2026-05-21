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
  if (typeof b.processingConfigId !== 'string' || !b.processingConfigId.trim()) {
    return 'processingConfigId is required';
  }
  if (typeof b.embeddingConfigId !== 'string' || !b.embeddingConfigId.trim()) {
    return 'embeddingConfigId is required';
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
