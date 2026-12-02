import { getReleaseCatalog } from '../../services/odooReleaseService.js';
import { renderInitPrompt, PROMPT_TOKENS } from '../../services/initPromptService.js';
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { getAppSettings, updateAppSettings } from '../../services/appSettingsService.js';
import { clearOdooApiKey, getOdooApiKeyStatus, setOdooApiKey } from '../../services/odooApiKeyService.js';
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

router.get('/releases', async (_req, res) => {
  try { res.json(await getReleaseCatalog()); }
  catch { res.status(503).json({ error: { message: 'Cannot load versions from Runbot. Retry shortly; custom numbered releases are still available.' } }); }
});
// Admin-only: skips the 6-hour cache and re-reads Runbot now. On failure the previous data stays in use.
router.post('/releases/refresh', authMiddleware, requireRole('admin'), async (_req, res) => {
  try { res.json(await getReleaseCatalog(true)); }
  catch { res.status(503).json({ error: { message: 'Cannot reach Runbot. The previous versions stay in use; retry shortly.' } }); }
});
router.get('/prompt-tokens', authMiddleware, requireRole('admin'), (_req, res) => { res.json({ tokens: PROMPT_TOKENS }); });
router.post('/preview-prompt', authMiddleware, requireRole('admin'), async (req, res) => {
  if (typeof req.body?.initPrompt !== 'string' || req.body.initPrompt.length > 100000) { res.status(400).json({ error: { message: 'A prompt of at most 100000 characters is required' } }); return; }
  try { res.json(await renderInitPrompt(req.body.initPrompt, true)); }
  catch { res.status(503).json({ error: { message: 'Live preview unavailable: could not fetch Runbot metadata. Retry shortly.' } }); }
});

// Odoo API key for the odoo_fetch_task MCP tool. Admin-only; responses carry
// only the status and last 4 characters, never the key.
router.get('/odoo-api-key', authMiddleware, requireRole('admin'), async (_req, res, next) => {
  try { res.json({ odooApiKey: await getOdooApiKeyStatus() }); }
  catch (err) { next(err); }
});
router.put(
  '/odoo-api-key',
  authMiddleware,
  requireRole('admin'),
  validateBody((body) => {
    const key = (body as Record<string, unknown> | undefined)?.apiKey;
    return typeof key === 'string' && key.trim() ? null : 'apiKey must be a non-empty string';
  }),
  async (req, res, next) => {
    try { res.json({ odooApiKey: await setOdooApiKey(req.body.apiKey) }); }
    catch (err) { next(err); }
  },
);
router.delete('/odoo-api-key', authMiddleware, requireRole('admin'), async (_req, res, next) => {
  try { res.json({ odooApiKey: await clearOdooApiKey() }); }
  catch (err) { next(err); }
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
