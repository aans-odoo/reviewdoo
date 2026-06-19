export abstract class AppError extends Error {
  abstract readonly statusCode: number;
  abstract readonly code: string;
  readonly details?: unknown;

  constructor(message: string, details?: unknown) {
    super(message);
    this.name = this.constructor.name;
    this.details = details;
  }
}

export class UnauthorizedError extends AppError {
  readonly statusCode = 401;
  readonly code = 'UNAUTHORIZED';
}

export class ValidationError extends AppError {
  readonly statusCode = 400;
  readonly code = 'VALIDATION_ERROR';
}

export class NotFoundError extends AppError {
  readonly statusCode = 404;
  readonly code = 'NOT_FOUND';
}

export class ForbiddenError extends AppError {
  readonly statusCode = 403;
  readonly code = 'FORBIDDEN';
}

export class ConflictError extends AppError {
  readonly statusCode = 409;
  readonly code = 'CONFLICT';
}

export class AIProviderError extends AppError {
  readonly statusCode = 502;
  readonly code = 'AI_PROVIDER_ERROR';
}

/**
 * Raised when an AI provider responds with HTTP 429 (quota / rate limit
 * exceeded). Unlike a generic `AIProviderError`, this is a *transient,
 * retry-after* condition: the ingestion pipeline propagates it so the
 * historical fetcher can pause-and-resume (mirroring the GitHub
 * `RateLimitError` flow) rather than discarding the comment.
 *
 * `retryAfterMs` carries the provider-supplied wait hint (parsed from the
 * `Retry-After` header) when available; `undefined` means "unknown — caller
 * should fall back to a bounded polling interval".
 */
export class AIRateLimitError extends AppError {
  readonly statusCode = 429;
  readonly code = 'AI_RATE_LIMIT';
  readonly retryAfterMs: number | undefined;

  constructor(message: string, retryAfterMs?: number, details?: unknown) {
    super(message, details);
    this.retryAfterMs = retryAfterMs;
  }
}

export class ServiceUnavailableError extends AppError {
  readonly statusCode = 503;
  readonly code = 'SERVICE_UNAVAILABLE';
}
