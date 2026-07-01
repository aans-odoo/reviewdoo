import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ListTagsInputSchema,
  makeListTagsHandler,
} from './listTagsTool.js';
import {
  GetByTagsInputSchema,
  makeGetByTagsHandler,
} from './getByTagsTool.js';
import {
  GetChecklistsInputSchema,
  makeGetChecklistsHandler,
} from './getChecklistsTool.js';
import { InitInputSchema, makeInitHandler } from './initTool.js';
import {
  findGuidelinesByTagNames,
  listTagsWithCounts,
} from '../services/tagGuidelineService.js';
import { findChecklistsForFiles } from '../services/checklistMatchService.js';

/**
 * Identity string returned to MCP clients during the MCP `initialize`
 * handshake. Describes what Reviewdoo is and points clients at the `init`
 * tool, which hands the IDE the full self-check workflow. Kept terse because
 * the detailed, step-by-step guidance lives in the `init` tool response,
 * where it's guaranteed to reach the LLM regardless of how a given client
 * surfaces (or hides) server-level instructions.
 */
const SERVER_INSTRUCTIONS =
  'Reviewdoo is a team knowledge base for code review. It captures team coding guidelines and review checklists distilled from past PR feedback, and exposes them via MCP so a developer can self-check their changes against the team\'s actual standards before opening a pull request. Call the `init` tool to start a guided pre-submit self-check.';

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
 * Constructs a configured {@link McpServer} with both Reviewdoo MCP tools
 * registered and wired to the live tag-based retrieval service.
 *
 * The server itself is transport-agnostic — the route layer is responsible
 * for binding it to a `StreamableHTTPServerTransport` per request. The
 * server is constructed fresh per call (see `routes/mcp.ts`) so it carries
 * no shared state between requests.
 */
export function buildMcpServer(): McpServer {
  const version = readBackendVersion();

  const server = new McpServer(
    { name: 'reviewdoo', version },
    { instructions: SERVER_INSTRUCTIONS }
  );

  server.registerTool(
    'init',
    {
      title: 'Start Reviewdoo Self-Check',
      description:
        'Entry point for a pre-submit self-check (run this first, e.g. `@reviewdoo init`). Takes no arguments. Returns step-by-step instructions that walk you through asking the developer which changes to review, collecting the diff, then pulling the relevant team guidelines and review checklists so they can fix issues before opening a PR.',
      inputSchema: InitInputSchema.shape,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    makeInitHandler()
  );

  server.registerTool(
    'list_guideline_tags',
    {
      title: 'List Guideline Tags',
      description:
        'Returns every tag this Reviewdoo instance has, with the number of guidelines per tag. Call this first when reviewing code so you know which tag names are valid to pass to `get_guidelines_by_tags`. The synthetic name `__untagged__` represents guidelines with no tags.',
      inputSchema: ListTagsInputSchema.shape,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    makeListTagsHandler({
      listTags: listTagsWithCounts,
      logger: console,
    })
  );

  server.registerTool(
    'get_guidelines_by_tags',
    {
      title: 'Get Guidelines By Tags',
      description:
        'Returns the guidelines associated with the requested tag names (logical OR — a guideline matching any tag is included). Call `list_guideline_tags` first to discover valid tag names. Example input: { "tags": ["javascript", "general"] }. Pass `__untagged__` to retrieve guidelines that have no tags. Tags that do not exist are reported back so you can correct your input.',
      inputSchema: GetByTagsInputSchema.shape,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    makeGetByTagsHandler({
      findGuidelinesByTagNames,
      logger: console,
    })
  );

  server.registerTool(
    'get_review_checklists',
    {
      title: 'Get Review Checklists',
      description:
        'Returns the review checklist items relevant to a set of changed files (matched by file pattern and language), ranked most-relevant first (diff-specific before general, higher severity first) and capped at 50 by default. Pass the changed file paths as `{ "files": ["src/app.ts", ...] }`; optionally add `languages` when the language is not obvious from the extension, or `limit` to change the cap. Call this after fetching guidelines, using the changed-file list from the diff.',
      inputSchema: GetChecklistsInputSchema.shape,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    makeGetChecklistsHandler({
      findChecklistsForFiles,
      logger: console,
    })
  );

  return server;
}
