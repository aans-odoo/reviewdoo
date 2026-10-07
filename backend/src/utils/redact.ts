/**
 * Redaction of secret values (Gemini API keys) from errors before logging.
 *
 * Req 11.4: no Pool_Key value or submitted key value may reach the logs. Any
 * key value found in a logged error, including nested causes, is replaced with
 * a fixed marker.
 */

export const REDACTION_MARKER = '[REDACTED]';

/** Matches Google API keys (e.g. Gemini keys). Global so `replace` hits every occurrence. */
const GOOGLE_API_KEY_PATTERN = /AIza[0-9A-Za-z_\-]{35}/g;

/**
 * Registered secret values with a reference count, so overlapping
 * register/unregister calls for the same value (concurrent requests) stay correct.
 */
const registeredSecrets = new Map<string, number>();

/**
 * Register a plaintext secret so that `redactError` replaces it. Callers should
 * register for the duration of the operation that handles the plaintext and
 * unregister afterwards (e.g. in a `finally`). Returns an unregister function.
 */
export function registerSecret(value: string): () => void {
  if (typeof value !== 'string' || value.length === 0) {
    return () => {};
  }
  registeredSecrets.set(value, (registeredSecrets.get(value) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    unregisterSecret(value);
  };
}

/** Drop one registration of `value`. */
export function unregisterSecret(value: string): void {
  const count = registeredSecrets.get(value);
  if (count === undefined) return;
  if (count <= 1) {
    registeredSecrets.delete(value);
  } else {
    registeredSecrets.set(value, count - 1);
  }
}

/** Replace registered secrets and Google API key patterns in a string. */
export function redactString(input: string): string {
  let out = input;
  // Longest first, so a secret that contains another is replaced whole.
  const secrets = [...registeredSecrets.keys()].sort((a, b) => b.length - a.length);
  for (const secret of secrets) {
    if (out.includes(secret)) {
      out = out.split(secret).join(REDACTION_MARKER);
    }
  }
  return out.replace(GOOGLE_API_KEY_PATTERN, REDACTION_MARKER);
}

function redactValue(value: unknown, seen: WeakMap<object, unknown>): unknown {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') return value;

  const existing = seen.get(value);
  if (existing !== undefined) return existing;

  if (value instanceof Error) return redactErrorObject(value, seen);

  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) copy.push(redactValue(item, seen));
    return copy;
  }

  if (value instanceof Date) return new Date(value.getTime());

  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    copy[key] = redactValue(item, seen);
  }
  return copy;
}

function redactErrorObject(err: Error, seen: WeakMap<object, unknown>): Error {
  // Keep the prototype so the log still shows the error class (e.g. GeminiError),
  // without running any constructor.
  const copy = Object.create(Object.getPrototypeOf(err) as object) as Error;
  seen.set(err, copy);

  // Copy own enumerable fields (code, statusCode, details, ...) redacted.
  for (const [key, item] of Object.entries(err)) {
    (copy as unknown as Record<string, unknown>)[key] = redactValue(item, seen);
  }

  const define = (key: string, val: unknown) =>
    Object.defineProperty(copy, key, {
      value: val,
      writable: true,
      configurable: true,
      enumerable: false,
    });

  define('name', err.name);
  define('message', redactString(String(err.message ?? '')));
  if (typeof err.stack === 'string') define('stack', redactString(err.stack));

  const withExtras = err as Error & { details?: unknown; cause?: unknown };
  if ('details' in withExtras) {
    (copy as Error & { details?: unknown }).details = redactValue(withExtras.details, seen);
  }
  if ('cause' in withExtras) {
    define('cause', redactValue(withExtras.cause, seen));
  }

  return copy;
}

/**
 * Return a deep copy of `err` with `message`, `stack`, `details`, the `cause`
 * chain, and any other nested strings redacted. The input is not modified.
 */
export function redactError(err: unknown): unknown {
  return redactValue(err, new WeakMap());
}
