import express from 'express';
import request from 'supertest';
import { beforeEach, expect, it, vi } from 'vitest';
const { getById, getReleaseCatalog } = vi.hoisted(() => ({ getById: vi.fn(), getReleaseCatalog: vi.fn() }));
vi.mock('../../services/reviewChecklistService.js', () => ({ getById, list: vi.fn(), create: vi.fn(), update: vi.fn(), deleteItem: vi.fn(), addReference: vi.fn(), removeReference: vi.fn(), semanticSearch: vi.fn(), exportReviewChecklists: vi.fn(), importReviewChecklists: vi.fn(), EXPORT_FORMAT_VERSION: 3 }));
vi.mock('../../middleware/auth.js', () => ({ authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../../services/activityService.js', () => ({ clip: (v: string) => v, logActivity: vi.fn(), userActor: vi.fn() }));
vi.mock('../../services/odooReleaseService.js', () => ({ getReleaseCatalog }));
vi.mock('../../config/index.js', () => ({ getConfig: () => ({ frontendUrl: 'https://front.example/' }) }));
import router from './reviewChecklists.js';
import { describeApplicability } from '../../services/sharePreview.js';
const app = express();
app.use('/checklists', router);
const item = { id: 'abc', description: 'Never use `sudo()` <script>"x"</script>', severity: 'critical', scope: 'code', category: 'Security', languages: ['python'], filePatterns: [], minVersion: '17.0', maxVersion: null };
beforeEach(() => { getById.mockResolvedValue(item); getReleaseCatalog.mockResolvedValue({ nextRelease: '20.0' }); });

it('serves escaped Open Graph tags pointing at the frontend', async () => {
  const res = await request(app).get('/checklists/abc/share');
  expect(res.status).toBe(200);
  expect(res.text).toContain('<meta property="og:url" content="https://front.example/review-checklists/abc" />');
  expect(res.text).toContain('<meta property="og:image" content="https://front.example/og/review-checklists/abc" />');
  expect(res.text).toContain('Never use sudo() &lt;script&quot;x&quot;');
  expect(res.text).not.toContain('<script>');
  expect(res.text).toContain('CRITICAL · Security · Applies to Python files from version 17.0 onward.');
});

it('labels the next release as master', async () => {
  getById.mockResolvedValue({ ...item, minVersion: '20.0' });
  expect((await request(app).get('/checklists/abc/share')).text).toContain('from version master (20.0) onward.');
});

it('does not wait more than 1s for a hanging Runbot', async () => {
  getReleaseCatalog.mockReturnValue(new Promise(() => {}));
  getById.mockResolvedValue({ ...item, minVersion: '20.0' });
  const start = Date.now();
  const res = await request(app).get('/checklists/abc/share');
  expect(Date.now() - start).toBeLessThan(1500);
  expect(res.text).toContain('from version 20.0 onward.');
});

it('renders a PNG card', async () => {
  const res = await request(app).get('/checklists/abc/og.png').buffer(true);
  expect(res.status).toBe(200);
  expect(res.headers['content-type']).toBe('image/png');
  expect(res.body.subarray(1, 4).toString()).toBe('PNG');
}, 20000);

it.each([
  [{ languages: ['javascript'], minVersion: '20.0' }, 'Applies to JavaScript files from version master (20.0) onward.'],
  [{ languages: ['python', 'xml'], filePatterns: ['models/**'], minVersion: '17.0', maxVersion: '18.0' }, 'Applies to Python, XML files matching models/** from version 17.0 to 18.0.'],
  [{ scope: 'comment', languages: [], maxVersion: '18.0' }, 'Checked against comments in any changed file up to version 18.0.'],
  [{ scope: 'general', languages: [] }, 'Always applies to every change.'],
  [{ scope: 'commit_message', languages: [], minVersion: '18.0', maxVersion: '18.0' }, 'Checked against the commit message on version 18.0.'],
])('describes where %j applies', (patch, text) => {
  expect(describeApplicability({ ...item, minVersion: null, ...patch }, '20.0')).toBe(text);
});
