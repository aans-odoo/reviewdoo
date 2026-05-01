import type { Request, Response, NextFunction } from 'express';
import { ValidationError } from '../utils/errors.js';

export function validateBody(
  validator: (body: unknown) => string | null,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const error = validator(req.body);
    if (error) {
      next(new ValidationError(error));
      return;
    }
    next();
  };
}
