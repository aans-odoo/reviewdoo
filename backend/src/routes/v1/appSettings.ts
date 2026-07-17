import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { getAppSettings, updateAppSettings } from '../../services/appSettingsService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validateBody } from '../../middleware/validation.js';
import type { AppSettingsInput } from '../../types/api.js';

const router = Router();

function validateAppSettingsBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b || typeof b !== 'object') return 'Request body is required';

  const hasTeamName = b.teamName !== undefined;
  const hasLogo = b.teamLogoUrl !== undefined;
  const hasPrompt = b.initPrompt !== undefined;
  if (!hasTeamName && !hasLogo && !hasPrompt) {
    return 'At least one of teamName, teamLogoUrl or initPrompt is required';
  }
  if (hasTeamName && (typeof b.teamName !== 'string' || !b.teamName.trim())) {
    return 'teamName must be a non-empty string';
  }
  if (hasLogo && (typeof b.teamLogoUrl !== 'string' || !b.teamLogoUrl.trim())) {
    return 'teamLogoUrl must be a non-empty string';
  }
  if (hasPrompt && (typeof b.initPrompt !== 'string' || !b.initPrompt.trim())) {
    return 'initPrompt must be a non-empty string';
  }
  return null;
}

// Public read: the header logo needs to render before a user logs in, and the
// init prompt is served to the unauthenticated MCP endpoint anyway.
router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const settings = await getAppSettings();
    res.json({ settings });
  } catch (err) {
    next(err);
  }
});

// Admin-only write.
router.put(
  '/',
  authMiddleware,
  requireRole('admin'),
  validateBody(validateAppSettingsBody),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = req.body as AppSettingsInput;
      const settings = await updateAppSettings(input);
      res.json({ settings });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
