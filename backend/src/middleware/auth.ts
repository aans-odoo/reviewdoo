import type { Request, Response, NextFunction } from 'express';
import { guestWriteError } from './guestAccess.js';
import { verifyToken } from '../services/authService.js';
import { UnauthorizedError } from '../utils/errors.js';

export async function authMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;

  if (!header || !header.startsWith('Bearer ')) {
    next(new UnauthorizedError('Missing or invalid authorization header'));
    return;
  }

  const token = header.slice(7);

  try {
    const user = await verifyToken(token);
    req.user = user;
    next(guestWriteError(req));
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      next(err);
    } else {
      next(new UnauthorizedError('Invalid or expired token'));
    }
  }
}

/**
 * Like {@link authMiddleware}, but never rejects: a valid Bearer token sets
 * `req.user`, anything else (missing, invalid, expired) leaves the request
 * anonymous. Used by endpoints that accept both users and visitors.
 */
export async function optionalAuthMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    try {
      req.user = await verifyToken(header.slice(7));
    } catch {
      // Treat as a visitor.
    }
  }
  next();
}
