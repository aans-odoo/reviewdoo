import { PrismaClient } from '@prisma/client';
import { getActiveProvider } from './aiConfigService.js';
import { ValidationError, ServiceUnavailableError } from '../utils/errors.js';
import { countTokens } from '../utils/tokenCounter.js';
import type { AIProvider } from '../providers/aiProvider.js';
import type {
  RetrievalRequest,
  RetrievalResponse,
  RankedChecklistItem,
} from '../types/api.js';

const prisma = new PrismaClient();

const DEFAULT_MAX_RESULTS = 20;
const DEFAULT_TOKEN_BUDGET = 4000;

async function getEmbeddingProvider(userId?: string): Promise<{ provider: AIProvider; modelId: string }> {
  if (userId) {
    const config = await prisma.aIModelConfig.findFirst({
      where: { userId, usageType: 'embedding', isActive: true },
    });

    if (!config) {
      throw new ServiceUnavailableError(
        'No active embedding AI model configuration found. Please configure an embedding model.'
      );
    }

    const provider = await getActiveProvider(userId, 'embedding');
    return { provider, modelId: config.modelId };
  }

  const config = await prisma.aIModelConfig.findFirst({
    where: { usageType: 'embedding', isActive: true },
    orderBy: { createdAt: 'desc' },
  });

  if (!config) {
    throw new ServiceUnavailableError(
      'No active embedding AI model configuration available. Please ensure at least one user has configured an embedding model.'
    );
  }

  const provider = await getActiveProvider(config.userId, 'embedding');
  return { provider, modelId: config.modelId };
}

function buildReviewChecklistText(item: RankedChecklistItem): string {
  const cat = item.category?.trim() ? ` [${item.category}]` : '';
  return `[${item.severity}]${cat} ${item.description}`;
}

export async function retrieve(
  request: RetrievalRequest,
  userId?: string
): Promise<RetrievalResponse> {
  const diff = request.diff?.trim() ?? '';
  const files = request.files ?? [];

  if (!diff && files.length === 0) {
    throw new ValidationError('Either diff or files must be provided');
  }

  const maxResults = request.maxResults ?? DEFAULT_MAX_RESULTS;
  const tokenBudget = request.tokenBudget ?? DEFAULT_TOKEN_BUDGET;

  const { provider, modelId } = await getEmbeddingProvider(userId);

  const contextText = [diff, ...files].filter(Boolean).join('\n');
  const contextEmbedding = await provider.generateEmbedding(contextText);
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
      modelUsed: modelId,
    },
  };
}

async function queryReviewChecklists(
  vectorStr: string,
  limit: number,
  language?: string
): Promise<RankedChecklistItem[]> {
  let query: string;
  const params: unknown[] = [vectorStr];

  if (language) {
    query = `
      SELECT rc.id, rc.description, rc.severity, cat.name as category, rc.languages,
             rc."filePatterns",
             (SELECT COUNT(*)::int FROM "Reference" r WHERE r."reviewChecklistId" = rc.id) as "referenceCount",
             1 - (e.vector <=> $1::vector) as similarity
      FROM "ReviewChecklistEmbedding" e
      JOIN "ReviewChecklist" rc ON rc.id = e."reviewChecklistId"
      LEFT JOIN "Category" cat ON cat.id = rc."categoryId"
      WHERE $2 = ANY(rc.languages)
      ORDER BY e.vector <=> $1::vector
      LIMIT $3`;
    params.push(language, limit);
  } else {
    query = `
      SELECT rc.id, rc.description, rc.severity, cat.name as category, rc.languages,
             rc."filePatterns",
             (SELECT COUNT(*)::int FROM "Reference" r WHERE r."reviewChecklistId" = rc.id) as "referenceCount",
             1 - (e.vector <=> $1::vector) as similarity
      FROM "ReviewChecklistEmbedding" e
      JOIN "ReviewChecklist" rc ON rc.id = e."reviewChecklistId"
      LEFT JOIN "Category" cat ON cat.id = rc."categoryId"
      ORDER BY e.vector <=> $1::vector
      LIMIT $2`;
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
    referenceCount: Number(r.referenceCount),
    similarityScore: Number(r.similarity),
  }));
}
