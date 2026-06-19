import { AIProvider, ClassifyCommentResult, parseRetryAfterMs, parseRetryDelayFromBody } from './aiProvider.js';
import { ExtractedInsight, Severity, Category } from '../types/domain.js';
import { AIProviderError, AIRateLimitError } from '../utils/errors.js';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

const VALID_SEVERITIES: Severity[] = ['critical', 'major', 'minor', 'suggestion'];
const VALID_CATEGORIES: Category[] = [
  'security', 'performance', 'readability', 'architecture',
  'testing', 'error-handling', 'accessibility', 'other',
];

const EXTRACT_INSIGHT_PROMPT = `You are a code review analysis assistant. Analyze the following PR review comment and extract a structured insight.

Return ONLY a valid JSON object with these fields:
- "description": A concise, actionable summary of the review feedback (1-2 sentences)
- "severity": One of "critical", "major", "minor", "suggestion"
- "category": One of "security", "performance", "readability", "architecture", "testing", "error-handling", "accessibility", "other"
- "languages": An array of programming languages this applies to (e.g., ["typescript", "javascript"]). Use empty array if language-agnostic.
- "filePatterns": An array of file glob patterns this applies to (e.g., ["*.ts", "*.tsx"]). Use empty array if not file-specific.

Do not include any text outside the JSON object.

Comment:
`;

export class GeminiProvider implements AIProvider {
  private readonly apiKey: string;
  private readonly modelId: string;

  constructor(apiKey: string, modelId: string) {
    this.apiKey = apiKey;
    this.modelId = modelId;
  }

  async generateEmbedding(text: string): Promise<number[]> {
    const url = `${GEMINI_BASE_URL}/${this.modelId}:embedContent?key=${this.apiKey}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: { parts: [{ text }] },
        }),
      });
    } catch (err) {
      throw new AIProviderError(
        `Gemini embedding request failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (!response.ok) {
      const body = await response.text();
      if (response.status === 429) {
        throw new AIRateLimitError(
          `Gemini embedding API rate limited (429): ${body}`,
          parseRetryAfterMs(response.headers) ?? parseRetryDelayFromBody(body),
        );
      }
      throw new AIProviderError(
        `Gemini embedding API returned ${response.status}: ${body}`
      );
    }

    const data = await response.json();
    const values = data?.embedding?.values;

    if (!Array.isArray(values) || values.length === 0) {
      throw new AIProviderError(
        'Gemini embedding response missing embedding values'
      );
    }

    return values as number[];
  }

  async extractInsight(comment: string): Promise<ExtractedInsight> {
    const url = `${GEMINI_BASE_URL}/${this.modelId}:generateContent?key=${this.apiKey}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [{ text: EXTRACT_INSIGHT_PROMPT + comment }],
            },
          ],
          generationConfig: {
            temperature: 0.2,
            // See classifyComment: Gemini 2.5 thinking models can exhaust a
            // small output-token budget on the internal reasoning pass and
            // return no text. Disable thinking and give the JSON insight room.
            maxOutputTokens: 1024,
            thinkingConfig: { thinkingBudget: 0 },
          },
        }),
      });
    } catch (err) {
      throw new AIProviderError(
        `Gemini content generation request failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (!response.ok) {
      const body = await response.text();
      if (response.status === 429) {
        throw new AIRateLimitError(
          `Gemini content generation API rate limited (429): ${body}`,
          parseRetryAfterMs(response.headers) ?? parseRetryDelayFromBody(body),
        );
      }
      throw new AIProviderError(
        `Gemini content generation API returned ${response.status}: ${body}`
      );
    }

    const data = await response.json();
    const candidate = data?.candidates?.[0];
    const text = candidate?.content?.parts?.[0]?.text;

    if (typeof text !== 'string') {
      const finishReason = candidate?.finishReason;
      throw new AIProviderError(
        finishReason
          ? `Gemini content generation response had no text content (finishReason=${finishReason}). ` +
            'If MAX_TOKENS, raise maxOutputTokens or disable thinking.'
          : 'Gemini content generation response missing text content'
      );
    }

    return parseInsightResponse(text);
  }

