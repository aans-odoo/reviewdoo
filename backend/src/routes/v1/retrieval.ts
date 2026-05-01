import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { retrieve } from '../../services/retrievalService.js';
import { apiKeyAuthMiddleware } from '../../middleware/apiKeyAuth.js';
import { validateBody } from '../../middleware/validation.js';
import type { RetrievalRequest } from '../../types/api.js';

const router = Router();

router.use(apiKeyAuthMiddleware);

function validateRetrievalBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';

  const hasDiff = typeof b.diff === 'string' && b.diff.trim().length > 0;
  const hasFiles = Array.isArray(b.files) && b.files.length > 0;

  if (!hasDiff && !hasFiles) {
    return 'Either diff or files must be provided';
  }

  if (b.maxResults !== undefined && (typeof b.maxResults !== 'number' || b.maxResults < 1)) {
    return 'maxResults must be a positive number';
  }

  if (b.tokenBudget !== undefined && (typeof b.tokenBudget !== 'number' || b.tokenBudget < 1)) {
    return 'tokenBudget must be a positive number';
  }

  return null;
}

router.post('/', validateBody(validateRetrievalBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const request = req.body as RetrievalRequest;
    const result = await retrieve(request);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
