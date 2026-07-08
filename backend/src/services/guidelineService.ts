import { PrismaClient } from '@prisma/client';
import { getActiveProvider } from './aiConfigService.js';
import { ConflictError, NotFoundError, ServiceUnavailableError, ValidationError } from '../utils/errors.js';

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
  excludeId?: string;
}

const guidelineInclude = {
  tags: true,
  createdBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
  updatedBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
};

async function validateTagName(name: string): Promise<void> {
  if (!name || !name.trim()) {
    throw new ValidationError('Tag name cannot be empty');
  }
}

async function validateTagUniqueness(name: string, excludeId?: string): Promise<void> {
  const existing = await prisma.tag.findUnique({ where: { name } });
  if (existing && existing.id !== excludeId) {
    throw new ConflictError(`A tag with the name "${name}" already exists`);
  }
}

async function validateTagExists(id: string): Promise<void> {
  const tag = await prisma.tag.findUnique({ where: { id } });
  if (!tag) {
    throw new NotFoundError('Tag not found');
  }
}

async function validateTagIdsExist(tagIds: string[]): Promise<void> {
  if (tagIds.length === 0) return;

  const tags = await prisma.tag.findMany({
    where: { id: { in: tagIds } },
  });

  if (tags.length !== tagIds.length) {
    const foundIds = tags.map(t => t.id);
    const missingIds = tagIds.filter(id => !foundIds.includes(id));
    throw new ValidationError(`Tag(s) not found: ${missingIds.join(', ')}`);
  }
}

export async function listGuidelines(tagId?: string, search?: string) {
  const where: Record<string, unknown> = {};

  if (tagId) {
    where.tags = { some: { id: tagId } };
  }

  if (search && search.trim()) {
    where.content = { contains: search.trim(), mode: 'insensitive' };
  }

  return prisma.guideline.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: guidelineInclude,
  });
}

export async function getGuidelineById(id: string) {
  const guideline = await prisma.guideline.findUnique({
    where: { id },
    include: guidelineInclude,
  });

  if (!guideline) {
    throw new NotFoundError('Guideline not found');
  }

  return guideline;
}

export async function createGuideline(input: CreateGuidelineInput, userId: string) {
  if (input.tagIds && input.tagIds.length > 0) {
    await validateTagIdsExist(input.tagIds);
  }

  const provider = await getActiveProvider(userId, 'embedding');
  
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

  // Generate embedding from content only
  const vector = await provider.generateEmbedding(input.content);
  const vectorStr = `[${vector.join(',')}]`;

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

  if (input.tagIds !== undefined) {
    await validateTagIdsExist(input.tagIds);
  }

  const data: Record<string, unknown> = { updatedById: userId };
  if (input.content !== undefined) data.content = input.content;
  if (input.severity !== undefined) data.severity = input.severity;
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

  // Regenerate embedding only if content changed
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

  // Generate embedding from query (just content)
  const vector = await provider.generateEmbedding(query);
  const vectorStr = `[${vector.join(',')}]`;

  let tagFilter = '';
  const queryParams: unknown[] = [vectorStr];

  if (params.tagId) {
    tagFilter = `JOIN "_GuidelineToTag" gt ON gt."A" = g.id AND gt."B" = $${queryParams.length + 1}`;
    queryParams.push(params.tagId);
  }

  let whereClause = '';
  if (params.excludeId) {
    whereClause = `WHERE g.id <> $${queryParams.length + 1}`;
    queryParams.push(params.excludeId);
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
     ${whereClause}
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

// --- Export/Import operations ---

interface ExportedGuideline {
  content: string;
  severity: string;
  tags: string[]; // tag names
  embedding?: number[]; // pre-computed vector
}

export async function exportGuidelines(): Promise<ExportedGuideline[]> {
  const guidelines = await prisma.guideline.findMany({
    include: { tags: true },
    orderBy: { createdAt: 'asc' },
  });

  // Fetch embeddings as raw vectors
  const embeddings = await prisma.$queryRawUnsafe<
    Array<{ guidelineId: string; vector: string }>
  >(
    `SELECT "guidelineId", vector::text FROM "GuidelineEmbedding"`
  );

  const embeddingMap = new Map<string, number[]>();
  for (const row of embeddings) {
    // vector::text returns "[0.1,0.2,...]"
    const nums = row.vector
      .replace(/^\[/, '')
      .replace(/\]$/, '')
      .split(',')
      .map(Number);
    embeddingMap.set(row.guidelineId, nums);
  }

  return guidelines.map((g) => ({
    content: g.content,
    severity: g.severity,
    tags: g.tags.map((t) => t.name),
    embedding: embeddingMap.get(g.id),
  }));
}

export async function importGuidelines(
  data: ExportedGuideline[],
  userId: string,
  options: { skipDuplicates?: boolean; generateMissingEmbeddings?: boolean } = {}
) {
  const { skipDuplicates = true, generateMissingEmbeddings = true } = options;

  // Only load AI provider if we actually need to generate embeddings
  const needsProvider = generateMissingEmbeddings && data.some((g) => !g.embedding);
  let provider: Awaited<ReturnType<typeof getActiveProvider>> | null = null;
  if (needsProvider) {
    provider = await getActiveProvider(userId, 'embedding');
  }

  // Resolve all unique tag names → ensure they exist
  const allTagNames = [...new Set(data.flatMap((g) => g.tags))];
  const tagMap = new Map<string, string>(); // name → id

  for (const name of allTagNames) {
    let tag = await prisma.tag.findUnique({ where: { name } });
    if (!tag) {
      tag = await prisma.tag.create({ data: { name } });
    }
    tagMap.set(name, tag.id);
  }

  let imported = 0;
  let skipped = 0;
  const errors: Array<{ index: number; content: string; error: string }> = [];

  for (let i = 0; i < data.length; i++) {
    const item = data[i];

    // Check for duplicate by content if skipDuplicates
    if (skipDuplicates) {
      const existing = await prisma.guideline.findFirst({
        where: { content: item.content },
      });
      if (existing) {
        skipped++;
        continue;
      }
    }

    try {
      const tagIds = item.tags.map((name) => tagMap.get(name)!).filter(Boolean);

      const guideline = await prisma.guideline.create({
        data: {
          content: item.content,
          severity: item.severity as any,
          createdById: userId,
          tags: tagIds.length > 0
            ? { connect: tagIds.map((id) => ({ id })) }
            : undefined,
        },
      });

      // Use exported embedding or generate a new one
      let vector = item.embedding;
      if (!vector && generateMissingEmbeddings && provider) {
        vector = await provider.generateEmbedding(item.content);
      }

      if (vector) {
        const vectorStr = `[${vector.join(',')}]`;
        await prisma.$executeRawUnsafe(
          `INSERT INTO "GuidelineEmbedding" (id, vector, "guidelineId", "createdAt")
           VALUES (gen_random_uuid(), $1::vector, $2, NOW())`,
          vectorStr,
          guideline.id
        );
      }

      imported++;
    } catch (err: any) {
      errors.push({
        index: i,
        content: item.content.substring(0, 80),
        error: err.message ?? 'Unknown error',
      });
    }
  }

  return { imported, skipped, errors, total: data.length };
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

export async function updateTag(id: string, name: string) {
  await validateTagName(name);
  await validateTagUniqueness(name, id);
  await validateTagExists(id);

  return prisma.tag.update({
    where: { id },
    data: { name },
  });
}

export async function deleteTag(id: string) {
  await validateTagExists(id);

  await prisma.tag.delete({ where: { id } });
}
