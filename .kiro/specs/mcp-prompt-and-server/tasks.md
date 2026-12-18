# Implementation Plan: MCP Server, Prompt Generation, and Tag-Based Guideline Retrieval

## Overview

This plan breaks the work into six phases, ordered so each builds on the previous:

1. **Tag-based retrieval service** — pure SQL, no AI. Foundation everything MCP depends on.
2. **MCP layer** — server factory, two tools, formatters, Express route. Built on the retrieval service.
3. **Prompt-type registry** — replaces the existing prompt service with an extensible registry. `single-commit-review` is the only registered type.
4. **Frontend: MCP Config page** — static page + sidebar link, can ship independently.
5. **Frontend: Prompt Generator rewrite** — registry-driven UI.
6. **Docs and final wiring** — README, env, startup log, smoke test.

Tasks marked with `*` are optional (property/extra unit tests). Required tasks deliver working code; optional tasks add coverage. Each task lists the requirements it satisfies.

The design intentionally leaves the existing `retrievalService.ts`, `embeddingGenerator.ts`, `sideEffectHandler.ts`, and all `GuidelineEmbedding`-related code untouched. Do not modify them in any task here.

## Tasks

- [x] 1. Add MCP SDK dependency
  - Add `@modelcontextprotocol/sdk` at `^1.29.0` to `backend/package.json` dependencies
  - Run `npm install` in `backend/` and commit the lockfile change
  - Verify the import path `@modelcontextprotocol/sdk/server/mcp.js` resolves (the SDK uses subpath exports)
  - _Requirements: 9.3_

- [ ] 2. Build the tag-based retrieval service
  - [x] 2.1 Create `backend/src/services/tagGuidelineService.ts` with type definitions
    - Define `TagWithCount`, `MatchedGuideline`, and `GuidelinesByTagsResult` interfaces matching the design's "Components and Interfaces > 1" section
    - Export placeholder signatures for `listTagsWithCounts()` and `findGuidelinesByTagNames(tagNames)`
    - _Requirements: 5.1, 5.6_
  - [x] 2.2 Implement `listTagsWithCounts`
    - Query `prisma.tag.findMany` with `_count: { select: { guidelines: true } }`, ordered by `name asc`
    - Map results to `TagWithCount[]`
    - Run a separate `prisma.guideline.count({ where: { tags: { none: {} } } })` for the untagged count
    - Append `{ name: '__untagged__', guidelineCount: N }` only when N > 0
    - Return the deterministic, alphabetically-sorted list (with `__untagged__` last when present)
    - _Requirements: 3.2, 3.3, 3.4, 5.1_
  - [x] 2.3 Implement `findGuidelinesByTagNames`
    - Trim and de-duplicate (case-sensitive) the input array up front
    - Split input into "real tags" and an `includeUntagged` boolean (true if `__untagged__` is present)
    - Query existing tag names: `prisma.tag.findMany({ where: { name: { in: realTags } }, select: { name: true } })`
    - Compute `unrecognizedTags` = realTags not present in the existing-tag query
    - Query guidelines matching ANY existing real tag using `tags: { some: { name: { in: existingRealTags } } }`, including their full tags via `include: { tags: { select: { name: true } } }`
    - If `includeUntagged`, add a second query for guidelines with `tags: { none: {} }` and merge results
    - De-duplicate guidelines by `id`
    - Sort by severity priority (`critical, major, minor, suggestion, other`), then by `id` for stability
    - Return `{ guidelines, unrecognizedTags }`
    - _Requirements: 4.3, 4.4, 5.1, 5.2, 5.3, 5.4, 5.5_
  - [ ]* 2.4 Property test: tag-based retrieval is OR-semantic and de-duplicated
    - **Property 5: OR-semantic + dedup** — for any seeded guidelines and any tag-name subset, `findGuidelinesByTagNames(tags)` returns exactly the set of guidelines having at least one tag in `tags`, each appearing once
    - Use `fast-check` with a generator that builds a small graph of tags and guidelines, seeds them, then asserts the property
    - **Validates: Requirement 4.3, 5.2**
  - [ ]* 2.5 Property test: unrecognized tags are round-tripped
    - **Property 6: unrecognized round-trip** — every tag in the request either exists in the DB OR appears in `unrecognizedTags`. `__untagged__` counts as recognized.
    - **Validates: Requirement 4.4, 5.5**
  - [ ]* 2.6 Unit tests for `listTagsWithCounts`
    - Empty database returns `[]`
    - Database with tags-but-no-guidelines returns counts of 0
    - Database with one untagged guideline returns `__untagged__` last
    - Output is alphabetically sorted by name (excluding `__untagged__`)
    - _Requirements: 3.2, 3.3, 3.4_

