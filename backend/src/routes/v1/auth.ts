import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { loginAsGuest, login, logout, setupAccount, resetPassword, validateInviteToken, requestPasswordResetByEmail, updateProfile } from '../../services/authService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validation.js';
import { AppError } from '../../utils/errors.js';
import { clip, VISITOR_ACTOR, logActivity, userActor } from '../../services/activityService.js';
import type { LoginRequest, AccountSetupRequest, PasswordResetRequest } from '../../types/api.js';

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

function validateResetPasswordBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b || typeof b.resetToken !== 'string' || !b.resetToken.trim()) return 'resetToken is required';
  if (typeof b.password !== 'string' || !b.password) return 'password is required';
  return null;
}

router.post('/login', validateBody(validateLoginBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email, password } = req.body as LoginRequest;
    let result: Awaited<ReturnType<typeof login>>;
    try {
      result = await login(email, password);
    } catch (err) {
      if (err instanceof AppError) {
        logActivity('auth.login_failed', {
          actor: VISITOR_ACTOR,
          metadata: { email: clip(email.trim().toLowerCase(), 254), reason: err.message },
          request: req,
        });
      }
      throw err;
    }
    logActivity('auth.login', { actor: userActor(result.user), metadata: {}, request: req });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/guest', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await loginAsGuest();
    logActivity('auth.login', { actor: userActor(result.user), metadata: {}, request: req });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/logout', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = req.headers.authorization!.slice(7);
    await logout(token);
    logActivity('auth.logout', { actor: userActor(req.user!), metadata: {}, request: req });
    res.json({ message: 'Logged out successfully' });
  } catch (err) {
    next(err);
  }
});

router.get('/setup/validate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token } = req.query as { token?: string };
    if (!token) {
      res.status(400).json({ valid: false, reason: 'Token is required' });
      return;
    }
    await validateInviteToken(token);
    res.json({ valid: true });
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

router.patch('/profile', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, avatarUrl } = req.body as { name?: string; avatarUrl?: string };
    const user = await updateProfile(req.user!.id, { name, avatarUrl });
    res.json({ user });
  } catch (err) {
    next(err);
  }
});

router.post('/reset-password', validateBody(validateResetPasswordBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { resetToken, password } = req.body as PasswordResetRequest;
    const result = await resetPassword(resetToken, password);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

function validateForgotPasswordBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b || typeof b.email !== 'string' || !b.email.trim()) return 'email is required';
  return null;
}

router.post('/forgot-password', validateBody(validateForgotPasswordBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email } = req.body as { email: string };
    await requestPasswordResetByEmail(email);
    res.json({ message: 'If an account exists with that email, a password reset link has been sent.' });
  } catch (err) {
    next(err);
  }
});

export default router;
