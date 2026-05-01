import { PrismaClient } from '@prisma/client';
import { enqueue } from './jobQueue.js';
import { processComment } from '../services/processingPipeline.js';
import type { RawCommentInput } from '../types/domain.js';

const prisma = new PrismaClient();

const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;

interface FetchedComment {
  body: string;
  prUrl: string;
  commentUrl: string;
  timestamp: Date;
}

/**
 * Stub that simulates fetching a page of historical PR comments from a platform API.
 * In a real implementation this would call the GitHub/GitLab/Bitbucket API.
 * Returns an empty array to indicate no more comments.
 */
async function fetchCommentsPage(
  _username: string,
  _platform: string,
  _page: number
): Promise<{ comments: FetchedComment[]; hasMore: boolean; retryAfterMs?: number }> {
  // Placeholder — real implementation would use platform-specific API tokens
  return { comments: [], hasMore: false };
}

export async function startHistoricalIngestion(
  authorId: string,
  userId: string
): Promise<string> {
  const author = await prisma.author.findUniqueOrThrow({ where: { id: authorId } });

  const log = await prisma.ingestionLog.create({
    data: {
      status: 'pending',
      source: 'historical',
      authorId,
      platform: author.platform,
      commentsTotal: 0,
      commentsFetched: 0,
    },
  });

  enqueue(() => runHistoricalIngestion(log.id, author.username, author.platform, authorId, userId));

  return log.id;
}

async function runHistoricalIngestion(
  logId: string,
  username: string,
  platform: string,
  authorId: string,
  userId: string
): Promise<void> {
  await prisma.ingestionLog.update({
    where: { id: logId },
    data: { status: 'running' },
  });

  let page = 1;
  let totalFetched = 0;

  try {
    let hasMore = true;

    while (hasMore) {
      const result = await fetchCommentsPage(username, platform, page);

      // Handle rate limiting
      if (result.retryAfterMs !== undefined && result.retryAfterMs > 0) {
        await prisma.ingestionLog.update({
          where: { id: logId },
          data: { status: 'paused' },
        });

        const waitMs = result.retryAfterMs || DEFAULT_RATE_LIMIT_WAIT_MS;
        await sleep(waitMs);

        await prisma.ingestionLog.update({
          where: { id: logId },
          data: { status: 'running' },
        });

        // Retry the same page after waiting
        continue;
      }

      for (const comment of result.comments) {
        const rawInput: RawCommentInput = {
          body: comment.body,
          authorUsername: username,
          prUrl: comment.prUrl,
          commentUrl: comment.commentUrl,
          platform,
          timestamp: comment.timestamp,
        };

        await processComment(rawInput, userId);
        totalFetched++;

        await prisma.ingestionLog.update({
          where: { id: logId },
          data: { commentsFetched: totalFetched },
        });
      }

      hasMore = result.hasMore;
      page++;
    }

    await prisma.ingestionLog.update({
      where: { id: logId },
      data: {
        status: 'completed',
        commentsTotal: totalFetched,
        commentsFetched: totalFetched,
        completedAt: new Date(),
      },
    });

    await prisma.author.update({
      where: { id: authorId },
      data: {
        commentCount: { increment: totalFetched },
        lastIngested: new Date(),
      },
    });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);

    await prisma.ingestionLog.update({
      where: { id: logId },
      data: {
        status: 'failed',
        errorDetails: errorMessage,
        completedAt: new Date(),
      },
    });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