- [x] 3. Checkpoint: tag-based retrieval service tests pass
  - Run `npm test -- tagGuidelineService` and confirm green
  - If anything fails, fix before proceeding

- [ ] 4. Build the MCP layer
  - [x] 4.1 Create `backend/src/mcp/formatGuidelines.ts`
    - Export `formatTagListAsMarkdown(tags: TagWithCount[]): string` matching the design's "formatTagListAsMarkdown output shape"
    - Export `formatGuidelinesAsMarkdown(guidelines: MatchedGuideline[], unrecognizedTags: string[]): string` matching the design's output shape (severity-grouped, alphabetical per-guideline tags, "Tags not found" footer when applicable)
    - Both functions are pure; no Prisma, no SDK imports
    - Handle empty inputs with the explicit messages described in the design
    - _Requirements: 3.4, 4.5, 4.6_
  - [ ]* 4.2 Property test: formatters are deterministic
    - **Property 1: tag-list rendering deterministic** — `formatTagListAsMarkdown(x) === formatTagListAsMarkdown(x)`
    - **Property 2: guideline-list rendering deterministic** — same input twice yields byte-identical output
    - **Validates: Requirement 3.4, 4.5, 4.6**
  - [ ]* 4.3 Property test: formatter preserves all guideline content
    - **Property 3: content preserved** — for any non-empty guideline list, every guideline's `content` substring appears in the rendered markdown
    - **Validates: implicit get_guidelines_by_tags guarantee**
  - [ ]* 4.4 Unit tests for formatters
    - `formatTagListAsMarkdown`: empty list, list with `__untagged__`, list with mixed counts
    - `formatGuidelinesAsMarkdown`: empty matches with non-empty `unrecognizedTags`, multiple severities, alphabetical per-guideline tag ordering, no-unrecognized footer-omission
    - _Requirements: 3.4, 4.5, 4.6_
  - [x] 4.5 Create `backend/src/mcp/listTagsTool.ts`
    - Export `ListTagsInputSchema = z.object({})` (Zod object with no fields)
    - Export `ListTagsDeps` interface with `listTags: () => Promise<TagWithCount[]>` and optional logger
    - Export `makeListTagsHandler(deps)` returning a handler that calls `deps.listTags()`, formats with `formatTagListAsMarkdown`, returns `{ content: [{ type: 'text', text }] }`
    - On thrown error: log via `deps.logger?.error`, return `{ content: [{ type: 'text', text: 'Internal error listing guideline tags.' }], isError: true }`
    - _Requirements: 3.1, 3.5, 3.6, 3.7, 10.4_
  - [x] 4.6 Create `backend/src/mcp/getByTagsTool.ts`
    - Export `GetByTagsInputSchema = z.object({ tags: z.array(z.string().trim().min(1).max(200)).min(1).max(100) })`
    - Export `GetByTagsDeps` interface with `findGuidelinesByTagNames: (tags: string[]) => Promise<GuidelinesByTagsResult>` and optional logger
    - Export `makeGetByTagsHandler(deps)` returning a handler that calls `deps.findGuidelinesByTagNames(args.tags)`, formats via `formatGuidelinesAsMarkdown`, returns `{ content: [{ type: 'text', text }] }`
    - On thrown error: log, return `isError: true` with generic message
    - _Requirements: 4.1, 4.2, 4.5, 4.7, 4.9, 10.4, 10.6_
  - [ ]* 4.7 Unit tests for tool handlers
    - `listTagsTool`: success path, exception path returns `isError: true`
    - `getByTagsTool`: success with all-recognized tags, success with mix of recognized + unrecognized (footer present), success with empty matches (correct message), exception returns `isError: true`
    - _Requirements: 3.6, 4.4, 4.9, 10.4_
  - [x] 4.8 Create `backend/src/mcp/mcpServer.ts`
    - Import `McpServer` from `@modelcontextprotocol/sdk/server/mcp.js`
    - Import the two tool factories and the retrieval service
    - Read backend version from `package.json` (use `with { type: 'json' }` import attribute as shown in the design)
    - Export `buildMcpServer(): McpServer` that:
      - Constructs `new McpServer({ name: 'reviewdoo', version }, { instructions: <multi-step instructions from design> })`
      - Registers `list_guideline_tags` with the title, description, `ListTagsInputSchema.shape`, annotations `{ readOnlyHint: true, idempotentHint: true }`
      - Registers `get_guidelines_by_tags` with the title, description (including the example tag list), `GetByTagsInputSchema.shape`, annotations
      - Wires each tool to its handler with the real service functions injected
    - _Requirements: 1.1, 1.6, 1.7, 3.1, 3.7, 4.1, 4.10, 11.1_
  - [x] 4.9 Create `backend/src/routes/mcp.ts`
    - Import the SDK's `StreamableHTTPServerTransport` from `@modelcontextprotocol/sdk/server/streamableHttp.js`
    - Express router with NO auth middleware
    - `POST /` handler: instantiate fresh transport (`sessionIdGenerator: undefined`) + server per request, attach `res.on('close', ...)` to call `transport.close()` and `server.close()`, then `await server.connect(transport)` and `await transport.handleRequest(req, res, req.body)`
    - Wrap in try/catch; only call `next(err)` if `!res.headersSent`
    - `router.all('/', ...)` after the POST handler returns 405 with `{ error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST' }, status: 405 }`
    - _Requirements: 1.1, 1.2, 1.3, 1.5, 2.1, 10.1, 10.3_
  - [x] 4.10 Mount the MCP route in `backend/src/server.ts`
    - Import `mcpRoutes from './routes/mcp.js'`
    - Add `app.use('/mcp', mcpRoutes)` after `app.use('/api/v1', routes)` and before `app.use(errorHandler)`
    - Add startup log: `console.log('MCP endpoint mounted at /mcp (open, no auth required)')` after `app.listen(...)`
    - _Requirements: 1.5, 9.4_

