import { PrismaClient, IngestionStatus } from '@prisma/client';
import { NotFoundError } from '../utils/errors.js';

const prisma = new PrismaClient();

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;

interface ListLogsParams {
  page?: number;
  pageSize?: number;
  status?: IngestionStatus;
  authorId?: string;
}

export async function listLogs(params: ListLogsParams = {}) {
  const page = Math.max(params.page ?? DEFAULT_PAGE, 1);
  const pageSize = Math.min(Math.max(params.pageSize ?? DEFAULT_PAGE_SIZE, 1), 100);
  const skip = (page - 1) * pageSize;

  const where: Record<string, unknown> = {};

  if (params.status) {
    where.status = params.status;
  }

  if (params.authorId) {
    where.authorId = params.authorId;
  }

  const [logs, total] = await Promise.all([
    prisma.ingestionLog.findMany({
      where,
      orderBy: { startedAt: 'desc' },
      skip,
      take: pageSize,
      include: {
        author: true,
      },
    }),
    prisma.ingestionLog.count({ where }),
  ]);

  return {
    data: logs,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    },
  };
}

export async function getLogDetail(id: string) {
  const log = await prisma.ingestionLog.findUnique({
    where: { id },
    include: {
      author: true,
    },
  });

  if (!log) {
    throw new NotFoundError(`Ingestion log with id "${id}" not found`);
  }

  return log;
}
