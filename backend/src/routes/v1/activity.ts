import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  actorFromRequest,
  listActivity,
  listEventDefinitions,
  logActivity,
} from '../../services/activityService.js';
import { authMiddleware, optionalAuthMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';

const router = Router();

const MAX_PATH_LENGTH = 300;

/**
 * Page views reported by the frontend router. Open to guests (public pages
 * are tracked too); a valid token attributes the view to the user. Responds
 * immediately — the insert happens in the background.
 *
 * Only the pathname is stored. Query strings are stripped because some pages
 * (account setup, password reset) carry one-time tokens there.
 */
router.post('/page-view', optionalAuthMiddleware, (req: Request, res: Response) => {
  const raw = (req.body as { path?: unknown } | undefined)?.path;
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.length > MAX_PATH_LENGTH) {
    res.status(400).json({ error: { message: 'path must be an absolute path' } });
    return;
  }
  const path = raw.split(/[?#]/)[0]!;
  logActivity('page.view', { actor: actorFromRequest(req), metadata: { path }, request: req });
  res.status(204).end();
});

// --- Admin feed ---

router.get('/events', authMiddleware, requireRole('admin'), (_req: Request, res: Response) => {
  res.json({ events: listEventDefinitions() });
});

function parseDate(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function parseNumber(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function parseString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

router.get('/', authMiddleware, requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await listActivity({
      offset: parseNumber(req.query.offset),
      limit: parseNumber(req.query.limit),
      event: parseString(req.query.event),
      category: parseString(req.query.category),
      actorKind: parseString(req.query.actorKind),
      actorId: parseString(req.query.actorId),
      from: parseDate(req.query.from),
      to: parseDate(req.query.to),
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