- [x] 5. Checkpoint: MCP tools work end-to-end via curl
  - Start the backend (`npm run dev` in `backend/`)
  - Run `curl -X POST http://localhost:5000/mcp -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","method":"tools/list","id":1}'` and confirm both `list_guideline_tags` and `get_guidelines_by_tags` appear
  - Run `curl -X POST http://localhost:5000/mcp -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"list_guideline_tags","arguments":{}},"id":2}'` and confirm a tag list comes back
  - If anything fails, debug before proceeding

- [ ] 6. Integration test for the MCP route
  - [x] 6.1 Add `supertest` as a dev dependency if not already present
    - Add `supertest` and `@types/supertest` to `backend/package.json` devDependencies
    - Run `npm install`
  - [x] 6.2 Refactor `backend/src/server.ts` to export the configured Express `app` without calling `app.listen` at import time
    - Move the `app.listen(...)` call into a guarded block: `if (process.env.NODE_ENV !== 'test')` or into a `start()` function called from a separate entry file
    - Pick whichever pattern leaves the dev/prod startup behavior unchanged. Document the choice in a code comment
    - _Requirements: 1.5_
  - [x] 6.3 Create `backend/src/mcp/mcp.integration.test.ts`
    - Mock `tagGuidelineService` so tests don't need a populated DB
    - Test 1: `POST /mcp` with `tools/list` returns both tools and exactly two
    - Test 2: `POST /mcp` with `tools/call list_guideline_tags` returns a markdown response
    - Test 3: `POST /mcp` with `tools/call get_guidelines_by_tags { tags: ["javascript"] }` returns a markdown response
    - Test 4: `POST /mcp` with `tools/call get_guidelines_by_tags { tags: [] }` returns an SDK validation error (Zod min(1))
    - Test 5: `GET /mcp` returns 405 with the expected error body
    - Test 6: negative — neither `get_guidelines` nor any review-checklist tool is registered (covers Req 11)
    - _Requirements: 1.1, 1.3, 1.4, 2.1, 4.2, 10.1, 11.1, 11.3_

