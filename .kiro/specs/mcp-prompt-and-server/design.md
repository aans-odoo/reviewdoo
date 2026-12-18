# Design Document: MCP Server, Prompt Generation, and Tag-Based Guideline Retrieval

## Overview

This design implements the end-to-end review flow described on the About page. It covers three coordinated changes:

1. A **remote MCP server** mounted at `/mcp` on the existing Express backend, exposing two tools:
   - `list_guideline_tags` — discovery: returns every tag in the system with a guideline count.
   - `get_guidelines_by_tags` — retrieval: returns the guidelines associated with the tag names the IDE picks.

   The server uses Streamable HTTP transport in stateless mode and is unauthenticated.

2. A **rewritten Prompt Generator** structured as an extensible registry of **prompt types**. Each type owns its form fields and its prompt-builder function. This release ships one type — `single-commit-review` — that asks for an optional commit SHA and produces a prompt instructing the IDE to (a) `git show` that commit, (b) call `list_guideline_tags`, (c) pick relevant tags, (d) call `get_guidelines_by_tags`, (e) review the diff. Adding more types later (PR review, working-tree review) is a matter of registering a new entry; no core code changes.

3. A **tag-based retrieval entrypoint** that the MCP delegates to. Pure SQL — no AI provider, no embeddings.

A new **MCP Config page** in the frontend gives developers the JSON snippet to paste into their IDE's MCP configuration in one step.

The design intentionally stays minimal. No auth on `/mcp`, no embeddings on the MCP path, no review-checklist support yet.

### Why these choices

- **Two tools, not one.** Discovery + retrieval is the cleanest split. The IDE doesn't need to be told the tag taxonomy in the prompt — it learns it at runtime via `list_guideline_tags`. As the team adds new tags, no prompt or client change is needed. This matches MCP idioms: cheap discovery tools paired with action tools.
- **Tag-based, not embedding-based.** The About page says guidelines are language-based and the team picks them by file type. Tag filtering does exactly that, and it's a single SQL join. No AI provider call per MCP request, no token budget concerns inside the MCP, no AI Config requirement. Embeddings stay in place for the frontend's semantic search; the MCP simply doesn't use them.
- **Stateless Streamable HTTP transport.** The MCP spec marks Streamable HTTP as the recommended transport for remote servers. Stateless mode (no `sessionIdGenerator`) is the simplest variant; per the SDK docs it's "good for simple API-style servers", which is exactly the shape of these two read-only tools.
- **No auth.** Open endpoint for friction-free IDE setup. Access control is a deployment concern.
- **Don't touch ReviewChecklist or embedding code paths.** The MCP gets its own retrieval module so it doesn't depend on the WIP review-checklist code or on the embedding infrastructure.

## Architecture

### High-level flow

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant FE as Reviewdoo Frontend
    participant BE as Reviewdoo Backend
    participant IDE as AI IDE (MCP Client)
    participant MCP as Reviewdoo MCP (/mcp)
    participant DB as PostgreSQL

    Dev->>FE: Open Prompt Generator
    FE->>BE: POST /api/v1/prompt-generator
    BE-->>FE: { prompt: "...call list_guideline_tags then get_guidelines_by_tags...", metadata }
    Dev->>IDE: Paste prompt
    Note over IDE: IDE has Reviewdoo MCP configured<br/>(URL only, no auth)
    IDE->>IDE: Run git diff, identify changed files
    IDE->>MCP: tools/call list_guideline_tags
    MCP->>DB: SELECT name, COUNT(*) FROM Tag JOIN Guideline ...
    DB-->>MCP: [{ name: "javascript", count: 8 }, ...]
    MCP-->>IDE: Markdown list of tags
    IDE->>IDE: Pick tags matching file types (e.g. ["javascript", "general"])
    IDE->>MCP: tools/call get_guidelines_by_tags { tags: [...] }
    MCP->>DB: SELECT g.* FROM Guideline g JOIN _GuidelineToTag ...
    DB-->>MCP: matched guidelines
    MCP-->>IDE: Markdown rendering of guidelines grouped by severity
    IDE->>Dev: Review findings grouped by severity
