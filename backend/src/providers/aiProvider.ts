import { ExtractedInsight } from '../types/domain.js';

export interface ClassifyCommentResult {
  classification: string;
  confidence: number;
  reason: string;
}

export interface AIProvider {
  generateEmbedding(text: string): Promise<number[]>;
  extractInsight(comment: string): Promise<ExtractedInsight>;
  classifyComment(prompt: string): Promise<ClassifyCommentResult>;
}

/**
 * Parse a `Retry-After` header into milliseconds. The header is either a
 * delay in whole seconds (`"30"`) or an HTTP date. Returns `undefined` when the
 * header is absent or unparseable, signalling the caller to fall back to a
 * bounded polling interval.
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
 * Extract a retry delay (ms) from a provider's 429 response *body*. Google's
 * Gemini API returns the wait hint inside the JSON error payload rather than a
 * `Retry-After` header — either as a `RetryInfo.retryDelay` string (`"6s"`,
 * `"35.6s"`) or embedded in the human-readable message (`"Please retry in
 * 6.13s"`). Returns `undefined` when no hint is found.
 *
 * `body` is the raw response text; we parse defensively and never throw.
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
