import { PrismaClient } from '@prisma/client';
import { getActiveProvider } from './aiConfigService.js';
import { ValidationError, ServiceUnavailableError } from '../utils/errors.js';
import { countTokens } from '../utils/tokenCounter.js';
import type { AIProvider } from '../providers/aiProvider.js';
import type {
  RetrievalRequest,
  RetrievalResponse,
  RankedChecklistItem,
  RankedGuideline,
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

function buildChecklistItemText(item: RankedChecklistItem): string {
  return `[${item.severity}] [${item.category}] ${item.description}`;
}

function buildGuidelineText(guideline: RankedGuideline): string {
  const tagStr = guideline.tags.length > 0 ? ` [${guideline.tags.join(', ')}]` : '';
  return `[${guideline.severity}]${tagStr} ${guideline.content}`;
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

  const [rawChecklistItems, rawGuidelines] = await Promise.all([
    queryChecklistItems(vectorStr, maxResults, request.language),
    queryGuidelines(vectorStr, maxResults),
  ]);

  const totalCandidates = rawChecklistItems.length + rawGuidelines.length;

  const combined: Array<{ type: 'checklist'; item: RankedChecklistItem; score: number } | { type: 'guideline'; item: RankedGuideline; score: number }> = [];

  for (const item of rawChecklistItems) {
    combined.push({ type: 'checklist', item, score: item.similarityScore });
  }
  for (const item of rawGuidelines) {
    combined.push({ type: 'guideline', item, score: item.similarityScore });
  }

  combined.sort((a, b) => b.score - a.score);

  const checklistItems: RankedChecklistItem[] = [];
  const guidelines: RankedGuideline[] = [];
  let tokenCount = 0;

  for (const entry of combined) {
    const text = entry.type === 'checklist'
      ? buildChecklistItemText(entry.item as RankedChecklistItem)
      : buildGuidelineText(entry.item as RankedGuideline);

    const itemTokens = countTokens(text);

    if (tokenCount + itemTokens > tokenBudget) {
      break;
    }

    tokenCount += itemTokens;

    if (entry.type === 'checklist') {
      checklistItems.push(entry.item as RankedChecklistItem);
    } else {
      guidelines.push(entry.item as RankedGuideline);
    }
  }

  return {
    checklistItems,
    guidelines,
    metadata: {
      totalCandidates,
      returnedCount: checklistItems.length + guidelines.length,
      tokenCount,
      modelUsed: modelId,
    },
  };
}

async function queryChecklistItems(
  vectorStr: string,
  limit: number,
  language?: string
): Promise<RankedChecklistItem[]> {
  let query: string;
  const params: unknown[] = [vectorStr];

  if (language) {
    query = `
      SELECT ci.id, ci.description, ci.severity, ci.category, ci.languages,
             ci."filePatterns", ci.source,
             (SELECT COUNT(*)::int FROM "Reference" r WHERE r."checklistItemId" = ci.id) as "referenceCount",
             1 - (e.vector <=> $1::vector) as similarity
      FROM "Embedding" e
      JOIN "ChecklistItem" ci ON ci.id = e."checklistItemId"
      WHERE $2 = ANY(ci.languages)
      ORDER BY e.vector <=> $1::vector
      LIMIT $3`;
    params.push(language, limit);
  } else {
    query = `
      SELECT ci.id, ci.description, ci.severity, ci.category, ci.languages,
             ci."filePatterns", ci.source,
             (SELECT COUNT(*)::int FROM "Reference" r WHERE r."checklistItemId" = ci.id) as "referenceCount",
             1 - (e.vector <=> $1::vector) as similarity
      FROM "Embedding" e
      JOIN "ChecklistItem" ci ON ci.id = e."checklistItemId"
      ORDER BY e.vector <=> $1::vector
      LIMIT $2`;
    params.push(limit);
  }

  const results = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      description: string;
      severity: string;
      category: string;
      languages: string[];
      filePatterns: string[];
      source: string;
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
    source: r.source,
    referenceCount: Number(r.referenceCount),
    similarityScore: Number(r.similarity),
  }));
}

async function queryGuidelines(
  vectorStr: string,
  limit: number
): Promise<RankedGuideline[]> {
  const results = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      content: string;
      severity: string;
      similarity: number;
    }>
  >(
    `SELECT g.id, g.content, g.severity,
            1 - (ge.vector <=> $1::vector) as similarity
     FROM "GuidelineEmbedding" ge
     JOIN "Guideline" g ON g.id = ge."guidelineId"
     ORDER BY ge.vector <=> $1::vector
     LIMIT $2`,
    vectorStr,
    limit
  );

  // Fetch tags for each result
  const guidelineIds = results.map((r) => r.id);
  const guidelinesWithTags = guidelineIds.length > 0
    ? await prisma.guideline.findMany({
        where: { id: { in: guidelineIds } },
        select: { id: true, tags: { select: { name: true } } },
      })
    : [];

  const tagMap = new Map(guidelinesWithTags.map((g) => [g.id, g.tags.map((t) => t.name)]));

  return results.map((r) => ({
    id: r.id,
    content: r.content,
    severity: r.severity,
    tags: tagMap.get(r.id) ?? [],
    similarityScore: Number(r.similarity),
  }));
}
