import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { login, logout, setupAccount } from '../../services/authService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validation.js';
import type { LoginRequest, AccountSetupRequest } from '../../types/api.js';

const router = Router();

function validateLoginBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b || typeof b.email !== 'string' || !b.email.trim()) return 'email is required';
  if (typeof b.password !== 'string' || !b.password) return 'password is required';
  return null;
}

function validateSetupBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b || typeof b.inviteToken !== 'string' || !b.inviteToken.trim()) return 'inviteToken is required';
  if (typeof b.password !== 'string' || !b.password) return 'password is required';
  return null;
}

router.post('/login', validateBody(validateLoginBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email, password } = req.body as LoginRequest;
    const result = await login(email, password);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/logout', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = req.headers.authorization!.slice(7);
    await logout(token);
    res.json({ message: 'Logged out successfully' });
  } catch (err) {
    next(err);
  }
});

router.post('/setup', validateBody(validateSetupBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { inviteToken, password } = req.body as AccountSetupRequest;
    const result = await setupAccount(inviteToken, password);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/me', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ user: req.user });
  } catch (err) {
    next(err);
  }
});

export default router;
