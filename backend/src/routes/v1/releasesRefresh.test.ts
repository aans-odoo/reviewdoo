import express from 'express';
import request from 'supertest';
import { beforeEach, expect, it, vi } from 'vitest';
const { getReleaseCatalog, role } = vi.hoisted(() => ({ getReleaseCatalog: vi.fn(), role: { value: 'admin' } }));
vi.mock('../../services/odooReleaseService.js', () => ({ getReleaseCatalog }));
vi.mock('../../services/initPromptService.js', () => ({ renderInitPrompt: vi.fn(), PROMPT_TOKENS: [] }));
vi.mock('../../services/appSettingsService.js', () => ({ getAppSettings: vi.fn(), updateAppSettings: vi.fn() }));
vi.mock('../../middleware/auth.js', () => ({ authMiddleware: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { role: role.value }; next(); } }));
import router from './appSettings.js';
import { errorHandler } from '../../middleware/errorHandler.js';
const app = express();
app.use('/app-settings', router);
app.use(errorHandler);
const catalog = { versions: ['19.0', '20.0'], repositories: [], nextRelease: 'saas-20.1', minorReleaseCount: 4, fetchedAt: '2026-11-29T00:00:00Z' };
beforeEach(() => { vi.clearAllMocks(); role.value = 'admin'; });

it('forces a Runbot re-read for admins', async () => {
  getReleaseCatalog.mockResolvedValue(catalog);
  const res = await request(app).post('/app-settings/releases/refresh');
  expect(res.status).toBe(200);
  expect(res.body).toEqual(catalog);
  expect(getReleaseCatalog).toHaveBeenCalledWith(true);
});

it('rejects non-admins', async () => {
  role.value = 'member';
  expect((await request(app).post('/app-settings/releases/refresh')).status).toBe(403);
  expect(getReleaseCatalog).not.toHaveBeenCalled();
});

it('reports a Runbot outage as 503', async () => {
  getReleaseCatalog.mockRejectedValue(new Error('down'));
  expect((await request(app).post('/app-settings/releases/refresh')).status).toBe(503);
});
