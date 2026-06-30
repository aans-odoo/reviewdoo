import { describe, it, expect, vi, beforeAll } from 'vitest';
import request from 'supertest';

/**
 * Integration tests for the `/mcp` Express route.
 *
 * The Streamable HTTP transport is exercised end-to-end (Express → SDK →
 * tool handler), but the data layer is replaced with an in-memory mock so
 * the tests run without a populated database. We confirm that:
 *
 *  - All four Reviewdoo MCP tools are registered: `init`,
 *    `list_guideline_tags`, `get_guidelines_by_tags`, and
 *    `get_review_checklists`.
 *  - `tools/call` for each tool returns a markdown payload.
 *  - `tools/call` for `init` returns the workflow instructions.
 *  - `get_review_checklists` returns only the checklists matching the files.
 *  - The SDK rejects `get_guidelines_by_tags` with an empty `tags` array via
 *    the Zod `min(1)` constraint.
 *  - Non-POST methods on `/mcp` return the documented 405 body.
 *
 * Mock setup notes: `vi.mock` calls are hoisted by Vitest to the top of the
 * file, so they run before `server.ts` imports `tagGuidelineService.ts`.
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

// Replace the tag-based retrieval service with predictable in-memory data so
// these tests don't need a populated DB. The mock factory must be self-
// contained because Vitest hoists `vi.mock` calls above any imports.
vi.mock('../services/tagGuidelineService.js', () => ({
  listTagsWithCounts: vi.fn(async () => [
    { name: 'general', guidelineCount: 1 },
    { name: 'javascript', guidelineCount: 2 },
  ]),
  findGuidelinesByTagNames: vi.fn(async (tags: string[]) => ({
    guidelines: tags.includes('javascript')
      ? [
          {
            id: 'g1',
            content: 'Validate input',
            severity: 'critical',
            tags: ['javascript'],
          },
        ]
      : [],
    unrecognizedTags: [],
  })),
}));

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

  it('tools/list returns all four Reviewdoo tools', async () => {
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
    expect(result.tools.length).toBe(4);

    const names = result.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'get_guidelines_by_tags',
      'get_review_checklists',
      'init',
      'list_guideline_tags',
    ]);
  });

  it('tools/call list_guideline_tags returns a markdown response', async () => {
    const res = await postMcp({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'list_guideline_tags', arguments: {} },
    });

    expect(res.status).toBe(200);
    const envelope = parseSseJsonRpc(res.text);
    expect(envelope.error).toBeUndefined();

    const result = envelope.result as {
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    };
    expect(result.isError).not.toBe(true);
    expect(Array.isArray(result.content)).toBe(true);
    expect(result.content[0]?.type).toBe('text');
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('## Available guideline tags');
    expect(text).toContain('javascript (2 guidelines)');
    expect(text).toContain('general (1 guidelines)');
  });

  it('tools/call get_guidelines_by_tags returns a markdown response', async () => {
    const res = await postMcp({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'get_guidelines_by_tags',
        arguments: { tags: ['javascript'] },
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
    expect(text).toContain('## Guidelines');
    expect(text).toContain('Validate input');
  });

  it('tools/call get_guidelines_by_tags rejects an empty tags array', async () => {
    const res = await postMcp({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'get_guidelines_by_tags',
        arguments: { tags: [] },
      },
    });

    expect(res.status).toBe(200);
    const envelope = parseSseJsonRpc(res.text);

    // The SDK returns the Zod failure either as a JSON-RPC error envelope
    // or as a tool result with `isError: true` — accept either.
    const looksLikeError =
      Boolean(envelope.error) ||
      (envelope.result !== undefined &&
        (envelope.result as { isError?: boolean }).isError === true);
    expect(looksLikeError).toBe(true);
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
      id: 5,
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
      id: 6,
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
      id: 7,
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
