import { EMBEDDING_MODEL } from '../config/embedding.js';
import { AIProviderError } from '../utils/errors.js';

/**
 * Thin HTTP client for the Gemini embedContent endpoint.
 *
 * Security notes (Req 11.1, 11.5):
 * - The API key is sent only in the `x-goog-api-key` header, never in the URL.
 * - Response bodies are read only to classify failures and are then discarded.
 *   Error messages carry the category and HTTP status only: never the body,
 *   the URL, or the key.
 */

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const REQUEST_TIMEOUT_MS = 10_000;

export type GeminiErrorCategory =
  | 'rate_limited'
  | 'key_rejected'
  | 'upstream_unavailable'
  | 'network'
  | 'unexpected_response';

/** 502 / AI_PROVIDER_ERROR, with a category the key rotation acts on. */
export class GeminiError extends AIProviderError {
  constructor(
    readonly category: GeminiErrorCategory,
    readonly httpStatus?: number,
    readonly retryAfterMs?: number,
  ) {
    super(`Gemini request failed: ${category}${httpStatus ? ` (HTTP ${httpStatus})` : ''}`);
  }
}

/**
 * Parse a `Retry-After` header into milliseconds. The header is either a
 * delay in whole seconds (`"30"`) or an HTTP date. Returns `undefined` when the
 * header is absent or unparseable.
 */
export function parseRetryAfterMs(headers: Headers): number | undefined {
  const raw = headers.get('retry-after');
  if (!raw) return undefined;

  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }

  const dateMs = new Date(raw).getTime();
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }

  return undefined;
}

/**
 * Extract a retry delay (ms) from a Gemini 429 response body. Gemini returns
 * the hint inside the JSON error payload as `RetryInfo.retryDelay` (`"6s"`,
 * `"35.6s"`) or in the message text (`"Please retry in 6.13s"`). Returns
 * `undefined` when no hint is found. Never throws.
 */
export function parseRetryDelayFromBody(body: string): number | undefined {
  if (!body) return undefined;

  // 1) Structured google.rpc.RetryInfo: { "retryDelay": "6s" } / "35.6s".
  const structured = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  if (structured) {
    return Math.round(parseFloat(structured[1]) * 1000);
  }

  // 2) Human-readable fallback: "Please retry in 6.130595271s".
  const prose = body.match(/retry in\s+(\d+(?:\.\d+)?)\s*s/i);
  if (prose) {
    return Math.round(parseFloat(prose[1]) * 1000);
  }

  return undefined;
}

/** True when a Gemini 400 body reports `reason: "API_KEY_INVALID"`. */
function isApiKeyInvalid(body: string): boolean {
  try {
    const parsed = JSON.parse(body) as { error?: { details?: Array<{ reason?: unknown }> } };
    const details = parsed?.error?.details;
    if (Array.isArray(details) && details.some((d) => d?.reason === 'API_KEY_INVALID')) {
      return true;
    }
  } catch {
    // Not JSON: fall through to the textual check.
  }
  return /"reason"\s*:\s*"API_KEY_INVALID"/.test(body);
}

/**
 * POST `body` to `{EMBEDDING_MODEL}:embedContent` using `apiKey`.
 * Returns the raw `embedding.values` (validated by embeddingService).
 * Throws `GeminiError` with a category on any failure.
 */
export async function embedContent(apiKey: string, body: object): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${BASE}/${EMBEDDING_MODEL}:embedContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    // Connection failure, DNS error, timeout, or abort. Drop the cause: it may
    // include the request URL or other request details.
    throw new GeminiError('network');
  }

  const status = response.status;
  let text: string;
  try {
    text = await response.text();
  } catch {
    // Stream broke or the timeout fired while reading the body.
    throw new GeminiError('network', status);
  }

  if (!response.ok) {
    if (status === 429) {
      const retryAfterMs = parseRetryAfterMs(response.headers) ?? parseRetryDelayFromBody(text);
      throw new GeminiError('rate_limited', status, retryAfterMs);
    }
    if (status === 401 || status === 403) {
      throw new GeminiError('key_rejected', status);
    }
    if (status === 400 && isApiKeyInvalid(text)) {
      throw new GeminiError('key_rejected', status);
    }
    if (status >= 500 && status <= 599) {
      throw new GeminiError('upstream_unavailable', status);
    }
    throw new GeminiError('unexpected_response', status);
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new GeminiError('unexpected_response', status);
  }

  // The body text goes out of scope here; only the vector is returned.
  return (json as { embedding?: { values?: unknown } } | null)?.embedding?.values;
}
