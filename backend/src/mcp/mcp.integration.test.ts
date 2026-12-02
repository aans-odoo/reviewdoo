vi.mock('../services/odooReleaseService.js', () => ({ getReleaseCatalog: async () => ({ versions: ['20.0'], repositories: ['community'], nextRelease: 'saas-20.1', minorReleaseCount: 4, fetchedAt: '2026-11-02T00:00:00Z' }) }));
import { describe, it, expect, vi, beforeAll } from 'vitest';
import request from 'supertest';

/**
 * Integration tests for the `/mcp` Express route.
 *
 * The Streamable HTTP transport is exercised end-to-end (Express → SDK →
 * tool handler), but the data layer is replaced with an in-memory mock so
 * the tests run without a populated database. We confirm that:
 *
 *  - The three MCP tools are registered: `init`, `get_review_checklists`
 *    and `odoo_fetch_task` (which errors until an Odoo.com key is saved).
 *  - `tools/call` for `init` returns the workflow instructions.
 *  - `get_review_checklists` returns only the checklists matching the files.
 *  - The SDK rejects `get_review_checklists` with an empty `files` array via
 *    the Zod `min(1)` constraint.
 *  - Non-POST methods on `/mcp` return the documented 405 body.
 *
 * Mock setup notes: `vi.mock` calls are hoisted by Vitest to the top of the
 * file, so they run before `server.ts` imports the checklist match service.
 * We also set the env vars `getConfig()` requires before any import, since
 * importing `server.ts` evaluates `cors.ts` → `getConfig()` eagerly.
 */

// Provide the env vars `loadConfig()` requires before `server.ts` is imported
// (vitest does not load .env by default). NODE_ENV=test prevents app.listen.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ||= 'postgresql://localhost:5432/test';
process.env.JWT_SECRET ||= 'integration-test-jwt-secret';
process.env.ENCRYPTION_KEY ||=
  '0000000000000000000000000000000000000000000000000000000000000000';
process.env.CORS_ORIGINS ||= 'http://localhost:5173';

// Replace the checklist match service so `get_review_checklists` returns
// predictable data keyed off the requested file extensions.
vi.mock('../services/checklistMatchService.js', () => ({
  findChecklistsForFiles: vi.fn(async (files: string[]) =>
    files.some((f) => f.endsWith('.ts'))
      ? [
          {
            id: 'c1',
            description: 'Wrap external calls in try/catch',
            severity: 'major',
            category: 'error_handling',
            languages: ['typescript'],
            filePatterns: ['*.ts'],
            references: [],
            isGeneral: false,
          },
        ]
      : []
  ),
}));

// No Odoo.com API key saved in App Settings.
vi.mock('../services/odooApiKeyService.js', () => ({ resolveOdooSettings: async () => null }));
// IMPORTANT: import after the mocks are declared. Vitest hoists `vi.mock`,
// but keeping the import below it visually keeps the dependency obvious.
import app from '../server.js';

const MCP_ACCEPT = 'application/json, text/event-stream';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

/**
 * The Streamable HTTP transport responds to `tools/list` and `tools/call`
 * via Server-Sent Events. The body looks like:
 *
 *   event: message
 *   data: {"jsonrpc":"2.0","id":1,"result":{...}}
 *
 * Parse the JSON-RPC envelope out of that.
 */
function parseSseJsonRpc(body: string): {
  jsonrpc: string;
  id: number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
} {
  const dataLine = body
    .split('\n')
    .find((line) => line.startsWith('data: '));
  if (!dataLine) {
    throw new Error(
      `No SSE data line found in response body. Raw body: ${body}`
    );
  }
  const json = dataLine.slice('data: '.length);
  return JSON.parse(json);
}

async function postMcp(payload: JsonRpcRequest) {
  return request(app)
    .post('/mcp')
    .set('Accept', MCP_ACCEPT)
    .set('Content-Type', 'application/json')
    .send(payload);
}

describe('MCP /mcp route integration', () => {
  beforeAll(() => {
    // Touch the import so TypeScript treats `app` as used even when the
    // first test runs after the mocks. (Imports are eager in ESM, so this
    // is just defensive.)
    expect(app).toBeDefined();
  });

  it('tools/list returns init, get_review_checklists and odoo_fetch_task', async () => {
    const res = await postMcp({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });

    expect(res.status).toBe(200);
    const envelope = parseSseJsonRpc(res.text);
    expect(envelope.error).toBeUndefined();

    const result = envelope.result as { tools: Array<{ name: string }> };
    expect(Array.isArray(result.tools)).toBe(true);
    const names = result.tools.map((t) => t.name).sort();
    expect(names).toEqual(['get_review_checklists', 'init', 'odoo_fetch_task']);
  });

  it('tools/call odoo_fetch_task without a saved key returns an error asking for it', async () => {
    const res = await postMcp({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'odoo_fetch_task', arguments: { task: '5' } },
    });
    const result = parseSseJsonRpc(res.text).result as { content: Array<{ text: string }>; isError?: boolean };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Odoo.com API key is not set');
  });

  it('GET /mcp returns 405 with the documented error body', async () => {
    const res = await request(app).get('/mcp');
    expect(res.status).toBe(405);
    expect(res.body).toEqual({
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST' },
      status: 405,
    });
  });

  it('tools/call init returns the self-check workflow instructions', async () => {
    const res = await postMcp({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'init', arguments: {} },
    });

    expect(res.status).toBe(200);
    const envelope = parseSseJsonRpc(res.text);
    expect(envelope.error).toBeUndefined();

    const result = envelope.result as {
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    };
    expect(result.isError).not.toBe(true);
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('pre-submit self-check');
    expect(text).toContain('interactive selection');
    expect(text).toContain('get_review_checklists');
  });

  it('tools/call get_review_checklists returns matching checklists', async () => {
    const res = await postMcp({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'get_review_checklists',
        arguments: { files: ['src/app.ts'] },
      },
    });

    expect(res.status).toBe(200);
    const envelope = parseSseJsonRpc(res.text);
    expect(envelope.error).toBeUndefined();

    const result = envelope.result as {
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    };
    expect(result.isError).not.toBe(true);
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('## Review checklists');
    expect(text).toContain('Wrap external calls in try/catch');
  });

  it('tools/call get_review_checklists rejects an empty files array', async () => {
    const res = await postMcp({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'get_review_checklists',
        arguments: { files: [] },
      },
    });

    expect(res.status).toBe(200);
    const envelope = parseSseJsonRpc(res.text);

    const looksLikeError =
      Boolean(envelope.error) ||
      (envelope.result !== undefined &&
        (envelope.result as { isError?: boolean }).isError === true);
    expect(looksLikeError).toBe(true);
  });
});
