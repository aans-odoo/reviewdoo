import express from 'express';
import request from 'supertest';
import { beforeEach, expect, it, vi } from 'vitest';
const { list } = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../../services/reviewChecklistService.js', () => ({ list, create: vi.fn(), update: vi.fn(), deleteItem: vi.fn(), getById: vi.fn(), addReference: vi.fn(), removeReference: vi.fn(), semanticSearch: vi.fn(), exportReviewChecklists: vi.fn(), importReviewChecklists: vi.fn(), EXPORT_FORMAT_VERSION: 3 }));
vi.mock('../../middleware/auth.js', () => ({ authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../../services/activityService.js', () => ({ clip: (v: string) => v, logActivity: vi.fn(), userActor: vi.fn() }));
vi.mock('../../services/odooReleaseService.js', () => ({ getReleaseCatalog: vi.fn() }));
import router from './reviewChecklists.js';
const app = express();
app.use(express.json());
app.use('/checklists', router);
beforeEach(() => { vi.clearAllMocks(); list.mockResolvedValue({ items: [], total: 0, offset: 0 }); });
it('passes combined filters through the HTTP boundary without splitting comma-containing patterns', async () => {
  const filters = { scope: 'comment', languages: ['python', 'xml'], filePatterns: ['**/*.{js,ts}', 'models/**'], version: '19.0', category: 'Quality', severity: 'major', search: 'unsafe' };
  const res = await request(app).get('/checklists').query({ ...filters, languages: JSON.stringify(filters.languages), filePatterns: JSON.stringify(filters.filePatterns), offset: 10, limit: 5 });
  expect(res.status).toBe(200);
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ ...filters, offset: 10, limit: 5 }));
});
it.each([
  { scope: 'invalid' }, { scope: ['code', 'comment'] },
  { version: 'master' }, { version: 'bad' }, { version: '' },
  { languages: 'python' }, { languages: '[42]' }, { languages: '[""]' },
  { filePatterns: '{"bad":true}' }, { filePatterns: '[null]' },
])('rejects invalid applicability input %j', async query => {
  expect((await request(app).get('/checklists').query(query)).status).toBe(400);
  expect(list).not.toHaveBeenCalled();
});
it('accepts empty arrays when clearing applicability', async () => {
  expect((await request(app).get('/checklists').query({ languages: '[]', filePatterns: '[]', category: 'Quality' })).status).toBe(200);
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ languages: [], filePatterns: [], category: 'Quality' }));
});