- [x] 7. Checkpoint: integration tests pass
  - Run `npm test -- mcp.integration` and confirm all six tests pass

- [ ] 8. Build the prompt-type registry
  - [x] 8.1 Create the registry skeleton in `backend/src/services/promptService.ts`
    - Replace the existing file's contents (after committing a backup or noting the old logic in the PR description for reviewers)
    - Define interfaces: `PromptType<TInput>`, `PromptTypeDescriptor`, `PromptFieldDescriptor`, `GeneratePromptArgs`, `GeneratePromptResult` per the design
    - Implement an internal `Map<string, PromptType<unknown>>` registry
    - Export `registerPromptType(type)` (used by the registry init), `listPromptTypes()`, and `generatePrompt(args)`
    - `generatePrompt`:
      1. Look up by `typeId`; if missing, throw `ValidationError('Unknown prompt type: ...')`
      2. Run `inputSchema.parse(input)`; on Zod error, throw `ValidationError(error.message)`
      3. Build markdown via `type.build(parsed)`
      4. Compute `tokenCount` via existing `countTokens()`
      5. Return `{ prompt, metadata: { promptTypeId, promptTypeName, mcpToolNames, tokenCount, reviewChecklistCount: 0, guidelineCount: 0, truncated: false } }`
    - _Requirements: 6.1, 6.2, 6.8, 6.9, 6.10_
  - [x] 8.2 Create `backend/src/services/promptTypes/singleCommitReview.ts`
    - Define `SingleCommitReviewInput = z.object({ commitSha: z.string().trim().min(1).max(200).optional() })`
    - Implement `buildSingleCommitReviewPrompt(commitSha?: string)` returning the full markdown shown in the design's "promptService.ts — prompt-type registry" section
    - The function substitutes the literal SHA when supplied, otherwise `HEAD`
    - Export the `PromptType<SingleCommitReviewInput>` value with id `single-commit-review`, name `Single Commit Review`, description per the design, `inputSchema`, and `build`
    - Also export the `fields` array for the descriptor: one entry — `{ name: 'commitSha', label: 'Commit SHA', placeholder: 'leave blank for HEAD', required: false, helpText: '...' }`
    - _Requirements: 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 7.3, 7.4_
  - [x] 8.3 Create `backend/src/services/promptTypes/index.ts` (registry init)
    - Import `singleCommitReview` and call `registerPromptType(singleCommitReview)`
    - Wire the descriptor (id/name/description/fields) so `listPromptTypes()` returns it
    - This file is imported once by `promptService.ts` (or by the route) to populate the registry on module load
    - _Requirements: 6.1, 6.2_
  - [x] 8.4 Update `backend/src/types/api.ts`
    - Replace the old `PromptRequest` with: `interface PromptRequest { typeId: string; input?: Record<string, unknown> }`
    - Update `PromptResponse.metadata` per the design: add `promptTypeId`, `promptTypeName`, `mcpToolNames`; keep zeroed `reviewChecklistCount`, `guidelineCount`, `truncated`; keep `tokenCount`
    - Add `interface PromptTypeDescriptor` and `interface PromptFieldDescriptor` matching the service-layer shapes (so the frontend can import them)
    - _Requirements: 6.1, 6.9, 6.10_
  - [x] 8.5 Update `backend/src/routes/v1/promptGenerator.ts`
    - Add `GET /types` route returning `{ types: listPromptTypes() }` (still JWT-protected)
    - Replace the body validator: require `typeId: string`; `input` is optional (default `{}`)
    - Update the POST handler to call `generatePrompt({ typeId, input })`
    - Remove the old `validatePromptBody` checks for `prNumber`/`branchName`
    - _Requirements: 6.1, 7.1, 7.4_
  - [ ]* 8.6 Property + unit tests for prompt service
    - **Property 4: deterministic + names tools** — for any valid `{typeId: 'single-commit-review', input}`, output is byte-identical across calls AND contains `list_guideline_tags`, `get_guidelines_by_tags`, and either the supplied SHA or `HEAD`
    - Unit: `listPromptTypes()` returns exactly one entry with id `single-commit-review`
    - Unit: unknown `typeId` raises `ValidationError`
    - Unit: bad input shape raises `ValidationError` with the Zod message
    - **Validates: Requirement 6.1, 6.4, 6.6, 6.8**