```

### Component map

```mermaid
graph TB
    subgraph Backend Express App
        REST[/api/v1/* REST routes/]
        MCP[/mcp Streamable HTTP<br/>NO AUTH]
        APIKEY[apiKeyAuthMiddleware]
        REST --> APIKEY
    end

    subgraph MCP Layer (new)
        MCPHANDLER[mcpServer.ts<br/>creates McpServer<br/>registers both tools]
        MCPROUTE[routes/mcp.ts<br/>POST /mcp handler]
        LIST[listTagsTool.ts<br/>tool handler]
        GET[getByTagsTool.ts<br/>tool handler]
        FMT[formatGuidelines.ts<br/>markdown rendering]
        MCPROUTE --> MCPHANDLER
        MCPHANDLER --> LIST
        MCPHANDLER --> GET
        GET --> FMT
    end

    subgraph Services
        TS[tagGuidelineService.ts<br/>NEW pure SQL]
        EXISTING[retrievalService.ts<br/>guidelineService.ts<br/>UNTOUCHED]
    end

    LIST --> TS
    GET --> TS
    TS --> Prisma
    REST --> EXISTING
    EXISTING --> Prisma

    subgraph Frontend
        PG[PromptGeneratorPage]
        MC[McpConfigPage NEW]
        SB[Sidebar]
        SB --> PG
        SB --> MC
    end
```

### File-level changes

| Path | Status | Purpose |
|------|--------|---------|
| `backend/src/mcp/mcpServer.ts` | new | Builds the `McpServer`, registers both tools. Pure factory — no network code. |
| `backend/src/mcp/listTagsTool.ts` | new | The `list_guideline_tags` tool: input schema (empty), handler. |
| `backend/src/mcp/getByTagsTool.ts` | new | The `get_guidelines_by_tags` tool: input schema (Zod), handler. |
| `backend/src/mcp/formatGuidelines.ts` | new | Pure functions that render tag list and guideline list as deterministic markdown. |
| `backend/src/routes/mcp.ts` | new | Express handler at `POST /mcp`. Per request: instantiate transport+server (stateless) → `transport.handleRequest(req, res, req.body)`. No auth middleware. |
| `backend/src/services/tagGuidelineService.ts` | new | Tag-based retrieval. Two functions: `listTagsWithCounts()` and `findGuidelinesByTagNames(tags)`. Pure SQL via Prisma — no AI calls, no embedding queries. |
| `backend/src/server.ts` | edited | Mount `/mcp` route. Log MCP endpoint at startup. |
| `backend/src/services/promptService.ts` | edited | Replaced with prompt-type registry. Exports `listPromptTypes()` and `generatePrompt({ typeId, input })`. No more `retrieve()` call. |
| `backend/src/services/promptTypes/singleCommitReview.ts` | new | The one prompt type registered in this release. |
| `backend/src/services/promptTypes/index.ts` | new | Registry initialization (imports each type and registers it). |
| `backend/src/types/api.ts` | edited | `PromptRequest` is now `{ typeId, input }`. `PromptResponse.metadata` gains `promptTypeId`, `promptTypeName`, `mcpToolNames`. Adds `PromptTypeDescriptor` shape for the GET endpoint. |
| `backend/src/routes/v1/promptGenerator.ts` | edited | Adds `GET /types`. Updated `POST /` validator to expect `{ typeId, input }`. |
| `backend/package.json` | edited | Add `@modelcontextprotocol/sdk@^1.29.0`. |
| `backend/README.md` | edited | Add MCP section: endpoint URL, two-tool curl examples, deployment note about open endpoint. |
| `frontend/src/pages/PromptGeneratorPage.tsx` | edited | Allow empty PR/branch submission, update metadata strip, add link to MCP Config page. |
| `frontend/src/pages/McpConfigPage.tsx` | new | Static page showing JSON snippets for MCP setup. |
| `frontend/src/App.tsx` | edited | Add `/mcp-config` route. |
| `frontend/src/components/layout/Sidebar.tsx` | edited | Add MCP Config link. Drop "wip" badge from Prompt Generator. |

**Untouched on purpose:** `backend/src/services/retrievalService.ts`, `backend/src/services/guidelineService.ts`, `backend/src/services/embeddingGenerator.ts`, `backend/src/services/sideEffectHandler.ts`, every embedding-related route, the `GuidelineEmbedding` table.

## Components and Interfaces

### 1. `tagGuidelineService.ts` — tag-based retrieval

A new service used only by the MCP layer. Two pure-SQL functions over the existing `Tag` and `Guideline` tables.

```ts
// backend/src/services/tagGuidelineService.ts

export interface TagWithCount {
  name: string;          // tag name, or "__untagged__" for the synthetic bucket
  guidelineCount: number;
}

export interface MatchedGuideline {
  id: string;
  content: string;
  severity: string;
  tags: string[];        // every tag on the guideline, not just the ones queried
}

export interface GuidelinesByTagsResult {
  guidelines: MatchedGuideline[];
  unrecognizedTags: string[];   // tags the caller asked for that don't exist
}

export async function listTagsWithCounts(): Promise<TagWithCount[]>;

export async function findGuidelinesByTagNames(
  tagNames: string[]
): Promise<GuidelinesByTagsResult>;
```

**`listTagsWithCounts` behavior:**

- Returns one entry per `Tag` row, with `guidelineCount` = number of guidelines associated with that tag (via the implicit `_GuidelineToTag` join table).
- Tags with zero guidelines are still listed (count `0`), so the IDE knows they exist but skips them.
- Appends a synthetic entry with name `__untagged__` and count = number of guidelines that have no tags. If that count is 0, the synthetic entry is omitted.
- Sorted alphabetically by `name` in the SQL query so the output is deterministic and the markdown layer doesn't have to re-sort.

Implementation sketch:

```ts
const tagRows = await prisma.tag.findMany({
  select: { name: true, _count: { select: { guidelines: true } } },
  orderBy: { name: 'asc' },
});
const result: TagWithCount[] = tagRows.map(t => ({
  name: t.name,
  guidelineCount: t._count.guidelines,
}));
const untaggedCount = await prisma.guideline.count({ where: { tags: { none: {} } } });
if (untaggedCount > 0) {
  result.push({ name: '__untagged__', guidelineCount: untaggedCount });
}
return result;
```

**`findGuidelinesByTagNames` behavior:**

- Validates input: `tagNames` is an array, every element is a non-empty string after trimming, and tags are de-duplicated (case-sensitive). Trim happens here, not in the tool layer.
- If `__untagged__` is in the list, runs an extra query for guidelines with `tags: { none: {} }`.
- For non-synthetic tags, queries `Guideline` where `tags.some.name` is in the (real) tag-name list.
- Resolves which requested tag names actually exist by querying `Tag` for those names; missing ones go into `unrecognizedTags` (after stripping `__untagged__`, which is always "recognized").
- Includes every guideline's full `tags` array in the result (Prisma `include: { tags: { select: { name: true } } }`).
- De-duplicates guidelines (a guideline matching both `javascript` and `general` appears once).
- Sorts by severity (`critical → major → minor → suggestion → unknown`), then by `id` for stability. Sorting happens in JS after the query because Prisma's `orderBy` on enum severity uses a different order than the LLM-friendly priority order.

The function is fully testable without a live AI provider — it's just SQL.

### 2. `formatGuidelines.ts` — deterministic markdown

Pure rendering functions used by both tool handlers.

```ts
export function formatTagListAsMarkdown(tags: TagWithCount[]): string;
export function formatGuidelinesAsMarkdown(
  guidelines: MatchedGuideline[],
  unrecognizedTags: string[]
): string;
```

**`formatTagListAsMarkdown` output shape:**

```
## Available guideline tags

- css (4 guidelines)
- general (12 guidelines)
- javascript (8 guidelines)
- python (3 guidelines)
- __untagged__ (2 guidelines)

Pick the tags relevant to the changed files, then call `get_guidelines_by_tags` with the chosen tag names.
```

When there are zero tags overall, returns:

```
## Available guideline tags

_No guideline tags exist yet. Add guidelines in Reviewdoo before requesting them via MCP._
```

**`formatGuidelinesAsMarkdown` output shape:**

```
## Guidelines (12 matched)

### CRITICAL

- [javascript, general] Always validate user input before persisting.
- [javascript] Avoid `any` in TypeScript code.

### MAJOR

- [css] Prefer CSS variables over hardcoded values.

[...]

> Tags not found: `pythonn`, `js` — call `list_guideline_tags` to see the actual tag names.
```

The "Tags not found" line is omitted when `unrecognizedTags` is empty. Per-guideline tags are sorted alphabetically (matches the existing tag-based-embedding-updates feature's convention). When the matched list is empty:

```
## Guidelines

_No guidelines match the requested tags: javascript, general._
```

Both functions are pure and deterministic — same input, same output.

### 3. `listTagsTool.ts` and `getByTagsTool.ts` — tool definitions

Each tool is exported as a factory that takes its dependencies via injection, so we can unit-test handlers without a database.

```ts
// listTagsTool.ts
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export const ListTagsInputSchema = z.object({});

export interface ListTagsDeps {
  listTags: () => Promise<TagWithCount[]>;
  logger?: { error: (msg: string, err?: unknown) => void };
}

export function makeListTagsHandler(deps: ListTagsDeps) {
  return async (): Promise<CallToolResult> => {
    try {
      const tags = await deps.listTags();
      return {
        content: [{ type: 'text', text: formatTagListAsMarkdown(tags) }],
      };
    } catch (err) {
      deps.logger?.error('list_guideline_tags failed', err);
      return {
        content: [{ type: 'text', text: 'Internal error listing guideline tags.' }],
        isError: true,
      };
    }
  };
}
```

```ts
// getByTagsTool.ts
export const GetByTagsInputSchema = z.object({
  tags: z.array(
    z.string().trim().min(1, 'tag name cannot be empty').max(200, 'tag name too long')
  ).min(1, 'at least one tag is required').max(100, 'too many tags'),
});

export interface GetByTagsDeps {
  findGuidelinesByTagNames: (tags: string[]) => Promise<GuidelinesByTagsResult>;
  logger?: { error: (msg: string, err?: unknown) => void };
}

export function makeGetByTagsHandler(deps: GetByTagsDeps) {
  return async (
    args: z.infer<typeof GetByTagsInputSchema>
  ): Promise<CallToolResult> => {
    try {
      const result = await deps.findGuidelinesByTagNames(args.tags);
      return {
        content: [{
          type: 'text',
          text: formatGuidelinesAsMarkdown(result.guidelines, result.unrecognizedTags),
        }],
      };
    } catch (err) {
      deps.logger?.error('get_guidelines_by_tags failed', err);
      return {
        content: [{ type: 'text', text: 'Internal error fetching guidelines.' }],
        isError: true,
      };
    }
  };
}
```

Notes:

- Empty-array and oversized-array validation is enforced by the Zod schema, so the SDK rejects bad inputs before our handler runs. The IDE sees the SDK's standard input-validation error, which is informative enough.
- The "at least one tag" message mentions `list_guideline_tags` indirectly via the tool description (next section), since the Zod refinement message goes inside the SDK-formatted error.
- Generic exceptions become `isError: true` with a generic message. We don't surface the raw error message because it could leak DB internals (Requirement 10.4).

### 4. `mcpServer.ts` — McpServer factory

```ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListTagsInputSchema, makeListTagsHandler } from './listTagsTool.js';
import { GetByTagsInputSchema, makeGetByTagsHandler } from './getByTagsTool.js';
import { listTagsWithCounts, findGuidelinesByTagNames } from '../services/tagGuidelineService.js';
import pkg from '../../package.json' with { type: 'json' };

export function buildMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'reviewdoo', version: pkg.version },
    {
      instructions: [
        'Reviewdoo provides curated coding guidelines for AI-assisted code review.',
        'When the user asks to review code:',
        '1. Call `list_guideline_tags` to see what tags this team has defined.',
        '2. Look at the changed files. Pick the tags that match (e.g. `javascript` for .ts/.js, `css` for .css, plus `general` if present).',
        '3. Call `get_guidelines_by_tags` with the chosen tag names.',
        '4. Use the returned guidelines as the basis for your review. Do not invent guidelines.',
      ].join(' '),
    }
  );

  server.registerTool(
    'list_guideline_tags',
    {
      title: 'List Guideline Tags',
      description: 'Returns every tag this Reviewdoo instance has, with the number of guidelines per tag. Call this first when reviewing code so you know which tag names are valid to pass to `get_guidelines_by_tags`. The synthetic name `__untagged__` represents guidelines with no tags.',
      inputSchema: ListTagsInputSchema.shape,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    makeListTagsHandler({ listTags: listTagsWithCounts, logger: console }),
  );

  server.registerTool(
    'get_guidelines_by_tags',
    {
      title: 'Get Guidelines By Tags',
      description: 'Returns the guidelines associated with the requested tag names (logical OR — a guideline matching any tag is included). Call `list_guideline_tags` first to discover valid tag names. Example input: { "tags": ["javascript", "general"] }. Pass `__untagged__` to retrieve guidelines that have no tags. Tags that do not exist are reported back so you can correct your input.',
      inputSchema: GetByTagsInputSchema.shape,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    makeGetByTagsHandler({ findGuidelinesByTagNames, logger: console }),
  );

  return server;
}
```

### 5. `routes/mcp.ts` — Express handler

Stateless mode: per request, instantiate a fresh transport and server, dispose them on response close.

```ts
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcpServer } from '../mcp/mcpServer.js';

const router = Router();

// Intentionally no auth middleware — open endpoint.

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = buildMcpServer();

    res.on('close', () => {
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    if (!res.headersSent) {
      next(err);
    }
  }
});

router.all('/', (_req, res) => {
  res.status(405).json({
    error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST' },
    status: 405,
  });
});

export default router;
```

### 6. `server.ts` — wiring

```ts
// existing
app.use('/api/v1', routes);

// new
import mcpRoutes from './routes/mcp.js';
app.use('/mcp', mcpRoutes);

// startup log
console.log('MCP endpoint mounted at /mcp (open, no auth required)');
```

### 7. `promptService.ts` — prompt-type registry

The current `generatePrompt` is replaced by a small registry-driven design. Each prompt type is a self-contained record:

```ts
// backend/src/services/promptService.ts

import { z } from 'zod';

export interface PromptType<TInput> {
  id: string;                            // stable id, e.g. "single-commit-review"
  name: string;                          // human label for the UI
  description: string;                   // short blurb for the UI
  inputSchema: z.ZodType<TInput>;        // validates the user-supplied input
  build: (input: TInput) => string;      // pure markdown builder
}

export interface PromptTypeDescriptor {
  id: string;
  name: string;
  description: string;
  fields: PromptFieldDescriptor[];       // form-field hints the UI uses
}

export interface PromptFieldDescriptor {
  name: string;                          // input key (matches the schema)
  label: string;                         // form label
  placeholder?: string;
  required: boolean;
  helpText?: string;
}

export interface GeneratePromptArgs {
  typeId: string;
  input: unknown;                        // raw JSON from the request body
}

export interface GeneratePromptResult {
  prompt: string;
  metadata: {
    promptTypeId: string;
    promptTypeName: string;
    mcpToolNames: ['list_guideline_tags', 'get_guidelines_by_tags'];
    tokenCount: number;
    // legacy fields zeroed for FE backward-compat
    reviewChecklistCount: 0;
    guidelineCount: 0;
    truncated: false;
  };
}

export function listPromptTypes(): PromptTypeDescriptor[];
export function generatePrompt(args: GeneratePromptArgs): GeneratePromptResult;
```

The registry is a plain `Map<string, PromptType<unknown>>` populated at module load time from a list of registered types. Only one entry today:

```ts
// backend/src/services/promptTypes/singleCommitReview.ts
import { z } from 'zod';
import type { PromptType } from '../promptService.js';

const SingleCommitReviewInput = z.object({
  commitSha: z.string().trim().min(1).max(200).optional(),
});

type SingleCommitReviewInput = z.infer<typeof SingleCommitReviewInput>;

export const singleCommitReview: PromptType<SingleCommitReviewInput> = {
  id: 'single-commit-review',
  name: 'Single Commit Review',
  description: 'Review the changes introduced by a single commit. Use this for small, focused PRs or for reviewing your own commit before pushing.',
  inputSchema: SingleCommitReviewInput,
  build: ({ commitSha }) => buildSingleCommitReviewPrompt(commitSha),
};
```

`buildSingleCommitReviewPrompt` is pure and deterministic. Output shape:

```
You are reviewing a single commit. Follow the steps below.

## 1. Read the commit
Run: `git show <SHA>` where <SHA> is `<commitSha or HEAD>`.

This shows you:
- The commit message (read it — commit-message guidelines may apply)
- The full diff for the commit
- The list of changed files

## 2. Discover available guideline tags
Call the MCP tool `list_guideline_tags` (no arguments). It returns every tag this team has, with a count per tag.

## 3. Pick relevant tags
Look at the changed files. Map file extensions and project areas to tag names from the list returned in step 2. Heuristics:
- `.js`, `.jsx`, `.ts`, `.tsx` → `javascript` if it exists
- `.css`, `.scss`, `.less` → `css` if it exists
- `.py` → `python` if it exists
- `.html`, `.xml` → `html` or `xml` if present
- Always include `general` if it exists — it covers cross-cutting guidance.
- If tags like `commit-message` exist, include them so the commit message is reviewed too.
- Skip tags that don't exist. Do not invent tag names.

## 4. Fetch the guidelines
Call `get_guidelines_by_tags` with `{ "tags": [<your chosen tag names>] }`.

## 5. Review the commit
For each guideline returned:
- Compare it against the commit's diff and message.
- Flag violations with the guideline's severity.
- Cite the guideline content in each finding.

## 6. Report findings
Group findings by severity (critical → major → minor → suggestion). For each finding include:
- File and line range (or "commit message" for message-level findings)
- The guideline that was violated (quote it)
- A suggested fix

If there are no findings, say so explicitly.
```

Notes:

- The prompt embeds the SHA *literal* (e.g. `abc123`) when supplied; otherwise embeds `HEAD`. No backticks-wrapping shenanigans — just a clean substitution into the `git show` line.
- `generatePrompt` does:
  1. Look up the type by `typeId`. If not found → `ValidationError('unknown prompt type')`.
  2. Run `inputSchema.parse(input)`. If it throws → wrap as `ValidationError`.
  3. Call `build(parsed)` and count tokens.
  4. Return `{ prompt, metadata }`.
- Adding a new type later is a one-file change: create `promptTypes/newType.ts`, register it in the registry init.

### 8. `promptGenerator.ts` route — accept `{ typeId, input }`

The route's request body shape changes:

```ts
// before
{ prNumber?, branchName?, repository?, files?, tokenBudget? }

// after
{ typeId: string; input?: Record<string, unknown> }
```

The route also gains a `GET /api/v1/prompt-generator/types` endpoint that returns `listPromptTypes()` — the UI uses this to render the type selector and the type-specific form fields without hardcoding them.

```ts
// GET /api/v1/prompt-generator/types
res.json({ types: listPromptTypes() });

// POST /api/v1/prompt-generator
const { typeId, input } = req.body;
const result = generatePrompt({ typeId, input: input ?? {} });
res.json(result);
```

The route stays JWT-protected.

### 9. `McpConfigPage.tsx` — frontend

Static page. Two JSON snippets:

**Streamable HTTP (preferred):**

```jsonc
{
  "mcpServers": {
    "reviewdoo": {
      "url": "https://your-reviewdoo-host/mcp"
    }
  }
}
```

**stdio fallback via `mcp-remote`:**

```jsonc
{
  "mcpServers": {
    "reviewdoo": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://your-reviewdoo-host/mcp"]
    }
  }
}
```

The URL placeholder is filled from `window.location.origin + '/mcp'` so it matches whatever host the user is on.

The page also includes:
- A short paragraph linking to `/about` for the flow diagram.
- A "Test connection" button that POSTs `{"jsonrpc":"2.0","method":"tools/list","id":1}` to `/mcp` from the browser (the endpoint is open, so no auth needed). On success it shows the tool count; on failure it shows the response error. Tiny UX win, ~30 lines.

### 10. `Sidebar.tsx`

- Add `MCP Config` (Network icon) → `/mcp-config`.
- Remove `wip: true` badge from Prompt Generator.

### 11. `PromptGeneratorPage.tsx`

The page becomes a thin shell driven by the type registry:

1. On mount, fetches `GET /api/v1/prompt-generator/types`.
2. Renders a `Select` (shadcn) showing each type's `name`. Defaults to the first (and only) entry today. The selector is always visible — when a second type ships, no UI work is needed beyond the registry.
3. Below the selector, dynamically renders the form fields declared by the chosen type's `fields` descriptor. For `single-commit-review` this is a single optional `Commit SHA` text input.
4. The submit handler POSTs `{ typeId, input: <formValues> }`.
5. Removes the existing `prNumber` / `branchName` / `repository` inputs entirely — they're replaced by whatever the chosen type asks for.
6. Metadata strip: `"{typeName} · Calls MCP tools: list_guideline_tags, get_guidelines_by_tags · {tokenCount} tokens"`.
7. Banner above the result card: "Make sure Reviewdoo is configured as an MCP server in your IDE. Set up MCP →" (link to `/mcp-config`).
8. Drops the "wip" badge in the same change.

Field rendering is mechanical: for now we only support text inputs, which is enough for any review type we'd plausibly add (commit SHA, branch name, PR number are all strings). If a future type needs richer input (multi-select tags, file picker), the descriptor's `fields[]` shape can be extended without changing this page's plumbing.

## Data Models

No schema changes. The MCP layer reads existing `Tag`, `Guideline`, and `_GuidelineToTag` (implicit join). No migrations.

## Error Handling

| Scenario | Where caught | Returned to client |
|---------|-------------|--------------------|
| Malformed JSON-RPC | MCP SDK | SDK's standard JSON-RPC error |
| `list_guideline_tags` called with extra fields | Zod (empty schema with passthrough off) | SDK input-validation error |
| `get_guidelines_by_tags` called with empty `tags` | Zod (`min(1)`) | SDK input-validation error mentioning min items |
| `get_guidelines_by_tags` called with too many tags or oversized tag string | Zod | SDK input-validation error |
| `get_guidelines_by_tags` called with tag names that don't exist | tool handler | Successful tool result; `unrecognizedTags` reported in the markdown footer |
| DB error / unknown exception in either tool | tool handler `try/catch` | Tool result `isError: true`, generic message |
| Express body parse error before reaching MCP | existing global error handler | HTTP 400 |
| Prompt route called with invalid `tokenBudget` | `validateBody` | HTTP 400 |

We deliberately convert backend exceptions into tool-level `isError: true` rather than HTTP 5xx — the MCP spec treats the JSON-RPC layer as transport, so a tool failure shouldn't look like a transport failure to the IDE.

## Testing Strategy

`vitest` is already in the project. Three layers:

### Unit tests (no DB, no network)

- **`formatGuidelines.test.ts`** — table-driven tests for both renderers. Covers: empty list, single severity, multiple severities, alphabetical tag ordering, `__untagged__` placement, unrecognized-tags footer, missing-tags-and-results message. Determinism check.
- **`listTagsTool.test.ts`** — handler tests with a mock `listTags` injection. Covers: success with multiple tags, empty tag list, exception → `isError: true`.
- **`getByTagsTool.test.ts`** — handler tests with a mock `findGuidelinesByTagNames` injection. Covers: success with matches, success with `unrecognizedTags`, no matches, exception → `isError: true`.
- **`promptService.test.ts`** — Tests cover: registry exposes `single-commit-review` and only that type; `generatePrompt` with that id returns a prompt containing the literal strings `list_guideline_tags`, `get_guidelines_by_tags`, and either the supplied SHA or `HEAD`; unknown `typeId` raises `ValidationError`; bad input shape raises `ValidationError`; determinism check (same args, same output).

### Service tests (real DB, no network)

- **`tagGuidelineService.test.ts`** — exercises `listTagsWithCounts` and `findGuidelinesByTagNames` against a test database. Covers: tags-with-counts shape, `__untagged__` synthetic bucket, OR-set semantics, dedup across overlapping tags, unrecognized-tag detection.

### Integration tests (Express + SDK, in-process)

- **`mcp.integration.test.ts`** — boots the Express app in-memory (supertest), POSTs JSON-RPC envelopes to `/mcp`. Covers:
  - `tools/list` returns both `list_guideline_tags` and `get_guidelines_by_tags`.
  - `tools/call list_guideline_tags` returns the markdown tag list.
  - `tools/call get_guidelines_by_tags` with a valid tag returns the markdown guideline list.
  - `tools/call get_guidelines_by_tags` with empty array → SDK validation error.
  - 405 on `GET /mcp`.
- The `tagGuidelineService` functions are mocked at this layer so tests don't need a populated DB.

### Manual smoke test (documented, not automated)

- Start the backend.
- `curl -X POST http://localhost:5000/mcp -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","method":"tools/list","id":1}'` should return both tools.
- `curl -X POST http://localhost:5000/mcp -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"list_guideline_tags","arguments":{}},"id":2}'` should return the tag list.
- Configure Reviewdoo in an actual IDE (Antigravity / Kiro) using the JSON from MCP Config Page (URL only), then ask the IDE to review some code. The IDE should call both tools in sequence.

## Correctness Properties

Following the spec workflow's prework step.

### Property reflection

After reviewing all 11 requirements:

- **Redundancy A.** Multiple acceptance criteria say "deterministic markdown output" (3.4, 4.5, 4.6, 6.8). One property covers all: render functions are deterministic. The prompt's determinism is a separate property because it's a different function.
- **Redundancy B.** Requirements 4.3 and 5.2 both specify OR-set semantics for tag matching. One property covers both.
- **Redundancy C.** Requirements 4.4 and 5.5 both specify unrecognized-tag reporting. One property covers both.
- **Non-property requirements.** Auth-shape, transport-shape, file-layout, sidebar-link, README content — all example-based. They get integration tests or manual checks, not generated inputs.

After deduplication, six useful properties remain. The first four are about pure rendering and orchestration; the last two are about the SQL retrieval semantics that are easy to formalize.

### Property 1: Tag-list rendering is deterministic

*For any* list of `TagWithCount` values, calling `formatTagListAsMarkdown` twice with the same input produces byte-identical output.

**Validates:** Requirement 3.4.

### Property 2: Guideline-list rendering is deterministic

*For any* `(guidelines, unrecognizedTags)` pair, calling `formatGuidelinesAsMarkdown` twice produces byte-identical output.

**Validates:** Requirement 4.5, 4.6.

### Property 3: Guideline-list rendering preserves all guideline content

*For any* non-empty list of `MatchedGuideline`, every guideline's `content` substring appears in the rendered markdown output.

**Validates:** the implicit guarantee of `get_guidelines_by_tags` — we don't drop guidelines silently inside the formatter.

### Property 4: Prompt generation is deterministic and names both tools

*For any* `{ typeId: 'single-commit-review', input }`, `generatePrompt` produces byte-identical output across calls AND the output contains the literal substrings `list_guideline_tags`, `get_guidelines_by_tags`, and either the supplied `commitSha` or `HEAD`.

**Validates:** Requirements 6.6, 6.8.

### Property 5: Tag-based retrieval is OR-semantic and de-duplicated

*For any* set of guidelines and any subset of tag names from the system, `findGuidelinesByTagNames(tags)` returns exactly the set of guidelines that have at least one tag in `tags`, with each guideline appearing exactly once.

**Validates:** Requirement 4.3, 5.2.

### Property 6: Tag-based retrieval round-trips unrecognized tags

*For any* call to `findGuidelinesByTagNames(tags)`, every tag name in `tags` either exists in the database OR appears in the result's `unrecognizedTags` list. (`__untagged__` is treated as recognized.) No tag is silently dropped.

**Validates:** Requirement 4.4, 5.5.

### Notes on non-property requirements

- **Requirement 1 (transport, methods).** Integration tests assert HTTP shape.
- **Requirement 2 (no auth).** Integration test calls `/mcp` without any headers and expects success.
- **Requirement 3 (list_guideline_tags).** Integration test plus the property above on rendering.
- **Requirement 4 (get_guidelines_by_tags input/output shape).** Integration tests + Zod schema do the heavy lifting.
- **Requirement 5.6, 5.7 (untouched modules).** Verified by absence: the diff from this feature should not modify `retrievalService.ts`, `embeddingGenerator.ts`, `sideEffectHandler.ts`, or any embedding-related route. A pre-merge check ("git diff --stat" over those paths) is the simplest way to enforce.
- **Requirement 7 (UI).** Manual verification.
- **Requirement 8 (config page).** Manual verification.
- **Requirement 9 (docs).** Reviewer reads the README.
- **Requirement 10 (robustness).** Concrete tests: 405 on GET, oversized tag input rejected by Zod, generic exception in handler returns `isError: true` not 500.
- **Requirement 11 (out of scope).** Negative test: `tools/list` returns exactly two tools, neither named `get_guidelines` nor any review-checklist tool.
