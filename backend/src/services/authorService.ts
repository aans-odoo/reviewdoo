import { PrismaClient } from '@prisma/client';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errors.js';
import { startHistoricalIngestion } from '../jobs/historicalIngestion.js';
import { getAdapter } from '../platforms/registry.js';
import { getAdapterRequestContext } from './ingestionGitHubConfigService.js';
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

  // Validate the GitHub user exists via the platform adapter before persisting.
  // If the Ingestion GitHub config is missing, getAdapterRequestContext throws
  // ServiceUnavailableError('missing_ingestion_github_config'), which is
  // allowed to bubble.
  const adapter = getAdapter(PLATFORM);
  const ctx = await getAdapterRequestContext();
  const validation = await adapter.validateUser(ctx, username);
  if (!validation.exists) {
    throw new NotFoundError('github_user_not_found');
  }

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

  // Mark any in-flight ingestion jobs (running or paused) as failed before
  // deleting the author so they don't dangle as orphaned references.
  await prisma.$transaction([
    prisma.ingestionLog.updateMany({
      where: {
        authorId: id,
        status: { in: ['running', 'paused'] },
      },
      data: {
        status: 'failed',
        errorDetails: 'author_removed',
      },
    }),
    prisma.author.delete({ where: { id } }),
  ]);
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
