import { beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() }));
vi.mock('@prisma/client', () => ({ PrismaClient: class {
  reviewChecklist = db;
  $transaction = async (run: (tx: { reviewChecklist: typeof db }) => unknown) => run({ reviewChecklist: db });
} }));
vi.mock('./embeddingService.js', () => ({ embedQuery: vi.fn() }));
vi.mock('./indexer.js', () => ({ requestRun: vi.fn() }));
import { exportReviewChecklists, importReviewChecklists } from './reviewChecklistService.js';
import { requestRun } from './indexer.js';

beforeEach(() => { vi.clearAllMocks(); db.findFirst.mockResolvedValue(null); db.create.mockResolvedValue({ id: 'new' }); });
const base = { description: 'Check changed code', severity: 'minor', scope: 'code', category: { name: 'Quality' }, languages: ['javascript'], filePatterns: ['**/*.js'], references: [{ url: 'https://example.com/rule', description: 'Rule reference' }] };
it('round-trips export JSON with exact, open and unrestricted stable version bounds', async () => {
  const bounds = [
    { minVersion: 'saas-20.1', maxVersion: 'saas-20.1' },
    { minVersion: '19.0', maxVersion: 'saas-19.4' },
    { minVersion: '20.0', maxVersion: null },
    { minVersion: null, maxVersion: '20.0' },
    { minVersion: null, maxVersion: null },
  ];
  db.findMany.mockResolvedValue(bounds.map((range, i) => ({ ...base, description: `Rule ${i}`, ...range })));
  const exported = await exportReviewChecklists();
  const parsed = JSON.parse(JSON.stringify({ reviewChecklists: exported, version: 3 })).reviewChecklists;
  expect(await importReviewChecklists(parsed, 'user')).toEqual({ imported: 5, skipped: 0, errors: [], total: 5 });
  for (let i = 0; i < bounds.length; i++) {
    expect(db.create.mock.calls[i][0].data).toMatchObject({ ...bounds[i], description: `Rule ${i}`, languages: base.languages, filePatterns: base.filePatterns, category: { connectOrCreate: { where: { name: 'Quality' }, create: { name: 'Quality' } } }, references: { create: base.references } });
  }
  expect(requestRun).toHaveBeenCalledTimes(1);
});
it('skips duplicates by description', async () => {
  db.findFirst.mockResolvedValue({ id: 'existing' });
  expect(await importReviewChecklists([{ ...base, category: null }], 'user')).toEqual({ imported: 0, skipped: 1, errors: [], total: 1 });
  expect(db.create).not.toHaveBeenCalled();
  expect(requestRun).not.toHaveBeenCalled();
});
it('accepts older exports with omitted version bounds', async () => {
  expect(await importReviewChecklists([{ ...base, category: null }], 'user')).toMatchObject({ imported: 1, errors: [] });
});
it('rejects moving master aliases and invalid ranges without writing them', async () => {
  const rows = [
    { minVersion: 'master', maxVersion: null },
    { minVersion: null, maxVersion: 'master' },
    { minVersion: '20.0', maxVersion: '19.0' },
    { minVersion: 'invalid', maxVersion: null },
  ].map(bounds => ({ ...base, category: null, ...bounds }));
  const result = await importReviewChecklists(rows, 'user');
  expect(result.imported).toBe(0);
  expect(result.errors).toHaveLength(4);
  expect(db.create).not.toHaveBeenCalled();
});