- [x] 9. Checkpoint: prompt service tests pass
  - Run `npm test -- promptService promptTypes` and confirm green
  - Manually hit `GET /api/v1/prompt-generator/types` (with a valid JWT) and confirm the JSON shape

- [ ] 10. Build the MCP Config page (frontend)
  - [x] 10.1 Create `frontend/src/pages/McpConfigPage.tsx`
    - Static page that renders two `<Card>` sections, one per JSON snippet (Streamable HTTP and stdio fallback via `mcp-remote`)
    - Compute the URL at runtime: `const mcpUrl = window.location.origin + '/mcp'`
    - Render each JSON snippet inside a `<pre>` with a copy button (reuse the copy pattern from `PromptGeneratorPage`)
    - Above the snippets, a one-paragraph blurb that links to `/about`
    - Below the snippets, a "Test connection" button that POSTs `{"jsonrpc":"2.0","method":"tools/list","id":1}` to `/mcp` (no auth headers) and shows either "Connected — N tools available" or the response error
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.7_
  - [x] 10.2 Wire the route in `frontend/src/App.tsx`
    - Inside the protected `<Route element={<DashboardLayout />}>` group, add `<Route path="/mcp-config" element={<McpConfigPage />} />`
    - Import `McpConfigPage`
    - _Requirements: 8.1, 8.7_
  - [x] 10.3 Add the sidebar link in `frontend/src/components/layout/Sidebar.tsx`
    - Add a new entry `{ to: '/mcp-config', label: 'MCP Config', icon: Network }` to `navItems`, placed next to Prompt Generator
    - Import `Network` from `lucide-react` if not already imported
    - Remove the `wip: true` flag from the Prompt Generator entry in the same change
    - _Requirements: 7.8, 8.6_

