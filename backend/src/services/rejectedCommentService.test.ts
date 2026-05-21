import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma } from '@prisma/client';

// Vitest hoists both `vi.mock` and `vi.hoisted` above the imports below. We
// intercept the Prisma client used by the service so tests can drive each code
// path without a live database - the service's behaviour around filters,
// pagination, and the promote orchestration is the unit under test.
const {
  findManyMock,
  countMock,
  findUniqueMock,
  deleteMock,
  eventCreateMock,
} = vi.hoisted(() => ({
  findManyMock: vi.fn(),
  countMock: vi.fn(),
  findUniqueMock: vi.fn(),
  deleteMock: vi.fn(),
  eventCreateMock: vi.fn(),
}));

vi.mock('@prisma/client', async () => {
  const actual = await vi.importActual<typeof import('@prisma/client')>(
    '@prisma/client',
  );
  return {
    ...actual,
    PrismaClient: vi.fn().mockImplementation(() => ({
      rejectedComment: {
        findMany: findManyMock,
        count: countMock,
        findUnique: findUniqueMock,
        delete: deleteMock,
      },
      ingestionEvent: {
        create: eventCreateMock,
      },
    })),
  };
});

import {
  listRejected,
  deleteRejected,
  promoteRejected,
  type ProcessQualifiedComment,
} from './rejectedCommentService.js';
import { NotFoundError } from '../utils/errors.js';

const sampleRow = {
  id: 'rc-1',
  externalCommentId: '12345',
  commentKind: 'review_comment',
  body: 'Use the existing logger utility instead of console.log',
  contentHash: 'hash-1',
  commentAuthorUsername: 'reviewer-bob',
  prAuthorUsername: 'team-alice',
  prUrl: 'https://github.com/o/r/pull/1',
  commentUrl: 'https://github.com/o/r/pull/1#discussion_r12345',
  verdictReason: 'pr_specific_nit',
  verdictConfidence: 0.7,
  gateVersion: 'gate-v1',
  createdAt: new Date('2026-05-20T00:00:00Z'),
  updatedAt: new Date('2026-05-20T00:00:00Z'),
};

beforeEach(() => {
  findManyMock.mockReset();
  countMock.mockReset();
  findUniqueMock.mockReset();
  deleteMock.mockReset();
  eventCreateMock.mockReset();
});

describe('rejectedCommentService.listRejected', () => {
  it('applies default pagination (page=1, pageSize=50) and orders by createdAt desc', async () => {
    findManyMock.mockResolvedValue([sampleRow]);
    countMock.mockResolvedValue(1);

    const result = await listRejected();

    expect(findManyMock).toHaveBeenCalledWith({
      where: {},
      orderBy: { createdAt: 'desc' },
      skip: 0,
      take: 50,
    });
    expect(result.pagination).toEqual({
      page: 1,
      pageSize: 50,
      total: 1,
      totalPages: 1,
    });
    expect(result.data).toEqual([sampleRow]);
  });

  it('clamps page to >= 1 and pageSize to [1, 200]', async () => {
    findManyMock.mockResolvedValue([]);
    countMock.mockResolvedValue(0);

    await listRejected({ page: 0, pageSize: 999 });
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 0, take: 200 }),
    );

    findManyMock.mockClear();
    await listRejected({ page: -5, pageSize: -1 });
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 0, take: 1 }),
    );
  });

  it('translates filters into Prisma where clauses (insensitive contains on usernames, exact on reason/kind)', async () => {
    findManyMock.mockResolvedValue([]);
    countMock.mockResolvedValue(0);

    await listRejected({
      verdictReason: 'pr_specific_nit',
      commentKind: 'review_comment',
      commentAuthorUsername: 'BoB',
      prAuthorUsername: 'AliCE',
    });

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          verdictReason: 'pr_specific_nit',
          commentKind: 'review_comment',
          commentAuthorUsername: { contains: 'BoB', mode: 'insensitive' },
          prAuthorUsername: { contains: 'AliCE', mode: 'insensitive' },
        },
      }),
    );
  });

  it('returns totalPages=0 when there are no matches', async () => {
    findManyMock.mockResolvedValue([]);
    countMock.mockResolvedValue(0);

    const result = await listRejected();

    expect(result.pagination.totalPages).toBe(0);
    expect(result.data).toEqual([]);
  });

  it('computes correct skip for non-first pages', async () => {
    findManyMock.mockResolvedValue([]);
    countMock.mockResolvedValue(125);

    await listRejected({ page: 3, pageSize: 50 });

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 100, take: 50 }),
    );
  });
});

