import type { Request, Response, NextFunction } from 'express';
import { getConfig } from '../config/index.js';
import { UnauthorizedError } from '../utils/errors.js';

export function apiKeyAuthMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const apiKey = extractApiKey(req);

  if (!apiKey) {
    next(new UnauthorizedError('Missing API key'));
    return;
  }

  const configuredKey = getConfig().apiKey;

  if (!configuredKey) {
    next(new UnauthorizedError('API key authentication is not configured'));
    return;
  }

  if (apiKey !== configuredKey) {
    next(new UnauthorizedError('Invalid API key'));
    return;
  }

  next();
}

function extractApiKey(req: Request): string | undefined {
  const xApiKey = req.headers['x-api-key'];
  if (typeof xApiKey === 'string' && xApiKey) {
    return xApiKey;
  }

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7);
  }

  return undefined;
}
