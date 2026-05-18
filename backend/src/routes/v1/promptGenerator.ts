import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  generatePrompt,
  listPromptTypes,
} from '../../services/promptService.js';
// Side-effect import: registering this module populates the prompt-type
// registry on first load.
import '../../services/promptTypes/index.js';
import { authMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validation.js';
import type { PromptRequest } from '../../types/api.js';

const router = Router();

router.use(authMiddleware);

/**
 * Body validator for `POST /api/v1/prompt-generator`.
 *
 * The route is registry-driven: the body must carry a string `typeId` that
 * identifies a registered prompt type. `input` is optional and shape-checked
 * by the prompt type's Zod schema inside `generatePrompt`, so this validator
 * only verifies the surface envelope.
 */
function validatePromptBody(body: unknown): string | null {
  if (!body || typeof body !== 'object') {
    return 'Request body is required';
  }

  const b = body as Record<string, unknown>;

  if (typeof b.typeId !== 'string' || b.typeId.trim().length === 0) {
    return 'typeId is required';
  }

  if (
    b.input !== undefined &&
    (typeof b.input !== 'object' || b.input === null || Array.isArray(b.input))
  ) {
    return 'input must be an object';
  }

  return null;
}

/**
 * GET /api/v1/prompt-generator/types — return descriptors for every
 * registered prompt type. The frontend uses these to drive its dynamic form.
 */
router.get('/types', (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ types: listPromptTypes() });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/prompt-generator — generate a prompt for the chosen type.
 */
router.post(
  '/',
  validateBody(validatePromptBody),
  (req: Request, res: Response, next: NextFunction) => {
    try {
      const { typeId, input } = req.body as PromptRequest;
      const result = generatePrompt({ typeId, input: input ?? {} });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

export default router;
