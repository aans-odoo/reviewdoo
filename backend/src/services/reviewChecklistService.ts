import { PrismaClient, Prisma } from '@prisma/client';
import { EMBEDDING_MODEL } from '../config/embedding.js';
import { embedQuery } from './embeddingService.js';
import { requestRun } from './indexer.js';
import { compareVersions, validateVersionRange } from '../utils/checklistVersions.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';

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
  minVersion?: string | null;
  maxVersion?: string | null;
  references?: Array<{ url: string; description?: string }>;
}

interface UpdateReviewChecklistInput {
  description?: string;
  severity?: string;
  scope?: string;
  category?: string | null;
  languages?: string[];
  filePatterns?: string[];
  minVersion?: string | null;
  maxVersion?: string | null;
}

interface ListParams {
  page?: number;
  pageSize?: number;
  /** 0-indexed start offset. When provided (with `limit`), takes precedence over page/pageSize. */
  offset?: number;
  /** Number of rows to return. Pairs with `offset` for arbitrary windows. */
  limit?: number;
  language?: string;
  scope?: string;
  languages?: string[];
  filePatterns?: string[];
  version?: string;
  category?: string;
  severity?: string;
  fileType?: string;
  search?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

/** Columns the list endpoint is allowed to sort by, mapped to a Prisma orderBy. */
const SORTABLE_COLUMNS: Record<string, (dir: 'asc' | 'desc') => Prisma.ReviewChecklistOrderByWithRelationInput> = {
  severity: (dir) => ({ severity: dir }),
  // Category is a relation; order by its name. Nulls are placed last so the
  // "—" rows don't crowd the top on an ascending sort.
  category: (dir) => ({ category: { name: dir } }),
};

interface SemanticSearchParams {
  limit?: number;
  excludeId?: string;
  /** Id of the user running the search; recorded as the key's last user. */
  usedById?: string | null;
}

/**
 * Saving never waits on AI (Req 8.1): the checklist is persisted with no Gemini
 * call, and the Indexer embeds it in the background after commit (8.2).
 */
export async function create(input: CreateReviewChecklistInput, userId: string) {
  const versionError = validateVersionRange(input);
  if (versionError) throw new ValidationError(versionError);
  const reviewChecklist = await prisma.reviewChecklist.create({
    data: {
      description: input.description,
      severity: input.severity as any,
      scope: input.scope as any,
      category: categoryWrite(input.category),
      languages: input.languages,
      filePatterns: input.filePatterns,
      minVersion: input.minVersion,
      maxVersion: input.maxVersion,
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
  if (input.minVersion !== undefined) data.minVersion = input.minVersion;
  if (input.maxVersion !== undefined) data.maxVersion = input.maxVersion;

  const { updated, descriptionChanged } = await prisma.$transaction(async (tx) => {
    const existing = await tx.reviewChecklist.findUnique({
      where: { id },
      select: { description: true, minVersion: true, maxVersion: true },
    });
    if (!existing) {
      throw new NotFoundError('Review checklist not found');
    }

    const versionError = validateVersionRange({
      minVersion: input.minVersion === undefined ? existing.minVersion : input.minVersion,
      maxVersion: input.maxVersion === undefined ? existing.maxVersion : input.maxVersion,
    });
    if (versionError) throw new ValidationError(versionError);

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

// Upper bound on how many rows a single list request may return. Keeps an
// arbitrarily large manual range (e.g. "1-100000") from pulling the whole
// table in one shot.
const MAX_LIST_LIMIT = 1000;

export async function list(params: ListParams) {
  // Range mode: an explicit offset/limit window takes precedence over the
  // page/pageSize model. We still return page/pageSize/totalPages below so
  // existing callers keep working.
  const rangeMode = params.offset != null || params.limit != null;

  const pageSize = params.pageSize ?? 20;
  let skip: number;
  let take: number;

  if (rangeMode) {
    const rawOffset = Math.trunc(params.offset ?? 0);
    const rawLimit = Math.trunc(params.limit ?? pageSize);
    skip = Math.max(0, rawOffset);
    take = Math.min(Math.max(1, rawLimit), MAX_LIST_LIMIT);
  } else {
    const page = params.page ?? 1;
    skip = (page - 1) * pageSize;
    take = pageSize;
  }

  const where: Prisma.ReviewChecklistWhereInput = {};

  if (params.language) {
    where.languages = { has: params.language };
  }

  if (params.scope) where.scope = params.scope as Prisma.ReviewChecklistWhereInput['scope'];
  if (params.languages?.length) where.languages = { hasSome: params.languages };
  if (params.filePatterns?.length) where.filePatterns = { hasSome: params.filePatterns };
  if (params.version) {
    // Versions are strings, so lexical comparisons would misorder 9.0/19.0
    // and SaaS releases. Compare distinct bounds numerically before pagination.
    const bounds = await prisma.reviewChecklist.findMany({
      select: { minVersion: true, maxVersion: true },
      distinct: ['minVersion', 'maxVersion'],
    });
    where.AND = [
      { OR: [{ minVersion: null }, { minVersion: { in: [...new Set(bounds.flatMap(row => row.minVersion && compareVersions(row.minVersion, params.version!) <= 0 ? [row.minVersion] : []))] } }] },
      { OR: [{ maxVersion: null }, { maxVersion: { in: [...new Set(bounds.flatMap(row => row.maxVersion && compareVersions(row.maxVersion, params.version!) >= 0 ? [row.maxVersion] : []))] } }] },
    ];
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

  // Default ordering is newest-first; a valid sortBy switches to that column.
  const sortDir: 'asc' | 'desc' = params.sortOrder === 'asc' ? 'asc' : 'desc';
  const sortBuilder = params.sortBy ? SORTABLE_COLUMNS[params.sortBy] : undefined;
  const orderBy: Prisma.ReviewChecklistOrderByWithRelationInput = sortBuilder
    ? sortBuilder(sortDir)
    : { createdAt: 'desc' };

  const [items, total] = await Promise.all([
    prisma.reviewChecklist.findMany({
      where,
      skip,
      take,
      orderBy,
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
      minVersion: item.minVersion,
      maxVersion: item.maxVersion,
      referenceCount: item._count.references,
      createdBy: item.createdBy,
      updatedBy: item.updatedBy,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    })),
    total,
    // Effective window actually used for the query. Lets range-mode callers
    // render "showing X–Y of Z" without re-deriving it.
    offset: skip,
    limit: take,
    // Page-model fields, kept for backward compatibility. In range mode they
    // describe the window as if it were a page of size `take`.
    page: take > 0 ? Math.floor(skip / take) + 1 : 1,
    pageSize: take,
    totalPages: Math.ceil(total / take),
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

  const vector = await embedQuery(query, params.usedById ? { id: params.usedById } : 'guest');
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
      scope: string;
      category: string | null;
      languages: string[];
      filePatterns: string[];
      minVersion?: string | null;
      maxVersion?: string | null;
      similarity: number;
    }>
  >(
    `SELECT rc.id, rc.description, rc.severity, rc.scope, cat.name as category, rc.languages, rc."filePatterns", rc."minVersion", rc."maxVersion",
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
    scope: r.scope,
    category: r.category,
    languages: r.languages,
    filePatterns: r.filePatterns,
    minVersion: r.minVersion,
    maxVersion: r.maxVersion,
    similarityScore: Number(r.similarity),
  }));
}

// --- Export/Import operations ---

/**
 * Export file format version. v3 drops pre-computed embeddings: imported
 * checklists are re-embedded by the Indexer. Any `embedding`/`embeddingModel`
 * fields in older (v1/v2) files are ignored on import.
 */
export const EXPORT_FORMAT_VERSION = 3;

interface ExportedReviewChecklist {
  description: string;
  severity: string;
  scope?: string;
  category: string | null;
  languages: string[];
  filePatterns: string[];
  minVersion?: string | null;
  maxVersion?: string | null;
  references: Array<{ url: string; description?: string | null }>;
}

/** Import items are untrusted, so the supplied vector and model are checked before use. */
export interface ImportedReviewChecklist {
  description: string;
  severity: string;
  scope?: string;
  category?: string | null;
  languages: string[];
  filePatterns: string[];
  minVersion?: string | null;
  maxVersion?: string | null;
  references?: Array<{ url: string; description?: string | null }>;
}

export async function exportReviewChecklists(): Promise<ExportedReviewChecklist[]> {
  const checklists = await prisma.reviewChecklist.findMany({
    include: { references: true, category: true },
    orderBy: { createdAt: 'asc' },
  });

  // Embeddings are not exported: the Indexer re-embeds every item on import.
  return checklists.map((c) => ({
    description: c.description,
    severity: c.severity,
    scope: c.scope,
    category: c.category?.name ?? null,
    languages: c.languages,
    filePatterns: c.filePatterns,
    minVersion: c.minVersion,
    maxVersion: c.maxVersion,
    references: c.references.map((r) => ({ url: r.url, description: r.description })),
  }));
}

/**
 * Imports checklists with no Gemini call. Each item is created in its own
 * transaction; the Indexer embeds every imported item in the background after
 * the loop. Any embedding fields in older export files are ignored.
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
      const versionError = validateVersionRange(item);
      if (versionError) throw new ValidationError(versionError);
      await prisma.$transaction(async (tx) => {
        const checklist = await tx.reviewChecklist.create({
          data: {
            description: item.description,
            severity: item.severity as any,
            scope: (item.scope ?? 'code') as any,
            category: categoryWrite(item.category),
            languages: item.languages ?? [],
            filePatterns: item.filePatterns ?? [],
            minVersion: item.minVersion,
            maxVersion: item.maxVersion,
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
        return checklist;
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