describe('rejectedCommentService.deleteRejected', () => {
  it('deletes the row by id', async () => {
    deleteMock.mockResolvedValue(sampleRow);

    await deleteRejected('rc-1');

    expect(deleteMock).toHaveBeenCalledWith({ where: { id: 'rc-1' } });
  });

  it('throws NotFoundError when the row is missing (P2025)', async () => {
    const prismaErr = new Prisma.PrismaClientKnownRequestError(
      'Record to delete does not exist',
      { code: 'P2025', clientVersion: '6.9.0' },
    );
    deleteMock.mockRejectedValue(prismaErr);

    await expect(deleteRejected('missing')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('rethrows non-P2025 errors unchanged', async () => {
    const other = new Error('database connection lost');
    deleteMock.mockRejectedValue(other);

    await expect(deleteRejected('rc-1')).rejects.toThrow('database connection lost');
  });
});

describe('rejectedCommentService.promoteRejected', () => {
  it('throws NotFoundError when the row does not exist', async () => {
    findUniqueMock.mockResolvedValue(null);
    const processQualifiedComment = vi.fn();

    await expect(
      promoteRejected('missing', { processQualifiedComment }),
    ).rejects.toBeInstanceOf(NotFoundError);

    expect(processQualifiedComment).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('builds a synthetic RawComment from the row, sets isBot=false, and calls the pipeline', async () => {
    findUniqueMock.mockResolvedValue(sampleRow);
    deleteMock.mockResolvedValue(sampleRow);
    const processQualifiedComment: ProcessQualifiedComment = vi.fn(async () => ({
      action: 'created' as const,
      reviewChecklistId: 'rc-new',
      referenceId: 'ref-1',
    }));

    const result = await promoteRejected(
      'rc-1',
      { processQualifiedComment },
      'log-1',
    );

    expect(processQualifiedComment).toHaveBeenCalledTimes(1);
    const [synthetic, logId] = (processQualifiedComment as ReturnType<typeof vi.fn>)
      .mock.calls[0];
    expect(synthetic).toMatchObject({
      externalCommentId: '12345',
      commentKind: 'review_comment',
      body: sampleRow.body,
      contentHash: 'hash-1',
      commentAuthorUsername: 'reviewer-bob',
      commentAuthorIsBot: false,
      prAuthorUsername: 'team-alice',
      prUrl: sampleRow.prUrl,
      commentUrl: sampleRow.commentUrl,
    });
    expect(logId).toBe('log-1');

    expect(deleteMock).toHaveBeenCalledWith({ where: { id: 'rc-1' } });
    expect(result).toEqual({
      rejectedCommentId: 'rc-1',
      reviewChecklistId: 'rc-new',
      referenceId: 'ref-1',
      action: 'created',
    });
  });

  it('emits a promoted_from_rejected event when ingestionLogId is provided', async () => {
    findUniqueMock.mockResolvedValue(sampleRow);
    deleteMock.mockResolvedValue(sampleRow);
    eventCreateMock.mockResolvedValue({});
    const processQualifiedComment: ProcessQualifiedComment = vi.fn(async () => ({
      action: 'merged' as const,
      reviewChecklistId: 'rc-existing',
      referenceId: 'ref-2',
    }));

    await promoteRejected('rc-1', { processQualifiedComment }, 'log-1');

    expect(eventCreateMock).toHaveBeenCalledTimes(1);
    expect(eventCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ingestionLogId: 'log-1',
        kind: 'promoted_from_rejected',
        externalCommentId: '12345',
        commentKind: 'review_comment',
        reviewChecklistId: 'rc-existing',
        referenceId: 'ref-2',
        meta: { rejectedCommentId: 'rc-1', action: 'merged' },
      }),
    });
  });

  it('does not emit an event when ingestionLogId is omitted', async () => {
    findUniqueMock.mockResolvedValue(sampleRow);
    deleteMock.mockResolvedValue(sampleRow);
    const processQualifiedComment: ProcessQualifiedComment = vi.fn(async () => ({
      action: 'created' as const,
      reviewChecklistId: 'rc-new',
      referenceId: 'ref-1',
    }));

    await promoteRejected('rc-1', { processQualifiedComment });

    expect(eventCreateMock).not.toHaveBeenCalled();
  });

  it('leaves the row in place and bubbles the error when the pipeline fails', async () => {
    findUniqueMock.mockResolvedValue(sampleRow);
    const processQualifiedComment: ProcessQualifiedComment = vi.fn(async () => ({
      action: 'failed' as const,
      error: 'embedding provider unreachable',
    }));

    await expect(
      promoteRejected('rc-1', { processQualifiedComment }, 'log-1'),
    ).rejects.toThrow('embedding provider unreachable');

    expect(deleteMock).not.toHaveBeenCalled();
    expect(eventCreateMock).not.toHaveBeenCalled();
  });

  it('still succeeds (and emits) on idempotent reference_already_exists outcome', async () => {
    findUniqueMock.mockResolvedValue(sampleRow);
    deleteMock.mockResolvedValue(sampleRow);
    eventCreateMock.mockResolvedValue({});
    const processQualifiedComment: ProcessQualifiedComment = vi.fn(async () => ({
      action: 'reference_already_exists' as const,
      reviewChecklistId: 'rc-existing',
      referenceId: 'ref-2',
    }));

    const result = await promoteRejected(
      'rc-1',
      { processQualifiedComment },
      'log-1',
    );

    expect(deleteMock).toHaveBeenCalled();
    expect(eventCreateMock).toHaveBeenCalled();
    expect(result.action).toBe('reference_already_exists');
  });

  it('falls back to an empty string for prAuthorUsername when the row is null (untracked_pr_author rejections)', async () => {
    const untrackedRow = { ...sampleRow, prAuthorUsername: null };
    findUniqueMock.mockResolvedValue(untrackedRow);
    deleteMock.mockResolvedValue(untrackedRow);
    const processQualifiedComment: ProcessQualifiedComment = vi.fn(async () => ({
      action: 'created' as const,
      reviewChecklistId: 'rc-new',
      referenceId: 'ref-1',
    }));

    await promoteRejected('rc-1', { processQualifiedComment });

    const [synthetic] = (processQualifiedComment as ReturnType<typeof vi.fn>)
      .mock.calls[0];
    expect(synthetic.prAuthorUsername).toBe('');
  });
});
