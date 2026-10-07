import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../utils/errors.js';
import { redactError } from '../utils/redact.js';

export function errorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
      },
      status: err.statusCode,
    });
    return;
  }

  // Never log raw errors: they may carry API key values (Req 11.4).
  console.error('Unhandled error', redactError(err));

  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
    },
    status: 500,
  });
}
