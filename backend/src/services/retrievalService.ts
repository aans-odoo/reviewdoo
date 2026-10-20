import { PrismaClient } from '@prisma/client';
import {
  ValidationError,
  ServiceUnavailableError,
  AINotConfiguredError,
} from '../utils/errors.js';
import { countTokens } from '../utils/tokenCounter.js';
import { embedQuery } from './embeddingService.js';
import { EMBEDDING_MODEL } from '../config/embedding.js';
import type {
  RetrievalRequest,
  RetrievalResponse,
  RankedChecklistItem,
} from '../types/api.js';

const prisma = new PrismaClient();

const DEFAULT_MAX_RESULTS = 20;
const DEFAULT_TOKEN_BUDGET = 4000;

/**
 * Embed the retrieval context through the shared key pool, independent of the
 * caller (Req 10.9). No Active key → 503 "No Gemini key available" (10.3);
 * any other embedding failure → 503 with no checklists (10.6).
 */
async function embedRetrievalContext(text: string): Promise<number[]> {
  try {
    return await embedQuery(text);
  } catch (err) {
    if (err instanceof AINotConfiguredError) {
      throw new ServiceUnavailableError('No Gemini key available');
    }
    throw new ServiceUnavailableError('Semantic retrieval is temporarily unavailable');
  }
}

function buildReviewChecklistText(item: RankedChecklistItem): string {
  const cat = item.category?.trim() ? ` [${item.category}]` : '';
  return `[${item.severity}]${cat} ${item.description}`;
}

export async function retrieve(request: RetrievalRequest): Promise<RetrievalResponse> {
  const diff = request.diff?.trim() ?? '';
  const files = request.files ?? [];

  if (!diff && files.length === 0) {
    throw new ValidationError('Either diff or files must be provided');
  }

  const maxResults = request.maxResults ?? DEFAULT_MAX_RESULTS;
  const tokenBudget = request.tokenBudget ?? DEFAULT_TOKEN_BUDGET;

  const contextText = [diff, ...files].join('\n');
  const contextEmbedding = await embedRetrievalContext(contextText);
  const vectorStr = `[${contextEmbedding.join(',')}]`;

  const rawReviewChecklists = await queryReviewChecklists(vectorStr, maxResults, request.language);

  const totalCandidates = rawReviewChecklists.length;

  const ranked = [...rawReviewChecklists].sort((a, b) => b.similarityScore - a.similarityScore);

  const checklistItems: RankedChecklistItem[] = [];
  let tokenCount = 0;

  for (const item of ranked) {
    const itemTokens = countTokens(buildReviewChecklistText(item));

    if (tokenCount + itemTokens > tokenBudget) {
      break;
    }

    tokenCount += itemTokens;
    checklistItems.push(item);
  }

  return {
    reviewChecklists: checklistItems,
    metadata: {
      totalCandidates,
      returnedCount: checklistItems.length,
      tokenCount,
      modelUsed: EMBEDDING_MODEL,
    },
  };
}

async function queryReviewChecklists(
  vectorStr: string,
  limit: number,
  language?: string
): Promise<RankedChecklistItem[]> {
  let query: string;
  // Only Current_Embeddings (stored with the fixed Embedding_Model) are ranked (10.7).
  const params: unknown[] = [vectorStr, EMBEDDING_MODEL];

  if (language) {
    query = `
      SELECT rc.id, rc.description, rc.severity, cat.name as category, rc.languages,
             rc."filePatterns", rc."minVersion", rc."maxVersion",
             (SELECT COUNT(*)::int FROM "Reference" r WHERE r."reviewChecklistId" = rc.id) as "referenceCount",
             1 - (e.vector <=> $1::vector) as similarity
      FROM "ReviewChecklistEmbedding" e
      JOIN "ReviewChecklist" rc ON rc.id = e."reviewChecklistId"
      LEFT JOIN "Category" cat ON cat.id = rc."categoryId"
      WHERE e.model = $2 AND $3 = ANY(rc.languages)
      ORDER BY e.vector <=> $1::vector
      LIMIT $4`;
    params.push(language, limit);
  } else {
    query = `
      SELECT rc.id, rc.description, rc.severity, cat.name as category, rc.languages,
             rc."filePatterns", rc."minVersion", rc."maxVersion",
             (SELECT COUNT(*)::int FROM "Reference" r WHERE r."reviewChecklistId" = rc.id) as "referenceCount",
             1 - (e.vector <=> $1::vector) as similarity
      FROM "ReviewChecklistEmbedding" e
      JOIN "ReviewChecklist" rc ON rc.id = e."reviewChecklistId"
      LEFT JOIN "Category" cat ON cat.id = rc."categoryId"
      WHERE e.model = $2
      ORDER BY e.vector <=> $1::vector
      LIMIT $3`;
    params.push(limit);
  }

  const results = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      description: string;
      severity: string;
      category: string | null;
      languages: string[];
      filePatterns: string[];
      minVersion?: string | null;
      maxVersion?: string | null;
      referenceCount: number;
      similarity: number;
    }>
  >(query, ...params);

  return results.map((r) => ({
    id: r.id,
    description: r.description,
    severity: r.severity,
    category: r.category,
    languages: r.languages,
    filePatterns: r.filePatterns,
    minVersion: r.minVersion,
    maxVersion: r.maxVersion,
    referenceCount: Number(r.referenceCount),
    similarityScore: Number(r.similarity),
  }));
}