- [ ] 11. Rewrite the Prompt Generator page (frontend)
  - [x] 11.1 Replace `frontend/src/pages/PromptGeneratorPage.tsx` with the registry-driven version
    - On mount, call `api.get('/prompt-generator/types')` and store the descriptor list
    - Render a `<Select>` (shadcn) showing each type's `name`, defaulting to the first entry
    - Below the selector, render a dynamic form: for each `field` in the chosen type's descriptor, render a `<Input>` (text type) with the field's label, placeholder, helpText
    - Submit handler: POST `{ typeId: selectedTypeId, input: <formValues> }` to `/prompt-generator`
    - Result card: copyable `<pre>` with the prompt text, copy button (preserve existing pattern)
    - Metadata strip text: `"{promptTypeName} · Calls MCP tools: list_guideline_tags, get_guidelines_by_tags · {tokenCount} tokens"`
    - Above the result card, a banner: "Make sure Reviewdoo is configured as an MCP server in your IDE." with a "Set up MCP →" link to `/mcp-config`
    - Remove the existing PR Number / Branch Name / Repository inputs entirely
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7_
  - [x] 11.2 Handle empty / loading / error states
    - While the type list is loading, show a spinner
    - If the type list is empty (shouldn't happen, but defensive), show a friendly message
    - If the POST fails with a `VALIDATION_ERROR`, surface the error message under the form
    - _Requirements: 7.1, 7.5_

- [x] 12. Checkpoint: end-to-end frontend smoke
  - Start backend and frontend dev servers
  - Visit `/mcp-config`, confirm both JSON snippets display with the correct host URL
  - Click "Test connection", confirm it returns success
  - Visit `/prompt-generator`, confirm the type selector shows "Single Commit Review", confirm the form has only a Commit SHA field
  - Submit with the field empty, confirm the prompt mentions `HEAD`
  - Submit with a SHA filled in, confirm the prompt embeds that SHA
  - Confirm the metadata strip shows the type name and the two MCP tool names
  - Confirm "wip" badge is gone from the sidebar Prompt Generator entry
  - Confirm sidebar shows MCP Config entry

- [ ] 13. Documentation and final wiring
  - [x] 13.1 Update `backend/README.md`
    - Add a "## MCP Server" section documenting:
      - The endpoint URL (`POST /mcp`)
      - That it is open / unauthenticated, and the deployment recommendation to firewall it if exposed publicly
      - Two `curl` examples: `tools/list` and `tools/call list_guideline_tags`
      - A pointer to the official MCP TypeScript SDK docs
    - _Requirements: 9.1, 10.7_
  - [x] 13.2 Confirm `backend/.env.example` is unchanged
    - Verify the existing `API_KEY` entry is still documented as belonging to the REST Retrieval API only — no edits needed unless the comment misleadingly references MCP
    - _Requirements: 9.2_
  - [x] 13.3 Verify "untouched" guarantees on the embedding side
    - `git diff` over `backend/src/services/retrievalService.ts`, `backend/src/services/embeddingGenerator.ts`, `backend/src/services/sideEffectHandler.ts`, and the existing semantic-search route should show no changes from this feature
    - If anything in those files changed, revert (this guarantees Requirement 5.6, 5.7)
    - _Requirements: 5.6, 5.7, 11.3_

- [ ] 14. Final checkpoint
  - [x] 14.1 Run the full backend test suite
    - `npm test` in `backend/`, confirm all green
  - [ ]* 14.2 Manual end-to-end with a real IDE
    - Configure Reviewdoo MCP in an actual IDE (Antigravity / Kiro / Codex) using the JSON from MCP Config Page
    - Generate a prompt for a real commit on this repo
    - Paste into the IDE
    - Confirm the IDE calls both MCP tools in order and produces a review
  - [x] 14.3 Final review
    - Confirm all required requirements (1-11, excluding the explicit out-of-scope items) are addressed
    - Confirm no embedding-related code paths were touched
    - Ask the user if any concerns remain before merging

## Notes

- Tasks marked with `*` are optional; skip them for a faster MVP. The required tasks alone deliver working code.
- Each task references the requirements it satisfies for traceability.
- Checkpoints (tasks 3, 5, 7, 9, 12) are explicit gates — do not proceed past one until its tests pass.
- The implementation order is bottom-up: retrieval service → MCP layer → prompt service → frontend.
- The MCP Config page (phase 4) and the Prompt Generator rewrite (phase 5) can be parallelized after phase 3 completes.
- Do NOT modify any of the embedding-related modules listed under "untouched" in the design. The frontend's semantic-search endpoint must remain functional after this feature ships.
- Prefer registering new prompt types in `promptTypes/index.ts` over adding code to `promptService.ts` — that's the extensibility seam.
