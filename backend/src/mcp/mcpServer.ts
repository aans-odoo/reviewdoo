import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  GetChecklistsInputSchema,
  makeGetChecklistsHandler,
} from './getChecklistsTool.js';
import { InitInputSchema, makeInitHandler } from './initTool.js';
import {
  FETCH_TASK_DESCRIPTION,
  FetchTaskInputSchema,
  makeFetchTaskHandler,
} from './odooTask.js';
import { resolveOdooSettings } from '../services/odooApiKeyService.js';
import { findChecklistsForFiles } from '../services/checklistMatchService.js';
import { getInitPrompt } from '../services/appSettingsService.js';
import { getConfig } from '../config/index.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { VISITOR_ACTOR, logActivity } from '../services/activityService.js';

/** Who is calling, used to attribute tool calls in the activity log. */
export interface McpRequestContext {
  clientName: string | null;
  clientVersion: string | null;
  ipAddress: string | null;
  userAgent: string | null;
}

const EMPTY_CONTEXT: McpRequestContext = {
  clientName: null,
  clientVersion: null,
  ipAddress: null,
  userAgent: null,
};

/**
 * Wraps a tool handler so every call is recorded as `mcp.tool_call`
 * (fire-and-forget). `summarize` picks the argument fields worth logging;
 * keep it small (counts, flags) rather than whole payloads.
 */
function tracked<A>(
  tool: string,
  ctx: McpRequestContext,
  handler: (args: A) => Promise<CallToolResult>,
  summarize?: (args: A) => Record<string, unknown>,
): (args: A) => Promise<CallToolResult> {
  return async (args: A) => {
    const started = Date.now();
    let isError = true;
    try {
      const result = await handler(args);
      isError = result.isError === true;
      return result;
    } finally {
      let summary: Record<string, unknown> | undefined;
      try {
        summary = summarize?.(args);
      } catch {
        summary = undefined;
      }
      logActivity('mcp.tool_call', {
        actor: VISITOR_ACTOR,
        metadata: {
          tool,
          clientName: ctx.clientName,
          clientVersion: ctx.clientVersion,
          durationMs: Date.now() - started,
          isError,
          ...(summary ? { args: summary } : {}),
        },
        request: { ipAddress: ctx.ipAddress, userAgent: ctx.userAgent },
      });
    }
  };
}

/**
 * Identity string returned to MCP clients during the MCP `initialize`
 * handshake. Describes what Reviewdoo is and points clients at the `init`
 * tool, which hands the IDE the full self-check workflow. Kept terse because
 * the detailed, step-by-step guidance lives in the `init` tool response,
 * where it's guaranteed to reach the LLM regardless of how a given client
 * surfaces (or hides) server-level instructions.
 */
const SERVER_INSTRUCTIONS =
  'Reviewdoo is a team knowledge base for code review. It captures the team\'s review checklists distilled from past PR feedback, and exposes them via MCP so a developer can self-check their changes against the team\'s actual standards before opening a pull request. Call the `init` tool to start a guided pre-submit self-check.';

/**
 * Reads the backend's `package.json` version at runtime.
 *
 * `tsconfig.json` sets `rootDir: "src"`, which prevents a static
 * `import pkg from '../../package.json'` because the JSON file lives outside
 * the compile root. Reading it at runtime via `__dirname` works in both
 * `tsx` (source path: `backend/src/mcp/`) and the compiled output
 * (`backend/dist/mcp/`), since `src/` and `dist/` are sibling directories
 * under the backend package — so `../../package.json` resolves to the
 * backend's `package.json` in either case.
 *
 * Falls back to `'1.0.0'` if reading or parsing fails — version reporting
 * is informational and should never block server startup.
 */
function readBackendVersion(): string {
  try {
    const pkgPath = join(__dirname, '..', '..', 'package.json');
    const raw = readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.length > 0) {
      return parsed.version;
    }
  } catch {
    // Fall through to default below.
  }
  return '1.0.0';
}

/**
 * Constructs a configured {@link McpServer} with the Reviewdoo MCP tools
 * registered and wired to the live checklist retrieval service.
 *
 * The server itself is transport-agnostic — the route layer is responsible
 * for binding it to a `StreamableHTTPServerTransport` per request. The
 * server is constructed fresh per call (see `routes/mcp.ts`) so it carries
 * no shared state between requests.
 */
export function buildMcpServer(ctx: McpRequestContext = EMPTY_CONTEXT): McpServer {
  const version = readBackendVersion();
  const config = getConfig();

  const server = new McpServer(
    { name: 'reviewdoo', version },
    { instructions: SERVER_INSTRUCTIONS }
  );

  server.registerTool(
    'init',
    {
      title: 'Start Reviewdoo Self-Check',
      description:
        'Entry point for a pre-submit self-check (run this first, e.g. `@reviewdoo init`). Takes no arguments. Returns step-by-step instructions that walk you through asking the developer which changes to review, collecting the diff, then pulling the relevant team review checklists so they can fix issues before opening a PR.',
      inputSchema: InitInputSchema.shape,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tracked('init', ctx, makeInitHandler(getInitPrompt))
  );

  server.registerTool(
    'get_review_checklists',
    {
      title: 'Get Review Checklists',
      description:
        'Returns the review checklist items relevant to a set of changed files. Code/comment items are matched by language and then narrowed by file pattern (a pattern-scoped item only applies when a changed file matches it); commit-message and general items apply regardless of files and are tagged as such (e.g. `[commit-message]`) so you know what to check them against. Results are ranked most-relevant first (diff-specific before general, higher severity first) and capped at 50 by default. Pass the changed file paths as `{ "files": ["src/app.ts", ...] }`; optionally add `languages` when the language is not obvious from the extension, `version` for the Odoo branch version (e.g. "19.0", "saas-19.1", "master"; inclusive bounds apply to every scope), or `limit` to change the cap. Without version, all ranges are returned; verify restrictions before reporting. Call this using the changed-file list from the diff.',
      inputSchema: GetChecklistsInputSchema.shape,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tracked(
      'get_review_checklists',
      ctx,
      makeGetChecklistsHandler({
        findChecklistsForFiles,
        frontendUrl: config.frontendUrl,
        logger: console,
      }),
      (args) => ({
        fileCount: args.files.length,
        version: args.version ?? null,
        languages: args.languages ?? [],
        limit: args.limit ?? null,
      }),
    )
  );

  // The key is read from App Settings on each call; without one the tool
  // returns an error asking an admin to set it.
  server.registerTool(
    'odoo_fetch_task',
    {
      title: 'Fetch Odoo Task',
      description: FETCH_TASK_DESCRIPTION,
      inputSchema: FetchTaskInputSchema.shape,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    tracked('odoo_fetch_task', ctx, makeFetchTaskHandler(resolveOdooSettings), (args) => ({
      task: args.task,
      attachments: args.attachments ?? true,
    })),
  );

  return server;
}
