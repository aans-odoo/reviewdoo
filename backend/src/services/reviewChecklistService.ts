import { PrismaClient, Prisma } from '@prisma/client';
import { EMBEDDING_MODEL } from '../config/embedding.js';
import { embedQuery, isValidVector, writeChecklistEmbedding } from './embeddingService.js';
import { requestRun } from './indexer.js';
import { NotFoundError } from '../utils/errors.js';

const prisma = new PrismaClient();

const CHECKLIST_INCLUDE = {
  category: true,
  references: true,
  createdBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
  updatedBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
} satisfies Prisma.ReviewChecklistInclude;

/**
 * Builds the nested write for the category relation from a category name.
 * `connectOrCreate` keeps a checklist's category and the Category table in
 * sync even if a brand-new name arrives (e.g. via import). Returns undefined
 * when no category is supplied.
 */
function categoryWrite(name: string | null | undefined) {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n) return undefined;
  return { connectOrCreate: { where: { name: n }, create: { name: n } } };
}

/** Flattens the category relation down to its name so the API stays name-based. */
function serialize<T extends { category?: { name: string } | null }>(item: T) {
  const { category, categoryId: _categoryId, ...rest } = item as T & {
    category?: { name: string } | null;
    categoryId?: string | null;
  };
  return { ...rest, category: category?.name ?? null };
}

interface CreateReviewChecklistInput {
  description: string;
  severity: string;
  scope: string;
  category?: string | null;
  languages: string[];
  filePatterns: string[];
  references?: Array<{ url: string; description?: string }>;
}

interface UpdateReviewChecklistInput {
  description?: string;
  severity?: string;
  scope?: string;
  category?: string | null;
  languages?: string[];
  filePatterns?: string[];
}

interface ListParams {
  page?: number;
  pageSize?: number;
  language?: string;
  category?: string;
  severity?: string;
  fileType?: string;
  search?: string;
}

interface SemanticSearchParams {
  limit?: number;
  excludeId?: string;
}

/**
 * Saving never waits on AI (Req 8.1): the checklist is persisted with no Gemini
 * call, and the Indexer embeds it in the background after commit (8.2).
 */
export async function create(input: CreateReviewChecklistInput, userId: string) {
  const reviewChecklist = await prisma.reviewChecklist.create({
    data: {
      description: input.description,
      severity: input.severity as any,
      scope: input.scope as any,
      category: categoryWrite(input.category),
      languages: input.languages,
      filePatterns: input.filePatterns,
      createdBy: { connect: { id: userId } },
      references: input.references?.length
        ? {
            create: input.references.map((ref) => ({
              url: ref.url,
              description: ref.description,
            })),
          }
        : undefined,
    },
    include: CHECKLIST_INCLUDE,
  });

  requestRun('checklist-saved');

  return serialize(reviewChecklist);
}

/**
 * Updates the row and, only when the description changed, deletes its
 * embedding in the same transaction (Req 8.3); an unchanged description keeps
 * the embedding as it was (8.4). No Gemini call; the Indexer re-embeds after
 * commit (8.1, 8.2).
 */
export async function update(id: string, input: UpdateReviewChecklistInput, userId: string) {
  const data: Prisma.ReviewChecklistUpdateInput = { updatedBy: { connect: { id: userId } } };

  if (input.description !== undefined) data.description = input.description;
  if (input.severity !== undefined) data.severity = input.severity as any;
  if (input.scope !== undefined) data.scope = input.scope as any;
  if (input.category !== undefined) {
    data.category = categoryWrite(input.category) ?? { disconnect: true };
  }
  if (input.languages !== undefined) data.languages = input.languages;
  if (input.filePatterns !== undefined) data.filePatterns = input.filePatterns;

  const { updated, descriptionChanged } = await prisma.$transaction(async (tx) => {
    const existing = await tx.reviewChecklist.findUnique({
      where: { id },
      select: { description: true },
    });
    if (!existing) {
      throw new NotFoundError('Review checklist not found');
    }

    const changed =
      input.description !== undefined && input.description !== existing.description;

    const row = await tx.reviewChecklist.update({
      where: { id },
      data,
      include: CHECKLIST_INCLUDE,
    });

    if (changed) {
      await tx.$executeRaw`DELETE FROM "ReviewChecklistEmbedding" WHERE "reviewChecklistId" = ${id}`;
    }

    return { updated: row, descriptionChanged: changed };
  });

  // Trigger only after commit, so the Indexer sees the missing embedding.
  if (descriptionChanged) requestRun('checklist-saved');

  return serialize(updated);
}

