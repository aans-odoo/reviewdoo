import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { listConfigs, createConfig, updateConfig, deleteConfig, testConfig } from '../../services/aiConfigService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validation.js';
import type { CreateAIModelConfigInput, UpdateAIModelConfigInput } from '../../types/api.js';

const router = Router();

router.use(authMiddleware);

function validateCreateConfigBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (typeof b.providerName !== 'string' || !b.providerName.trim()) return 'providerName is required';
  if (typeof b.modelId !== 'string' || !b.modelId.trim()) return 'modelId is required';
  if (typeof b.apiKey !== 'string' || !b.apiKey) return 'apiKey is required';
  if (b.usageType !== 'embedding' && b.usageType !== 'processing') {
    return 'usageType must be "embedding" or "processing"';
  }
  return null;
}

function validateUpdateConfigBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (b.providerName !== undefined && (typeof b.providerName !== 'string' || !b.providerName.trim())) {
    return 'providerName must be a non-empty string';
  }
  if (b.modelId !== undefined && (typeof b.modelId !== 'string' || !b.modelId.trim())) {
    return 'modelId must be a non-empty string';
  }
  if (b.apiKey !== undefined && (typeof b.apiKey !== 'string' || !b.apiKey)) {
    return 'apiKey must be a non-empty string';
  }
  if (b.usageType !== undefined && b.usageType !== 'embedding' && b.usageType !== 'processing') {
    return 'usageType must be "embedding" or "processing"';
  }
  if (b.isActive !== undefined && typeof b.isActive !== 'boolean') {
    return 'isActive must be a boolean';
  }
  const hasUpdate = b.providerName !== undefined || b.modelId !== undefined ||
    b.apiKey !== undefined || b.usageType !== undefined || b.isActive !== undefined;
  if (!hasUpdate) {
    return 'At least one field must be provided for update';
  }
  return null;
}

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const configs = await listConfigs(req.user!.id);
    res.json({ configs });
  } catch (err) {
    next(err);
  }
});

router.post('/', validateBody(validateCreateConfigBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = req.body as CreateAIModelConfigInput;
    const config = await createConfig(req.user!.id, input);
    res.status(201).json({ config });
  } catch (err) {
    next(err);
  }
});

router.put('/:id', validateBody(validateUpdateConfigBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = req.body as UpdateAIModelConfigInput;
    const config = await updateConfig(req.params.id as string, req.user!.id, input);
    res.json({ config });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await deleteConfig(req.params.id as string, req.user!.id);
    res.json({ message: 'AI model configuration deleted successfully' });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/test', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await testConfig(req.params.id as string, req.user!.id);
    res.json({ result });
  } catch (err) {
    next(err);
  }
});

export default router;
