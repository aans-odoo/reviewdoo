import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { generatePrompt } from '../../services/promptService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validation.js';
import type { PromptRequest } from '../../types/api.js';

const router = Router();

router.use(authMiddleware);

function validatePromptBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';

  const hasPrNumber = typeof b.prNumber === 'string' && b.prNumber.trim().length > 0;
  const hasBranchName = typeof b.branchName === 'string' && b.branchName.trim().length > 0;

  if (!hasPrNumber && !hasBranchName) {
    return 'Either prNumber or branchName must be provided';
  }

  if (b.tokenBudget !== undefined && (typeof b.tokenBudget !== 'number' || b.tokenBudget < 1)) {
    return 'tokenBudget must be a positive number';
  }

  return null;
}

router.post('/', validateBody(validatePromptBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const request = req.body as PromptRequest;
    const result = await generatePrompt(request, req.user!.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
