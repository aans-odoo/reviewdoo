import { PrismaClient, Prisma } from '@prisma/client';
import { getActiveProvider } from './aiConfigService.js';
import { NotFoundError, ServiceUnavailableError, ValidationError } from '../utils/errors.js';
import type { Category } from '../types/domain.js';

const prisma = new PrismaClient();

function mapCategoryToPrisma(category: string): string {
  return category === 'error-handling' ? 'error_handling' : category;
}

interface CreateReviewChecklistInput {
  description: string;
  severity: string;
  category: string;
  languages: string[];
  filePatterns: string[];
  references?: Array<{ url: string; description?: string }>;
}

interface UpdateReviewChecklistInput {
  description?: string;
  severity?: string;
  category?: string;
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

export async function create(input: CreateReviewChecklistInput, userId: string) {
  const provider = await getActiveProvider(userId, 'embedding');
  const vector = await provider.generateEmbedding(input.description);
  const vectorStr = `[${vector.join(',')}]`;

  const reviewChecklist = await prisma.reviewChecklist.create({
    data: {
      description: input.description,
      severity: input.severity as any,
      category: mapCategoryToPrisma(input.category) as any,
      languages: input.languages,
      filePatterns: input.filePatterns,
      createdById: userId,
      references: input.references?.length
        ? {
            create: input.references.map((ref) => ({
              url: ref.url,
              description: ref.description,
            })),
          }
        : undefined,
    },
    include: {
      references: true,
      createdBy: { select: { id: true, name: true, email: true } },
      updatedBy: { select: { id: true, name: true, email: true } },
    },
  });

  await prisma.$executeRawUnsafe(
    `INSERT INTO "ReviewChecklistEmbedding" (id, vector, "reviewChecklistId", "createdAt")
     VALUES (gen_random_uuid(), $1::vector, $2, NOW())`,
    vectorStr,
    reviewChecklist.id
  );

  return reviewChecklist;
}

export async function update(id: string, input: UpdateReviewChecklistInput, userId: string) {
  const existing = await prisma.reviewChecklist.findUnique({ where: { id } });
  if (!existing) {
    throw new NotFoundError('Review checklist not found');
  }

  const data: Record<string, unknown> = { updatedById: userId };

  if (input.description !== undefined) data.description = input.description;
  if (input.severity !== undefined) data.severity = input.severity;
  if (input.category !== undefined) data.category = mapCategoryToPrisma(input.category);
  if (input.languages !== undefined) data.languages = input.languages;
  if (input.filePatterns !== undefined) data.filePatterns = input.filePatterns;

  const updated = await prisma.reviewChecklist.update({
    where: { id },
    data,
    include: {
      references: true,
      createdBy: { select: { id: true, name: true, email: true } },
      updatedBy: { select: { id: true, name: true, email: true } },
    },
  });

  if (input.description !== undefined && input.description !== existing.description) {
    const provider = await getActiveProvider(userId, 'embedding');
    const vector = await provider.generateEmbedding(input.description);
    const vectorStr = `[${vector.join(',')}]`;

    await prisma.$executeRawUnsafe(
      `DELETE FROM "ReviewChecklistEmbedding" WHERE "reviewChecklistId" = $1`,
      id
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO "ReviewChecklistEmbedding" (id, vector, "reviewChecklistId", "createdAt")
       VALUES (gen_random_uuid(), $1::vector, $2, NOW())`,
      vectorStr,
      id
    );
  }

  return updated;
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
    include: {
      references: true,
      createdBy: { select: { id: true, name: true, email: true } },
      updatedBy: { select: { id: true, name: true, email: true } },
    },
  });

  if (!item) {
    throw new NotFoundError('Review checklist not found');
  }

  return item;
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
    where.category = mapCategoryToPrisma(params.category) as any;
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
        _count: { select: { references: true } },
      },
    }),
    prisma.reviewChecklist.count({ where }),
  ]);

  return {
    items: items.map((item) => ({
      id: item.id,
      description: item.description,
      severity: item.severity,
      category: item.category,
      languages: item.languages,
      filePatterns: item.filePatterns,
      referenceCount: item._count.references,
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

export async function semanticSearch(
  query: string,
  userId: string,
  params: SemanticSearchParams = {}
) {
  const limit = params.limit ?? 10;

  let provider;
  try {
    provider = await getActiveProvider(userId, 'embedding');
  } catch (error) {
    if (error instanceof ServiceUnavailableError) {
      throw new ServiceUnavailableError(
        'No embedding AI model configuration found. Please configure an embedding model to use semantic search.'
      );
    }
    throw error;
  }

  const vector = await provider.generateEmbedding(query);
  const vectorStr = `[${vector.join(',')}]`;

  const queryParams: unknown[] = [vectorStr];
  let whereClause = '';
  if (params.excludeId) {
    whereClause = `WHERE rc.id <> $${queryParams.length + 1}`;
    queryParams.push(params.excludeId);
  }
  queryParams.push(limit);
  const limitIdx = queryParams.length;

  const results = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      description: string;
      severity: string;
      category: string;
      languages: string[];
      filePatterns: string[];
      similarity: number;
    }>
  >(
    `SELECT rc.id, rc.description, rc.severity, rc.category, rc.languages, rc."filePatterns",
            1 - (e.vector <=> $1::vector) as similarity
     FROM "ReviewChecklistEmbedding" e
     JOIN "ReviewChecklist" rc ON rc.id = e."reviewChecklistId"
     ${whereClause}
     ORDER BY e.vector <=> $1::vector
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
