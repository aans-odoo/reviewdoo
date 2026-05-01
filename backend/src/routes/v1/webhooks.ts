import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { processComment } from '../../services/processingPipeline.js';
import { UnauthorizedError, ValidationError } from '../../utils/errors.js';
import type { RawCommentInput, ValidationResult } from '../../types/domain.js';

const prisma = new PrismaClient();
const router = Router();

const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';

function verifyGitHubSignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
  if (!WEBHOOK_SECRET) return true;
  if (!signatureHeader) return false;

  const expected = 'sha256=' + crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(rawBody)
    .digest('hex');

  try {
    return crypto.timingSafeEqual(
      Buffer.from(expected),
      Buffer.from(signatureHeader),
    );
  } catch {
    return false;
  }
}

function verifyGitLabSignature(_rawBody: Buffer, tokenHeader: string | undefined): boolean {
  if (!WEBHOOK_SECRET) return true;
  if (!tokenHeader) return false;

  try {
    return crypto.timingSafeEqual(
      Buffer.from(WEBHOOK_SECRET),
      Buffer.from(tokenHeader),
    );
  } catch {
    return false;
  }
}

function verifySignature(platform: string, rawBody: Buffer, headers: Record<string, string | string[] | undefined>): boolean {
  switch (platform) {
    case 'github':
      return verifyGitHubSignature(rawBody, headers['x-hub-signature-256'] as string | undefined);
    case 'gitlab':
      return verifyGitLabSignature(rawBody, headers['x-gitlab-token'] as string | undefined);
    default:
      return false;
  }
}

function extractGitHubComment(payload: Record<string, any>): ValidationResult {
  const comment = payload.comment;
  if (!comment || typeof comment.body !== 'string') {
    return { valid: false, error: 'Missing or invalid comment body' };
  }

  const authorUsername = comment.user?.login;
  if (typeof authorUsername !== 'string') {
    return { valid: false, error: 'Missing comment author username' };
  }

  const prUrl = payload.pull_request?.html_url || payload.issue?.html_url;
  if (typeof prUrl !== 'string') {
    return { valid: false, error: 'Missing PR or issue URL' };
  }

  const commentUrl = comment.html_url;
  if (typeof commentUrl !== 'string') {
    return { valid: false, error: 'Missing comment URL' };
  }

  return {
    valid: true,
    comment: {
      body: comment.body,
      authorUsername,
      prUrl,
      commentUrl,
      platform: 'github',
      timestamp: new Date(),
    },
  };
}

function extractGitLabComment(payload: Record<string, any>): ValidationResult {
  const note = payload.object_attributes;
  if (!note || typeof note.note !== 'string') {
    return { valid: false, error: 'Missing or invalid note body' };
  }

  const authorUsername = payload.user?.username;
  if (typeof authorUsername !== 'string') {
    return { valid: false, error: 'Missing comment author username' };
  }

  const prUrl = payload.merge_request?.url;
  if (typeof prUrl !== 'string') {
    return { valid: false, error: 'Missing merge request URL' };
  }

  const commentUrl = note.url;
  if (typeof commentUrl !== 'string') {
    return { valid: false, error: 'Missing comment URL' };
  }

  return {
    valid: true,
    comment: {
      body: note.note,
      authorUsername,
      prUrl,
      commentUrl,
      platform: 'gitlab',
      timestamp: new Date(),
    },
  };
}

function extractComment(platform: string, payload: unknown): ValidationResult {
  if (!payload || typeof payload !== 'object') {
    return { valid: false, error: 'Payload must be a JSON object' };
  }

  const body = payload as Record<string, any>;

  switch (platform) {
    case 'github':
      return extractGitHubComment(body);
    case 'gitlab':
      return extractGitLabComment(body);
    default:
      return { valid: false, error: `Unsupported platform: ${platform}` };
  }
}

async function processWebhookAsync(comment: RawCommentInput, logId: string): Promise<void> {
  try {
    await prisma.ingestionLog.update({
      where: { id: logId },
      data: { status: 'running' },
    });

    const author = await prisma.author.upsert({
      where: {
        username_platform: {
          username: comment.authorUsername,
          platform: comment.platform,
        },
      },
      update: {
        commentCount: { increment: 1 },
        lastIngested: new Date(),
      },
      create: {
        username: comment.authorUsername,
        platform: comment.platform,
        commentCount: 1,
        lastIngested: new Date(),
      },
    });

    await prisma.ingestionLog.update({
      where: { id: logId },
      data: { authorId: author.id },
    });

    // Use the first active admin user for AI processing
    const adminUser = await prisma.user.findFirst({
      where: { role: 'admin', isActive: true },
    });

    if (!adminUser) {
      throw new Error('No active admin user found for AI processing');
    }

    await processComment(comment, adminUser.id);

    await prisma.ingestionLog.update({
      where: { id: logId },
      data: {
        status: 'completed',
        commentsTotal: 1,
        commentsFetched: 1,
        completedAt: new Date(),
      },
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    await prisma.ingestionLog.update({
      where: { id: logId },
      data: {
        status: 'failed',
        errorDetails: errorMessage,
        completedAt: new Date(),
      },
    }).catch(() => {});
  }
}

router.post('/:platform', async (req: Request, res: Response, next: NextFunction) => {
  const platform = req.params.platform as string;

  try {
    // Signature verification
    const rawBody = (req as any).rawBody as Buffer | undefined;
    if (rawBody && !verifySignature(platform, rawBody, req.headers)) {
      throw new UnauthorizedError('Invalid webhook signature');
    }

    // Payload validation
    const result = extractComment(platform, req.body);
    if (!result.valid || !result.comment) {
      throw new ValidationError(result.error || 'Invalid webhook payload');
    }

    // Create ingestion log entry with pending status
    const log = await prisma.ingestionLog.create({
      data: {
        status: 'pending',
        source: `webhook:${platform}`,
        platform,
      },
    });

    // Acknowledge immediately, process asynchronously
    res.status(200).json({
      received: true,
      logId: log.id,
    });

    // Process asynchronously after response is sent
    setImmediate(() => {
      processWebhookAsync(result.comment!, log.id).catch(() => {});
    });
  } catch (err) {
    next(err);
  }
});

export default router;
