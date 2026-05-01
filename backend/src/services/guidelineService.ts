import { PrismaClient } from '@prisma/client';
import { getActiveProvider } from './aiConfigService.js';
import { ConflictError, NotFoundError, ServiceUnavailableError } from '../utils/errors.js';

const prisma = new PrismaClient();

interface CreateGuidelineInput {
  content: string;
  severity: string;
  tagIds?: string[];
}

interface UpdateGuidelineInput {
  content?: string;
  severity?: string;
  tagIds?: string[];
}

interface SemanticSearchParams {
  limit?: number;
  tagId?: string;
}

const guidelineInclude = {
  tags: true,
  createdBy: { select: { id: true, name: true, email: true } },
  updatedBy: { select: { id: true, name: true, email: true } },
};

export async function listGuidelines(tagId?: string) {
  const where = tagId ? { tags: { some: { id: tagId } } } : {};

  return prisma.guideline.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: guidelineInclude,
  });
}

export async function createGuideline(input: CreateGuidelineInput, userId: string) {
  const provider = await getActiveProvider(userId, 'embedding');
  const vector = await provider.generateEmbedding(input.content);
  const vectorStr = `[${vector.join(',')}]`;

  const guideline = await prisma.guideline.create({
    data: {
      content: input.content,
      severity: input.severity as any,
      createdById: userId,
      tags: input.tagIds?.length
        ? { connect: input.tagIds.map((id) => ({ id })) }
        : undefined,
    },
    include: guidelineInclude,
  });

  await prisma.$executeRawUnsafe(
    `INSERT INTO "GuidelineEmbedding" (id, vector, "guidelineId", "createdAt")
     VALUES (gen_random_uuid(), $1::vector, $2, NOW())`,
    vectorStr,
    guideline.id
  );

  return guideline;
}

export async function updateGuideline(
  id: string,
  input: UpdateGuidelineInput,
  userId: string
) {
  const existing = await prisma.guideline.findUnique({ where: { id } });
  if (!existing) {
    throw new NotFoundError('Guideline not found');
  }

  const data: Record<string, unknown> = { updatedById: userId };

  if (input.content !== undefined) data.content = input.content;
  if (input.severity !== undefined) data.severity = input.severity;

  // Handle tag updates via disconnect/connect
  if (input.tagIds !== undefined) {
    (data as any).tags = {
      set: input.tagIds.map((id) => ({ id })),
    };
  }

  const updated = await prisma.guideline.update({
    where: { id },
    data,
    include: guidelineInclude,
  });

  if (input.content !== undefined && input.content !== existing.content) {
    const provider = await getActiveProvider(userId, 'embedding');
    const vector = await provider.generateEmbedding(input.content);
    const vectorStr = `[${vector.join(',')}]`;

    await prisma.$executeRawUnsafe(
      `DELETE FROM "GuidelineEmbedding" WHERE "guidelineId" = $1`,
      id
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO "GuidelineEmbedding" (id, vector, "guidelineId", "createdAt")
       VALUES (gen_random_uuid(), $1::vector, $2, NOW())`,
      vectorStr,
      id
    );
  }

  return updated;
}

export async function deleteGuideline(id: string) {
  const existing = await prisma.guideline.findUnique({ where: { id } });
  if (!existing) {
    throw new NotFoundError('Guideline not found');
  }

  await prisma.guideline.delete({ where: { id } });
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

  let tagFilter = '';
  const queryParams: unknown[] = [vectorStr];

  if (params.tagId) {
    tagFilter = `JOIN "_GuidelineToTag" gt ON gt."A" = g.id AND gt."B" = $${queryParams.length + 1}`;
    queryParams.push(params.tagId);
  }

  queryParams.push(limit);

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
     ${tagFilter}
     ORDER BY ge.vector <=> $1::vector
     LIMIT $${queryParams.length}`,
    ...queryParams
  );

  // Fetch tags for each result
  const guidelineIds = results.map((r) => r.id);
  const guidelinesWithTags = guidelineIds.length > 0
    ? await prisma.guideline.findMany({
        where: { id: { in: guidelineIds } },
        select: { id: true, tags: { select: { id: true, name: true } } },
      })
    : [];

  const tagMap = new Map(guidelinesWithTags.map((g) => [g.id, g.tags]));

  return results.map((r) => ({
    id: r.id,
    content: r.content,
    severity: r.severity,
    tags: tagMap.get(r.id) ?? [],
    similarityScore: Number(r.similarity),
  }));
}

// --- Tag operations ---

export async function listTags() {
  return prisma.tag.findMany({
    orderBy: { name: 'asc' },
    include: {
      _count: { select: { guidelines: true } },
    },
  });
}

export async function createTag(name: string) {
  const existing = await prisma.tag.findUnique({ where: { name } });
  if (existing) {
    throw new ConflictError(`A tag with the name "${name}" already exists`);
  }

  return prisma.tag.create({
    data: { name },
  });
}

export async function deleteTag(id: string) {
  const existing = await prisma.tag.findUnique({ where: { id } });
  if (!existing) {
    throw new NotFoundError('Tag not found');
  }

  await prisma.tag.delete({ where: { id } });
}