  async classifyComment(prompt: string): Promise<ClassifyCommentResult> {
    const url = `${GEMINI_BASE_URL}/${this.modelId}:generateContent?key=${this.apiKey}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [{ text: prompt }],
            },
          ],
          generationConfig: {
            temperature: 0,
            // Gemini 2.5 "thinking" models spend the output-token budget on an
            // internal reasoning pass first. With a low cap the whole budget is
            // consumed by thinking and the API returns a MAX_TOKENS candidate
            // with NO text part ("missing text content"). Disable thinking for
            // this deterministic classification call and give the JSON answer
            // enough room. `thinkingBudget: 0` is ignored by non-thinking
            // models, so this stays safe across model ids.
            maxOutputTokens: 1024,
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingBudget: 0 },
          },
        }),
      });
    } catch (err) {
      throw new AIProviderError(
        `Gemini classify request failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (!response.ok) {
      const body = await response.text();
      if (response.status === 429) {
        throw new AIRateLimitError(
          `Gemini classify API rate limited (429): ${body}`,
          parseRetryAfterMs(response.headers) ?? parseRetryDelayFromBody(body),
        );
      }
      throw new AIProviderError(
        `Gemini classify API returned ${response.status}: ${body}`
      );
    }

    const data = await response.json();
    const candidate = data?.candidates?.[0];
    const text = candidate?.content?.parts?.[0]?.text;

    if (typeof text !== 'string') {
      const finishReason = candidate?.finishReason;
      throw new AIProviderError(
        finishReason
          ? `Gemini classify response had no text content (finishReason=${finishReason}). ` +
            'If MAX_TOKENS, raise maxOutputTokens or disable thinking.'
          : 'Gemini classify response missing text content'
      );
    }

    return parseClassifyResponse(text);
  }
}

function parseInsightResponse(raw: string): ExtractedInsight {
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new AIProviderError(
      'Failed to extract JSON from Gemini response'
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    throw new AIProviderError(
      'Failed to parse JSON from Gemini response'
    );
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new AIProviderError('Gemini response is not a valid object');
  }

  const obj = parsed as Record<string, unknown>;

  const description = typeof obj.description === 'string' ? obj.description : '';
  if (!description) {
    throw new AIProviderError('Gemini response missing "description" field');
  }

  const severity = typeof obj.severity === 'string' ? obj.severity as Severity : 'suggestion';
  const category = typeof obj.category === 'string' ? obj.category as Category : 'other';

  const languages = Array.isArray(obj.languages)
    ? obj.languages.filter((l): l is string => typeof l === 'string')
    : [];

  const filePatterns = Array.isArray(obj.filePatterns)
    ? obj.filePatterns.filter((p): p is string => typeof p === 'string')
    : [];

  return {
    description,
    severity: VALID_SEVERITIES.includes(severity) ? severity : 'suggestion',
    category: VALID_CATEGORIES.includes(category) ? category : 'other',
    languages,
    filePatterns,
  };
}

function parseClassifyResponse(raw: string): ClassifyCommentResult {
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new AIProviderError(
      'Failed to extract JSON from Gemini classify response'
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    throw new AIProviderError(
      'Failed to parse JSON from Gemini classify response'
    );
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new AIProviderError('Gemini classify response is not a valid object');
  }

  const obj = parsed as Record<string, unknown>;

  if (typeof obj.classification !== 'string' || obj.classification.length === 0) {
    throw new AIProviderError(
      'Gemini classify response missing or invalid "classification" field'
    );
  }

  if (
    typeof obj.confidence !== 'number' ||
    !Number.isFinite(obj.confidence) ||
    obj.confidence < 0 ||
    obj.confidence > 1
  ) {
    throw new AIProviderError(
      'Gemini classify response missing or invalid "confidence" field (must be a number in [0, 1])'
    );
  }

  if (typeof obj.reason !== 'string') {
    throw new AIProviderError(
      'Gemini classify response missing or invalid "reason" field'
    );
  }

  return {
    classification: obj.classification,
    confidence: obj.confidence,
    reason: obj.reason,
  };
}
