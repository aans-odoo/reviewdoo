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

export class ServiceUnavailableError extends AppError {
  readonly statusCode = 503;
  readonly code = 'SERVICE_UNAVAILABLE';
}

/**
 * Raised when the shared Gemini key pool has no Active key. No Gemini request
 * is sent in this case.
 */
export class AINotConfiguredError extends AppError {
  readonly statusCode = 503;
  readonly code = 'AI_NOT_CONFIGURED';

  constructor(message = 'No Gemini key available', details?: unknown) {
    super(message, details);
  }
}

/**
 * Raised when every untried Active key in the pool is cooling down after a
 * rate limit. Transient: callers may retry once the soonest cooldown ends.
 */
export class AIKeysBusyError extends AppError {
  readonly statusCode = 503;
  readonly code = 'AI_KEYS_BUSY';

  constructor(message = 'All keys are busy, try again shortly', details?: unknown) {
    super(message, details);
  }
}

/**
 * Raised when a Gemini key fails the validation embedding call on add or
 * re-check. `reason` is the user-facing failure reason and is also used as
 * the error message, so the API returns it as `error.message`.
 */
export class KeyValidationError extends AppError {
  readonly statusCode = 422;
  readonly code = 'KEY_VALIDATION_FAILED';
  readonly reason: string;

  constructor(reason: string, details?: unknown) {
    super(reason, details);
    this.reason = reason;
  }
}

/** Raised when embedding input is empty or whitespace-only. No request is sent. */
export class EmptyEmbeddingInputError extends AppError {
  readonly statusCode = 400;
  readonly code = 'EMPTY_EMBEDDING_INPUT';

  constructor(message = 'Embedding input must not be empty', details?: unknown) {
    super(message, details);
  }
}

/**
 * Raised when Gemini returns a vector that is not 768 finite numbers or has a
 * zero L2 norm. Treated as an `unexpected_response`; nothing is stored.
 */
export class InvalidVectorError extends AppError {
  readonly statusCode = 502;
  readonly code = 'INVALID_VECTOR';

  constructor(message = 'Unexpected response from Gemini', details?: unknown) {
    super(message, details);
  }
}
