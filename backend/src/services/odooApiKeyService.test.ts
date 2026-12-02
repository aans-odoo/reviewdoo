import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory AppSettings singleton standing in for Prisma.
const { db } = vi.hoisted(() => ({ db: { row: null as Record<string, any> | null } }));
vi.mock('@prisma/client', () => ({
  PrismaClient: vi.fn(() => ({
    appSettings: {
      findFirst: vi.fn(async () => db.row),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(db.row!, data)),
      updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (db.row) Object.assign(db.row, data);
        return { count: db.row ? 1 : 0 };
      }),
    },
  })),
}));
vi.mock('../config/index.js', () => ({ getConfig: () => ({ encryptionKey: '11'.repeat(32) }) }));
vi.mock('./appSettingsService.js', () => ({ getAppSettings: async () => ({ id: db.row!.id }) }));

import { clearOdooApiKey, getOdooApiKeyStatus, resolveOdooSettings, setOdooApiKey } from './odooApiKeyService.js';
import type { FetchFn } from '../mcp/odooTask.js';

const KEY = 'abcdef0123456789abcdef0123456789abcd1234';
const okFetch = vi.fn(async () => new Response('[1]', { status: 200 })) as unknown as FetchFn;
const rejectFetch = vi.fn(async () => new Response('{"message":"Invalid apikey"}', { status: 401 })) as unknown as FetchFn;

beforeEach(() => {
  db.row = { id: 'settings-1', odooApiKeyEncrypted: null, odooApiKeyHint: null, odooApiKeyUpdatedAt: null };
});

describe('Odoo.com API key in App Settings', () => {
  it('stores the key encrypted and exposes only the last 4 characters', async () => {
    const status = await setOdooApiKey(`  ${KEY}\n`, okFetch);
    expect(status).toEqual({ configured: true, keyHint: '1234' });
    expect(db.row!.odooApiKeyEncrypted).toBeTruthy();
    expect(db.row!.odooApiKeyEncrypted).not.toContain(KEY);
    expect((await resolveOdooSettings())?.apiKey).toBe(KEY);
  });

  it('checks the key against Odoo with one read-only call before saving', async () => {
    await setOdooApiKey(KEY, okFetch);
    const [url, init] = (okFetch as any).mock.calls.at(-1);
    expect(url).toBe('https://www.odoo.com/json/2/project.task/search');
    expect(init.headers.Authorization).toBe(`bearer ${KEY}`);
  });

  it('keeps the previous key when Odoo rejects the new one', async () => {
    await setOdooApiKey(KEY, okFetch);
    const before = db.row!.odooApiKeyEncrypted;
    await expect(setOdooApiKey('wrongwrongwrong', rejectFetch)).rejects.toThrow('401 Unauthorized');
    expect(db.row!.odooApiKeyEncrypted).toBe(before);
  });

  it('rejects values that cannot be an API key without calling Odoo', async () => {
    const fetchFn = vi.fn() as unknown as FetchFn;
    await expect(setOdooApiKey('has space', fetchFn)).rejects.toThrow('does not look like');
    await expect(setOdooApiKey('   ', fetchFn)).rejects.toThrow('required');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('reports no key once cleared', async () => {
    await setOdooApiKey(KEY, okFetch);
    expect(await clearOdooApiKey()).toEqual({ configured: false, keyHint: null });
    expect(await resolveOdooSettings()).toBeNull();
  });

  it('ignores ODOO_COM_API_KEY in the environment', async () => {
    vi.stubEnv('ODOO_COM_API_KEY', 'env-key');
    expect(await resolveOdooSettings()).toBeNull();
    expect(await getOdooApiKeyStatus()).toEqual({ configured: false, keyHint: null });
    vi.unstubAllEnvs();
  });

  it('asks for the key to be saved again when it cannot be decrypted', async () => {
    db.row!.odooApiKeyEncrypted = 'bm90LXZhbGlkLWNpcGhlcnRleHQtYXQtYWxsLi4uLi4=';
    await expect(resolveOdooSettings()).rejects.toThrow('save it again');
  });
});
