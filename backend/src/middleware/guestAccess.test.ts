import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authMiddleware } from './auth.js';
import { errorHandler } from './errorHandler.js';

const { verifyToken } = vi.hoisted(() => ({ verifyToken: vi.fn() }));
vi.mock('../services/authService.js', () => ({ verifyToken }));
const handler = vi.fn((_req, res) => res.json({ ok: true }));
const app = express();
app.use(authMiddleware);
app.use(handler);
app.use(errorHandler);

beforeEach(() => {
  vi.clearAllMocks();
  verifyToken.mockResolvedValue({ id: 'demo', role: 'guest' });
});

describe('guest permissions at the HTTP boundary', () => {
  it.each([
    ['post', '/api/v1/review-checklists', 'create checklists'],
    ['put', '/api/v1/review-checklists/123', 'edit checklists'],
    ['delete', '/api/v1/review-checklists/123', 'delete checklists'],
    ['post', '/api/v1/review-checklists/import', 'import checklists'],
    ['post', '/api/v1/review-checklists/123/references', 'add checklist references'],
    ['delete', '/api/v1/review-checklists/123/references/456', 'remove checklist references'],
    ['patch', '/api/v1/auth/profile', 'edit profiles'],
    ['post', '/api/v1/ai-keys', 'create AI keys'],
    ['delete', '/api/v1/ai-keys/123', 'delete AI keys'],
    ['post', '/api/v1/categories', 'create categories'],
  ] as const)('blocks %s %s before any handler runs', async (method, path, message) => {
    const response = await request(app)[method](path).set('Authorization', 'Bearer demo');
    expect(response.status).toBe(403);
    expect(response.body.error.message).toBe(`Guest users cannot ${message}.`);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ['get', '/api/v1/review-checklists'],
    ['get', '/api/v1/auth/me'],
    ['post', '/api/v1/review-checklists/semantic-search?source=demo'],
    ['post', '/api/v1/auth/logout'],
  ] as const)('allows %s %s', async (method, path) => {
    expect((await request(app)[method](path).set('Authorization', 'Bearer demo')).status).toBe(200);
  });

  it.each(['member', 'admin'])('preserves %s writes', async role => {
    verifyToken.mockResolvedValue({ id: 'real-user', role });
    expect((await request(app).post('/api/v1/review-checklists').set('Authorization', 'Bearer token')).status).toBe(200);
  });
});