export async function deleteItem(id: string) {
  const existing = await prisma.reviewChecklist.findUnique({ where: { id } });
  if (!existing) {
    throw new NotFoundError('Review checklist not found');
  }

  await prisma.reviewChecklist.delete({ where: { id } });
}

export async function getById(id: string) {
  const item = await prisma.reviewChecklist.findUnique({
    where: { id },
    include: CHECKLIST_INCLUDE,
  });

  if (!item) {
    throw new NotFoundError('Review checklist not found');
  }

  return serialize(item);
}

export async function list(params: ListParams) {
  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 20;
  const skip = (page - 1) * pageSize;

  const where: Prisma.ReviewChecklistWhereInput = {};

  if (params.language) {
    where.languages = { has: params.language };
  }

  if (params.category) {
    where.category = { name: params.category };
  }

  if (params.severity) {
    where.severity = params.severity as any;
  }

  if (params.fileType) {
    where.filePatterns = { has: params.fileType };
  }

  if (params.search) {
    where.description = { contains: params.search, mode: 'insensitive' };
  }

  const [items, total] = await Promise.all([
    prisma.reviewChecklist.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: { createdAt: 'desc' },
      include: {
        category: true,
        _count: { select: { references: true } },
        createdBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
        updatedBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
      },
    }),
    prisma.reviewChecklist.count({ where }),
  ]);

  return {
    items: items.map((item) => ({
      id: item.id,
      description: item.description,
      severity: item.severity,
      scope: item.scope,
      category: item.category?.name ?? null,
      languages: item.languages,
      filePatterns: item.filePatterns,
      referenceCount: item._count.references,
      createdBy: item.createdBy,
      updatedBy: item.updatedBy,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    })),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  };
}

export async function addReference(
  reviewChecklistId: string,
  input: { url: string; description?: string }
) {
  const item = await prisma.reviewChecklist.findUnique({ where: { id: reviewChecklistId } });
  if (!item) {
    throw new NotFoundError('Review checklist not found');
  }

  return prisma.reference.create({
    data: {
      url: input.url,
      description: input.description,
      reviewChecklistId,
    },
  });
}

export async function removeReference(referenceId: string) {
  const ref = await prisma.reference.findUnique({ where: { id: referenceId } });
  if (!ref) {
    throw new NotFoundError('Reference not found');
  }

  await prisma.reference.delete({ where: { id: referenceId } });
}

/**
 * Ranks checklists by similarity to `query`, comparing only against
 * Current_Embeddings (Req 7.10, 10.7). The Query_Embedding comes from the team
 * Key_Pool, independent of the caller. With no Active key, `embedQuery` throws
 * `AINotConfiguredError` (503 "No Gemini key available") before any Gemini
 * request is sent (10.3); it propagates unchanged.
 */
export async function semanticSearch(query: string, params: SemanticSearchParams = {}) {
  const limit = params.limit ?? 10;

  const vector = await embedQuery(query);
  const vectorStr = `[${vector.join(',')}]`;

  const queryParams: unknown[] = [vectorStr, EMBEDDING_MODEL];
  let whereClause = 'WHERE e.model = $2';
  if (params.excludeId) {
    queryParams.push(params.excludeId);
    whereClause += ` AND rc.id <> $${queryParams.length}`;
  }
  queryParams.push(limit);
  const limitIdx = queryParams.length;

  const results = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      description: string;
      severity: string;
      category: string | null;
      languages: string[];
      filePatterns: string[];
      similarity: number;
    }>
  >(
    `SELECT rc.id, rc.description, rc.severity, cat.name as category, rc.languages, rc."filePatterns",
            1 - (e.vector <=> $1::vector(768)) as similarity
     FROM "ReviewChecklistEmbedding" e
     JOIN "ReviewChecklist" rc ON rc.id = e."reviewChecklistId"
     LEFT JOIN "Category" cat ON cat.id = rc."categoryId"
     ${whereClause}
     ORDER BY e.vector <=> $1::vector(768)
     LIMIT $${limitIdx}`,
    ...queryParams
  );

  return results.map((r) => ({
    id: r.id,
    description: r.description,
    severity: r.severity,
    category: r.category,
    languages: r.languages,
    filePatterns: r.filePatterns,
    similarityScore: Number(r.similarity),
  }));
}

// --- Export/Import operations ---

