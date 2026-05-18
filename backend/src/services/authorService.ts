import { PrismaClient } from '@prisma/client';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errors.js';
import { startHistoricalIngestion } from '../jobs/historicalIngestion.js';
import type { CreateAuthorInput } from '../types/api.js';

const prisma = new PrismaClient();

const PLATFORM = 'github';

function validateAuthorInput(input: CreateAuthorInput) {
  const errors: Record<string, string> = {};

  if (!input.username || typeof input.username !== 'string' || input.username.trim().length === 0) {
    errors.username = 'Username must be a non-empty string';
  }

  if (Object.keys(errors).length > 0) {
    throw new ValidationError('Invalid author input', errors);
  }
}

export async function createAuthor(input: CreateAuthorInput, userId: string) {
  validateAuthorInput(input);

  const username = input.username.trim();

  const existing = await prisma.author.findUnique({
    where: { username_platform: { username, platform: PLATFORM } },
  });

  if (existing) {
    throw new ConflictError(
      `An author with username "${username}" already exists`
    );
  }

  const author = await prisma.author.create({
    data: { username, platform: PLATFORM },
  });

  // Enqueue historical ingestion job for the new author
  await startHistoricalIngestion(author.id, userId);

  return author;
}

export async function deleteAuthor(id: string) {
  const author = await prisma.author.findUnique({ where: { id } });
  if (!author) {
    throw new NotFoundError(`Author with id "${id}" not found`);
  }

  await prisma.author.delete({ where: { id } });
}

export async function listAuthors() {
  return prisma.author.findMany({
    orderBy: { createdAt: 'desc' },
    include: {
      _count: {
        select: { ingestionLogs: true },
      },
    },
  });
}
