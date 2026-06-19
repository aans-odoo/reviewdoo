import { AIProvider, ClassifyCommentResult, parseRetryAfterMs } from './aiProvider.js';
import { ExtractedInsight, Severity, Category } from '../types/domain.js';
import { AIProviderError, AIRateLimitError } from '../utils/errors.js';

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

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

export class OpenRouterProvider implements AIProvider {
  private readonly apiKey: string;
  private readonly modelId: string;

  constructor(apiKey: string, modelId: string) {
    this.apiKey = apiKey;
    this.modelId = modelId;
  }

  async generateEmbedding(text: string): Promise<number[]> {
    const url = `${OPENROUTER_BASE_URL}/embeddings`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.modelId,
          input: [text],
        }),
      });
    } catch (err) {
      throw new AIProviderError(
        `OpenRouter embedding request failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (!response.ok) {
      const body = await response.text();
      if (response.status === 429) {
        throw new AIRateLimitError(
          `OpenRouter embedding API rate limited (429): ${body}`,
          parseRetryAfterMs(response.headers),
        );
      }
      throw new AIProviderError(
        `OpenRouter embedding API returned ${response.status}: ${body}`
      );
    }

    const data = await response.json();
    const embedding = data?.data?.[0]?.embedding;

    if (!Array.isArray(embedding) || embedding.length === 0) {
      throw new AIProviderError(
        'OpenRouter embedding response missing embedding values'
      );
    }

    return embedding as number[];
  }

  async extractInsight(comment: string): Promise<ExtractedInsight> {
    const url = `${OPENROUTER_BASE_URL}/chat/completions`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.modelId,
          messages: [
            {
              role: 'user',
              content: EXTRACT_INSIGHT_PROMPT + comment,
            },
          ],
          temperature: 0.2,
          max_tokens: 512,
        }),
      });
    } catch (err) {
      throw new AIProviderError(
        `OpenRouter chat completion request failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (!response.ok) {
      const body = await response.text();
      if (response.status === 429) {
        throw new AIRateLimitError(
          `OpenRouter chat completion API rate limited (429): ${body}`,
          parseRetryAfterMs(response.headers),
        );
      }
      throw new AIProviderError(
        `OpenRouter chat completion API returned ${response.status}: ${body}`
      );
    }

    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content;

    if (typeof text !== 'string') {
      throw new AIProviderError(
        'OpenRouter chat completion response missing message content'
      );
    }

    return parseInsightResponse(text);
  }

  async classifyComment(prompt: string): Promise<ClassifyCommentResult> {
    const url = `${OPENROUTER_BASE_URL}/chat/completions`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.modelId,
          messages: [
            {
              role: 'user',
              content: prompt,
            },
          ],
          temperature: 0,
          max_tokens: 256,
          response_format: { type: 'json_object' },
        }),
      });
    } catch (err) {
      throw new AIProviderError(
        `OpenRouter classify request failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (!response.ok) {
      const body = await response.text();
      if (response.status === 429) {
        throw new AIRateLimitError(
          `OpenRouter classify API rate limited (429): ${body}`,
          parseRetryAfterMs(response.headers),
        );
      }
      throw new AIProviderError(
        `OpenRouter classify API returned ${response.status}: ${body}`
      );
    }

    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content;

    if (typeof text !== 'string') {
      throw new AIProviderError(
        'OpenRouter classify response missing message content'
      );
    }

    return parseClassifyResponse(text);
  }
}

function parseInsightResponse(raw: string): ExtractedInsight {
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new AIProviderError(
      'Failed to extract JSON from OpenRouter response'
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    throw new AIProviderError(
      'Failed to parse JSON from OpenRouter response'
    );
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new AIProviderError('OpenRouter response is not a valid object');
  }

  const obj = parsed as Record<string, unknown>;

  const description = typeof obj.description === 'string' ? obj.description : '';
  if (!description) {
    throw new AIProviderError('OpenRouter response missing "description" field');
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
      'Failed to extract JSON from OpenRouter classify response'
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    throw new AIProviderError(
      'Failed to parse JSON from OpenRouter classify response'
    );
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new AIProviderError('OpenRouter classify response is not a valid object');
  }

  const obj = parsed as Record<string, unknown>;

  if (typeof obj.classification !== 'string' || obj.classification.length === 0) {
    throw new AIProviderError(
      'OpenRouter classify response missing or invalid "classification" field'
    );
  }

  if (
    typeof obj.confidence !== 'number' ||
    !Number.isFinite(obj.confidence) ||
    obj.confidence < 0 ||
    obj.confidence > 1
  ) {
    throw new AIProviderError(
      'OpenRouter classify response missing or invalid "confidence" field (must be a number in [0, 1])'
    );
  }

  if (typeof obj.reason !== 'string') {
    throw new AIProviderError(
      'OpenRouter classify response missing or invalid "reason" field'
    );
  }

  return {
    classification: obj.classification,
    confidence: obj.confidence,
    reason: obj.reason,
  };
}
