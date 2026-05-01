import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { getSmtpConfig, upsertSmtpConfig, sendTestEmail } from '../../services/smtpService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validateBody } from '../../middleware/validation.js';
import type { SmtpConfigInput } from '../../types/api.js';

const router = Router();

router.use(authMiddleware);
router.use(requireRole('admin'));

function validateSmtpConfigBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (typeof b.host !== 'string' || !b.host.trim()) return 'host is required';
  if (typeof b.port !== 'number' || !Number.isInteger(b.port) || b.port <= 0) return 'port must be a positive integer';
  if (typeof b.username !== 'string' || !b.username.trim()) return 'username is required';
  if (typeof b.password !== 'string' || !b.password) return 'password is required';
  if (typeof b.fromEmail !== 'string' || !b.fromEmail.trim()) return 'fromEmail is required';
  if (typeof b.fromName !== 'string' || !b.fromName.trim()) return 'fromName is required';
  return null;
}

function validateTestEmailBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b || typeof b.recipientEmail !== 'string' || !b.recipientEmail.trim()) return 'recipientEmail is required';
  return null;
}

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const config = await getSmtpConfig();
    res.json({ config });
  } catch (err) {
    next(err);
  }
});

router.put('/', validateBody(validateSmtpConfigBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = req.body as SmtpConfigInput;
    const config = await upsertSmtpConfig(input);
    res.json({ config });
  } catch (err) {
    next(err);
  }
});

router.post('/test', validateBody(validateTestEmailBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { recipientEmail } = req.body as { recipientEmail: string };
    const result = await sendTestEmail(recipientEmail);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
