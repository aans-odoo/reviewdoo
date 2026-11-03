import { beforeEach, expect, it, vi } from 'vitest';
const db = vi.hoisted(() => ({ findMany: vi.fn(), count: vi.fn() }));
vi.mock('@prisma/client', () => ({ PrismaClient: class { reviewChecklist = db; } }));
vi.mock('./embeddingService.js', () => ({ embedQuery: vi.fn() }));
vi.mock('./indexer.js', () => ({ requestRun: vi.fn() }));
import { list } from './reviewChecklistService.js';
beforeEach(() => { vi.clearAllMocks(); db.count.mockResolvedValue(0); db.findMany.mockResolvedValue([]); });
it('applies combined filters to both the paginated query and total', async () => {
  await list({ scope: 'code', languages: ['python', 'xml'], filePatterns: ['models/**'], category: 'Quality', severity: 'major', offset: 10, limit: 10 });
  const query = db.findMany.mock.calls[0][0];
  expect(query).toMatchObject({ skip: 10, take: 10, where: { scope: 'code', languages: { hasSome: ['python', 'xml'] }, filePatterns: { hasSome: ['models/**'] }, category: { name: 'Quality' }, severity: 'major' } });
  expect(db.count).toHaveBeenCalledWith({ where: query.where });
});
it('compares version bounds numerically and includes unrestricted bounds before pagination', async () => {
  db.findMany.mockResolvedValueOnce([
    { minVersion: '9.0', maxVersion: '19.0' },
    { minVersion: '19.0', maxVersion: 'saas-19.2' },
    { minVersion: 'saas-19.10', maxVersion: null },
    { minVersion: null, maxVersion: null },
  ]);
  await list({ version: '19.0', offset: 0, limit: 10 });
  const where = db.findMany.mock.calls[1][0].where;
  expect(where.AND).toEqual([
    { OR: [{ minVersion: null }, { minVersion: { in: ['9.0', '19.0'] } }] },
    { OR: [{ maxVersion: null }, { maxVersion: { in: ['19.0', 'saas-19.2'] } }] },
  ]);
  expect(db.count).toHaveBeenCalledWith({ where });
});

// Every subset of applicability + category + severity + text search (2^7).
const dimensions = [
  { params: { scope: 'comment' }, where: { scope: 'comment' } },
  { params: { languages: ['python', 'xml'] }, where: { languages: { hasSome: ['python', 'xml'] } } },
  { params: { filePatterns: ['models/**', '**/*.{js,ts}'] }, where: { filePatterns: { hasSome: ['models/**', '**/*.{js,ts}'] } } },
  { params: { version: '19.0' }, where: { AND: [
    { OR: [{ minVersion: null }, { minVersion: { in: ['18.0'] } }] },
    { OR: [{ maxVersion: null }, { maxVersion: { in: ['20.0'] } }] },
  ] } },
  { params: { category: 'Quality' }, where: { category: { name: 'Quality' } } },
  { params: { severity: 'major' }, where: { severity: 'major' } },
  { params: { search: 'unsafe' }, where: { description: { contains: 'unsafe', mode: 'insensitive' } } },
];
it.each(Array.from({ length: 128 }, (_, mask) => mask))('preserves every active criterion, total and pagination for combination %i', async mask => {
  const selected = dimensions.filter((_, bit) => mask & (1 << bit));
  const params = Object.assign({}, ...selected.map(d => d.params));
  const expectedWhere = Object.assign({}, ...selected.map(d => d.where));
  if (params.version) db.findMany.mockResolvedValueOnce([{ minVersion: '18.0', maxVersion: '20.0' }]);
  await list({ ...params, offset: 10, limit: 5, sortBy: 'severity', sortOrder: 'asc' });
  const query = db.findMany.mock.calls.at(-1)![0];
  expect(query.where).toEqual(expectedWhere);
  expect(query.skip).toBe(10);
  expect(query.take).toBe(5);
  expect(db.count).toHaveBeenCalledWith({ where: expectedWhere });
});