/** Export file format version. v2 adds `embeddingModel`; v1 vectors carry no model and are ignored on import. */
export const EXPORT_FORMAT_VERSION = 2;

interface ExportedReviewChecklist {
  description: string;
  severity: string;
  scope?: string;
  category: string | null;
  languages: string[];
  filePatterns: string[];
  references: Array<{ url: string; description?: string | null }>;
  /** Pre-computed vector; present only for Current_Embeddings. */
  embedding?: number[];
  /** Model that produced `embedding`; present only when `embedding` is. */
  embeddingModel?: string;
}

/** Import items are untrusted, so the supplied vector and model are checked before use. */
export interface ImportedReviewChecklist {
  description: string;
  severity: string;
  scope?: string;
  category?: string | null;
  languages: string[];
  filePatterns: string[];
  references?: Array<{ url: string; description?: string | null }>;
  embedding?: unknown;
  embeddingModel?: unknown;
}

export async function exportReviewChecklists(): Promise<ExportedReviewChecklist[]> {
  const checklists = await prisma.reviewChecklist.findMany({
    include: { references: true, category: true },
    orderBy: { createdAt: 'asc' },
  });

  // Only Current_Embeddings are exported; stale vectors would be ignored on import anyway.
  const embeddings = await prisma.$queryRaw<Array<{ reviewChecklistId: string; vector: string }>>`
    SELECT "reviewChecklistId", vector::text AS vector
    FROM "ReviewChecklistEmbedding"
    WHERE model = ${EMBEDDING_MODEL}`;

  const embeddingMap = new Map<string, number[]>();
  for (const row of embeddings) {
    // vector::text returns "[0.1,0.2,...]"
    const nums = row.vector
      .replace(/^\[/, '')
      .replace(/\]$/, '')
      .split(',')
      .map(Number);
    if (isValidVector(nums)) embeddingMap.set(row.reviewChecklistId, nums);
  }

  return checklists.map((c) => {
    const embedding = embeddingMap.get(c.id);
    return {
      description: c.description,
      severity: c.severity,
      scope: c.scope,
      category: c.category?.name ?? null,
      languages: c.languages,
      filePatterns: c.filePatterns,
      references: c.references.map((r) => ({ url: r.url, description: r.description })),
      ...(embedding ? { embedding, embeddingModel: EMBEDDING_MODEL } : {}),
    };
  });
}

/**
 * Imports checklists with no Gemini call (Req 8.1). Each item is created in its
 * own transaction. A supplied vector is stored in the same transaction only when
 * it is a Valid_Vector from the current Embedding_Model; otherwise it is ignored
 * (7.8) and the Indexer embeds the item after the loop (8.2).
 */
export async function importReviewChecklists(
  data: ImportedReviewChecklist[],
  userId: string,
  options: { skipDuplicates?: boolean } = {}
) {
  const { skipDuplicates = true } = options;

  let imported = 0;
  let skipped = 0;
  const errors: Array<{ index: number; description: string; error: string }> = [];

  for (let i = 0; i < data.length; i++) {
    const item = data[i];

    // Check for duplicate by description if skipDuplicates
    if (skipDuplicates) {
      const existing = await prisma.reviewChecklist.findFirst({
        where: { description: item.description },
      });
      if (existing) {
        skipped++;
        continue;
      }
    }

    try {
      await prisma.$transaction(async (tx) => {
        const checklist = await tx.reviewChecklist.create({
          data: {
            description: item.description,
            severity: item.severity as any,
            scope: (item.scope ?? 'code') as any,
            category: categoryWrite(item.category),
            languages: item.languages ?? [],
            filePatterns: item.filePatterns ?? [],
            createdBy: { connect: { id: userId } },
            references: item.references?.length
              ? {
                  create: item.references.map((ref) => ({
                    url: ref.url,
                    description: ref.description ?? undefined,
                  })),
                }
              : undefined,
          },
        });

        if (item.embeddingModel === EMBEDDING_MODEL && isValidVector(item.embedding)) {
          await writeChecklistEmbedding(tx, checklist.id, item.embedding, EMBEDDING_MODEL);
        }
      });

      imported++;
    } catch (err: any) {
      errors.push({
        index: i,
        description: item.description.substring(0, 80),
        error: err.message ?? 'Unknown error',
      });
    }
  }

  // One trigger after all commits; the Indexer picks up every item without a Current_Embedding.
  if (imported > 0) requestRun('checklist-saved');

  return { imported, skipped, errors, total: data.length };
}
