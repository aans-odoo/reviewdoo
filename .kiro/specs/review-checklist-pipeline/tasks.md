# Implementation Plan: Review Checklist Pipeline

## Overview

This plan rebuilds the review checklist ingestion pipeline on top of the existing Reviewdoo codebase. Tasks are ordered foundation-first: schema and migrations, then the platform adapter boundary, then the gate and pipeline, then the user-facing surfaces. Each task references specific requirements for traceability.

The current `processingPipeline.ts`, `webhooks.ts`, and `historicalIngestion.ts` will be rewritten — the old "first active admin" hack and the AI-only-no-gate flow are being replaced. Existing `ReviewChecklist`, `Reference`, and the embedding tables are kept; the existing semantic search and CRUD on review checklists are unchanged.

Tests marked with `*` are optional for MVP and can be backfilled.

## Tasks

- [x] 1. Schema, migrations, and shared types
  - [x] 1.1 Add new Prisma models and modify existing ones
    - Add `WebhookDelivery`, `RejectedComment`, `IngestionEvent`, `IngestionGitHubConfig`, `IngestionAIConfig` models to `backend/prisma/schema.prisma`
    - Add `cursor: Json?` to `IngestionLog`
    - Add `events: IngestionEvent[]` reverse relation to `IngestionLog`
    - Add nullable `externalCommentId`, `commentKind`, `contentHash` to `Reference`
    - Add `ingestionProcessingFor` and `ingestionEmbeddingFor` reverse relations to `AIModelConfig`
    - _Requirements: 6.5, 10.1, 10.3, 13.1, 16.1_

  - [x] 1.2 Generate migration with raw SQL partial unique index
    - Run `npx prisma migrate dev --create-only --name add_pipeline_tables`
    - Edit the generated SQL to add: `CREATE UNIQUE INDEX reference_external_id_kind_unique ON "Reference" ("externalCommentId", "commentKind") WHERE "externalCommentId" IS NOT NULL AND "commentKind" IS NOT NULL;`
    - Apply the migration
    - _Requirements: 10.1, 16.1, 16.2_

  - [x] 1.3 Define platform adapter types
    - Create `backend/src/platforms/types.ts` exporting `CommentKind`, `RawComment`, `CommentPage`, `PullRequestRef`, `PRSearchPage`, `RateLimitInfo`, `AdapterRequestContext`, `WebhookParseResult`, `PlatformAdapter`
    - Create `backend/src/platforms/registry.ts` with `getAdapter(platform)` and a single registered `'github'` entry
    - _Requirements: 19.1, 19.2, 19.4_

  - [x] 1.4 Update `backend/src/types/domain.ts` with pipeline-specific types
    - Add `Verdict = 'save' | 'merge' | 'discard'`, `VerdictReason` union, `QualificationVerdict`, `PipelineOutcome`
    - Replace the existing `RawCommentInput` with the new `RawComment` from `platforms/types.ts` (re-export for back-compat)
    - _Requirements: 7.1, 8.1_

  - [x] 1.5 Add new env vars to config loader
    - Update `backend/src/config/index.ts` to load `INGESTION_DEDUP_SIMILARITY_THRESHOLD` (default 0.92, validated 0 < x < 1), `INGESTION_HISTORICAL_PAGE_SIZE` (default 100), `INGESTION_HISTORICAL_MAX_RETRIES` (default 3), `INGESTION_PIPELINE_RETRIES` (default 3), `INGESTION_POLLING_INTERVAL_MIN` (default 10), `INGESTION_POLLING_LOOKBACK_BUFFER_MIN` (default 60), `INGESTION_POLLING_ENABLED` (default `true`)
    - Update `backend/.env.example` with all of the above plus a comment about `WEBHOOK_SECRET` being optional and only needed if the operator has repo-admin on GitHub
    - _Requirements: 17.1, 17.5, 17.6_

  - [x] 1.6 Add `Author.pollingPaused` column
    - Add `pollingPaused Boolean @default(false)` to the `Author` model in `backend/prisma/schema.prisma`
    - Include in the migration generated in task 1.2 or follow up with a small additive migration
    - _Requirements: 6.11_

- [x] 2. AI provider extension for classifier
  - [x] 2.1 Add `classifyComment` to `AIProvider` interface
    - Update `backend/src/providers/aiProvider.ts` interface with `classifyComment(prompt: string): Promise<{ classification: string; confidence: number; reason: string }>`
    - _Requirements: 8.3, 8.6_

  - [x] 2.2 Implement `classifyComment` in Gemini provider
    - In `backend/src/providers/geminiProvider.ts`, add a method that calls `:generateContent` with `temperature: 0` and a JSON-only response, parsing the strict shape `{ classification, confidence, reason }`
    - On parse failure or schema mismatch, throw `AIProviderError`
    - _Requirements: 8.3, 8.6_

  - [x] 2.3 Implement `classifyComment` in OpenRouter provider
    - In `backend/src/providers/openRouterProvider.ts`, add the equivalent method using `/chat/completions` with `temperature: 0`
    - _Requirements: 8.3, 8.6_

  - [ ]* 2.4 Unit test classifier JSON parsing for both providers
    - Table-driven tests covering valid response, malformed JSON, missing fields, out-of-range confidence
    - _Requirements: 8.3_

- [x] 3. Ingestion configurations
  - [x] 3.1 Implement `IngestionGitHubConfig` service
    - Create `backend/src/services/ingestionGitHubConfigService.ts` with `getConfig`, `upsertConfig`, `getAdapterRequestContext`
    - `upsertConfig` calls `adapter.validateCredential(ctx)` before persisting; on HTTP ≥ 400 throws `ValidationError` with the platform's error message
    - Encrypt the credential with the existing AES-256-GCM utility before storage
    - Never return the plaintext credential in any response
    - _Requirements: 1.1, 1.2, 1.3, 1.6_

  - [x] 3.2 Implement `IngestionAIConfig` service
    - Create `backend/src/services/ingestionAIConfigService.ts` with `getConfig`, `upsertConfig`, `getProcessingProvider`, `getEmbeddingProvider`, `getHealth`
    - On `getProcessingProvider` / `getEmbeddingProvider`: load referenced `AIModelConfig`, verify usage type matches and the owning user is `role=admin && isActive=true`; otherwise throw `ServiceUnavailableError('missing_ingestion_ai_config')`
    - `getHealth` returns `{ ok, missing }` without throwing — used by the dashboard banner
    - _Requirements: 2.1, 2.3, 2.4, 2.6_

  - [x] 3.3 Create routes for ingestion configs (admin-only)
    - Create `backend/src/routes/v1/ingestionGitHubConfig.ts` with `GET /` and `PUT /` and a `POST /test` that re-runs `validateCredential`
    - Create `backend/src/routes/v1/ingestionAIConfig.ts` with `GET /`, `PUT /`, and `GET /health`
    - Wire both into `backend/src/routes/index.ts` under `/api/v1/ingestion/github-config` and `/api/v1/ingestion/ai-config`
    - All routes use `authMiddleware` + `requireRole('admin')`
    - _Requirements: 1.7, 1.8, 2.6, 2.7, 2.8_

  - [ ]* 3.4 Property test for ingestion config credential round-trip
    - Encrypt → store → decrypt → use; assert plaintext is never returned in API responses
    - _Requirements: 1.2, 1.3_

- [x] 4. GitHub platform adapter
  - [x] 4.1 Implement low-level GitHub HTTP client with rate-limit handling
    - Create `backend/src/platforms/github/client.ts` exposing a `request(method, url, ctx)` helper that adds the auth header, parses the `Link` header for pagination, and reads `X-RateLimit-Remaining` / `X-RateLimit-Reset`
    - On `403` with `X-RateLimit-Remaining: 0`, throw a typed `RateLimitError(resetAt: Date)`
    - On `5xx` or network errors, retry up to `INGESTION_HISTORICAL_MAX_RETRIES` times with exponential backoff starting at 1s
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_

  - [x] 4.2 Implement `validateUser` and `validateCredential`
    - Create `backend/src/platforms/github/index.ts` partial implementation
    - `validateUser(username)` calls `GET /users/{username}`, returns `{ exists, isBot: user.type === 'Bot' }`
    - `validateCredential` calls `GET /user` (PAT) or `GET /app/installations/{id}` (App), returns `{ ok, identity, error }`
    - _Requirements: 1.6, 3.2_

  - [x] 4.3 Implement `searchPullRequestsByAuthor`
    - Calls `GET /search/issues?q=author:{username}+type:pr&page={n}&per_page={INGESTION_HISTORICAL_PAGE_SIZE}` with cursor encoding the page number
    - Returns `PRSearchPage { pullRequests, nextCursor }` where each entry contains `owner`, `repo`, `number`, `prAuthorUsername`, `prUrl`
    - Filters out PRs whose `repository_url` is not in `ctx.allowedScopes` when `allowedScopes` is non-empty
    - _Requirements: 4.1, 4.4_

  - [x] 4.4 Implement `fetchCommentsForPR` for all three comment kinds
    - Create `backend/src/platforms/github/comments.ts` with three internal fetchers: `fetchReviewBodies`, `fetchReviewComments`, `fetchIssueComments`
    - All return `RawComment` shaped data; `commentKind` is set per fetcher; `commentAuthorIsBot` is derived from the API's `user.type`
    - `prAuthorUsername` comes from the parent `PullRequestRef` (we already know it from search results, so we pass it in)
    - The pipeline-level filter — skipping comments where `commentAuthorUsername === prAuthorUsername` — is enforced by the historical fetcher caller, not the adapter, to keep the adapter mechanical
    - _Requirements: 4.2, 4.3_

  - [x] 4.5 Implement webhook signature verification and delivery ID extraction
    - Create `backend/src/platforms/github/webhook.ts` with `verifyWebhookSignature(headers, rawBody)` using HMAC-SHA-256 and constant-time comparison against `X-Hub-Signature-256`
    - `getDeliveryId(headers)` returns `headers['x-github-delivery']` or `null`
    - Reads `WEBHOOK_SECRET` from env on each call
    - _Requirements: 6.2, 6.4, 6.7_

  - [x] 4.6 Implement `parseWebhookPayload` for the three event types
    - Handles `pull_request_review`, `pull_request_review_comment`, `issue_comment` (filtered to `pull_request != null`)
    - Returns `{ kind: 'comment_created' | 'comment_edited' | 'comment_deleted' | 'ignored', ... }` based on the `action` field
    - For `created`: returns `RawComment` with all fields populated; `commentKind` is set from event type
    - For `edited`: same as created plus `previousContentHash` if available from `changes.body.from`
    - For `deleted`: returns `{ externalCommentId, commentKind }` only
    - For events with action `submitted` (review submission), maps to `comment_created` with `commentKind: 'pr_review_body'`
    - _Requirements: 6.1, 6.8, 11.1, 11.4, 11.5_

  - [x] 4.7 Implement GitHub URL parser for backfill
    - In `backend/src/platforms/github/index.ts`, add `parseCommentUrl(url)` matching `/pull/(\d+)#discussion_r(\d+)` → `review_comment`, `/pull/(\d+)#pullrequestreview-(\d+)` → `pr_review_body`, `/pull/(\d+)#issuecomment-(\d+)` → `issue_comment`
    - Returns `{ externalCommentId, commentKind } | null`
    - _Requirements: 16.3_

  - [x] 4.8 Wire adapter into registry
    - Export the assembled adapter from `backend/src/platforms/github/index.ts` as `gitHubAdapter`
    - Already imported in `registry.ts` from task 1.3; verify the export is complete
    - _Requirements: 19.4_

  - [ ]* 4.9 Unit tests for adapter parsing
    - Webhook signature verification with known good/bad fixtures
    - URL parser table tests covering all three patterns + invalid cases
    - Webhook payload parsing for each event type with recorded GitHub fixtures
    - _Requirements: 6.2, 6.8, 11.1, 16.3_

- [x] 5. Qualification gate
  - [x] 5.1 Implement deterministic rule layer
    - Create `backend/src/services/qualificationGate.ts` exporting `GATE_VERSION = 'gate-v1'`
    - Implement deterministic rules in order: bot author, self-comment by PR author, too short, approval-only, acknowledgement reply (review_thread_reply only), question-only with imperative-verb whitelist, empty after normalization
    - Each rule is a pure function over the normalized `RawComment` returning `{ verdictReason, verdictConfidence } | null`
    - _Requirements: 8.1, 8.2_

  - [x] 5.2 Implement AI classifier fallback
    - Add the classifier prompt template (from design doc, with `<COMMENT_KIND>` and `<BODY>` placeholders)
    - Call `processingProvider.classifyComment(prompt)`
    - Map response: `generalizable_insight + confidence ≥ 0.6` → `{ verdict: 'save', verdictReason: 'generalizable_insight' }`; anything else or low confidence → `{ verdict: 'discard', verdictReason: classification }`
    - Set `gateVersion: GATE_VERSION` and `source: 'deterministic' | 'ai'` on every verdict
    - _Requirements: 8.3, 8.4, 8.5, 8.6, 8.8_

  - [x] 5.3 Export `makeQualificationGate(deps)` factory
    - Factory takes `{ processingProvider: () => Promise<AIProvider> }` and returns the classify function
    - This allows the pipeline (and tests) to inject providers without coupling the gate to `ingestionAIConfigService`
    - _Requirements: 7.1_

  - [ ]* 5.4 Property tests for the gate
    - **Property 2: Verdict Determinism** — same comment + same gate version → same verdict (mock provider returns deterministic responses)
    - **Property 3: Gate Side-Effect Containment** — every discard verdict produces `{ verdict: 'discard', verdictReason }` and the gate has no side effects
    - Table-driven coverage of all six deterministic rules
    - _Requirements: 8.6, 18.2, 18.3_

- [x] 6. Ingestion events service
  - [x] 6.1 Implement event emitter
    - Create `backend/src/services/ingestionEventService.ts` with `emit(input)` that writes an `IngestionEvent` row, swallows errors, and logs failures via `console.error`
    - Define the `EventKind` union per the design doc
    - _Requirements: 12.1, 12.2_

  - [x] 6.2 Implement events list query
    - Add `listEvents(logId, params)` returning paginated events ordered by `createdAt ASC`, filterable by `kind`
    - _Requirements: 12.4_

  - [x] 6.3 Add events route under ingestion logs
    - Add `GET /:id/events` to `backend/src/routes/v1/ingestionLogs.ts` (session-authenticated)
    - _Requirements: 12.4, 12.5_

- [x] 7. Pipeline rewrite
  - [x] 7.1 Rewrite `processingPipeline.ts` around the gate
    - Replace the existing `processComment` export with a new `makePipeline(deps)` factory returning `processRawComment(input)` and a `processQualifiedComment(comment, ingestionLogId?)` (skip-gate variant for promotion)
    - Stages: normalize → emit `comment_seen` → gate → if discard, `persistDiscard`; else extract → embed → dedup → `persistCreate` or `persistMerge`
    - Keep `normalizeComment` exported (already used by webhook route's smoke tests)
    - Compute `contentHash` (SHA-256 of normalized body) in normalize stage
    - _Requirements: 4.1, 7.1, 7.5, 8.1_

  - [x] 7.2 Implement persistence helpers with idempotent upserts
    - `persistCreate(comment, insight, vector)` — wraps the existing checklist + reference + embedding insert in a transaction; uses `ON CONFLICT (externalCommentId, commentKind) DO NOTHING` on the Reference insert via raw SQL
    - `persistMerge(comment, insight, parentChecklistId)` — Reference upsert + bump `ReviewChecklist.updatedAt`
    - `persistDiscard(comment, verdict)` — `RejectedComment` upsert (`ON CONFLICT ... DO UPDATE`) returning whether it was an insert or an update
    - All three emit appropriate `IngestionEvent`s (`checklist_created`, `reference_added`, `comment_rejected`, `dedup_matched`, `reference_already_exists`, `rejected_already_exists_updated`)
    - _Requirements: 4.6, 7.4, 9.2, 9.3, 9.4, 9.5, 10.2, 10.4_

  - [x] 7.3 Implement URL-to-key backfill in pipeline
    - Before `persistCreate`/`persistMerge` runs the Reference insert, look up an existing Reference with `commentUrl = X AND externalCommentId IS NULL`. If found, update it in place with the keys instead of inserting
    - _Requirements: 16.4_

  - [x] 7.4 Implement deduplication with similarity threshold from config
    - `findNearestChecklist(vector)` runs the existing pgvector cosine query
    - Threshold loaded from `INGESTION_DEDUP_SIMILARITY_THRESHOLD` env var via `getConfig()`
    - _Requirements: 9.1, 9.5_

  - [x] 7.5 Wire retry logic per pipeline stage
    - Wrap `extractInsight`, `generateEmbedding`, and `findNearestChecklist` calls with `withRetry` (max `INGESTION_PIPELINE_RETRIES`, exponential backoff)
    - On final failure, emit `processing_failed` event and return `{ action: 'failed', error }`
    - _Requirements: 7.3_

  - [ ]* 7.6 Property tests for the pipeline
    - **Property 1: Idempotency** — process same `RawComment` 3× → at most one Reference, at most one RejectedComment
    - **Property 4: Merge Correctness** — feed two similar embeddings → second becomes Reference on first's checklist
    - **Property 5: Content-Equivalence Idempotency** — identical body, same author, same kind → no new checklist
    - Uses fast-check + a real test Postgres+pgvector instance
    - _Requirements: 18.1, 18.4, 18.5_

- [x] 8. Polling fetcher (primary ongoing ingestion)
  - [x] 8.1 Implement `runPollingCycle(authorId)`
    - Create `backend/src/services/pollingService.ts` exporting `runPollingCycle(authorId)` and `PollingCycleResult` type
    - Algorithm: load author, check `pollingPaused`, resolve `IngestionGitHubConfig` and `IngestionAIConfig` (failing fast with an `IngestionLog` row marked failed if either is missing), compute lookback window, walk `searchPullRequestsByAuthor(updatedSince=lookbackStart)` then `fetchCommentsForPR` per kind, applying self-comment exclusion
    - For each comment, check `(externalCommentId, commentKind)` against `Reference` and `RejectedComment` with content-hash comparison: skip on hash match (zero AI cost), call `editHandler.applyEdit` on hash mismatch, run full `pipeline.processRawComment` if not seen before
    - On success, advance `Author.lastIngested` to the cycle's `startedAt` (not the completion time) inside a transaction with the `IngestionLog` completion update
    - On failure, mark log `failed` and do NOT advance `lastIngested`; the next cycle re-attempts the same window
    - Emit `polling_run_started` and `polling_run_completed` events
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.10_

  - [x] 8.2 Implement `pollingScheduler` background loop
    - Create `backend/src/jobs/pollingScheduler.ts` exporting `startPollingScheduler()` and `stopPollingScheduler()`
    - Reads `INGESTION_POLLING_INTERVAL_MIN` and `INGESTION_POLLING_ENABLED`; if disabled, returns without starting
    - On every tick: query all `Author` rows with `platform='github' AND pollingPaused=false`, sort by `lastIngested ASC` (oldest first), enqueue one `runPollingCycle(author.id)` job per author through the existing `enqueue()` queue, slightly staggered (e.g., 200ms apart) so we don't burst the GitHub API
    - Use `setInterval` with the configured cadence
    - _Requirements: 6.1, 6.11_

  - [x] 8.3 Add `polling/status` endpoint
    - Add `GET /api/v1/ingestion/polling/status` route in a new `backend/src/routes/v1/ingestionPolling.ts`
    - Returns per-author `{ authorId, username, lastIngested, pollingPaused, lastRunAt, lastRunStatus }` (latest IngestionLog with `source='polling:github'`)
    - Admin-only
    - _Requirements: 6.12_

  - [x] 8.4 Add per-author pause/resume actions
    - Add `POST /api/v1/authors/:id/polling/pause` and `POST /api/v1/authors/:id/polling/resume` to `backend/src/routes/v1/authors.ts` (admin-only)
    - Sets `Author.pollingPaused` to true/false respectively
    - _Requirements: 6.11_

  - [ ]* 8.5 Property tests for polling idempotency
    - Run a polling cycle twice in a row with no upstream changes → assert zero new pipeline calls on the second run (all comments hit the idempotency skip)
    - Inject an upstream edit → assert exactly one `editHandler.applyEdit` call
    - Verify `lastIngested` advances on success and stays put on failure
    - _Requirements: 6.5, 6.6, 6.7, 18.1, 18.5_

- [x] 9. Edit and delete handler
  - [x] 9.1 Implement `applyEdit`
    - Create `backend/src/services/editHandler.ts` with `applyEdit(rawComment, ingestionLogId)`
    - This handler is source-agnostic — called from both the Polling_Fetcher (on contentHash mismatch) and the optional Webhook_Handler (on `*.edited` events)
    - Look up existing Reference by `(externalCommentId, commentKind)`
    - If found: re-run gate. If discard → delete Reference, upsert RejectedComment, run `orphanCleanup` on parent. If save → re-extract + re-embed; if nearest neighbor (excluding parent) ≥ threshold → reattach Reference to new parent and orphan-cleanup old; else update Reference fields in place (description, contentHash) without changing parent's body
    - If no Reference: look up RejectedComment by same key. If found and gate now says save → delete RejectedComment, run pipeline as new. If found and gate still says discard → update RejectedComment in place
    - If neither: emit `edit_for_unknown_comment`, run pipeline as new
    - _Requirements: 11.1, 11.2, 11.3, 11.5, 11.6_

  - [x] 9.2 Implement `applyDelete` (used only by optional Webhook_Handler)
    - `applyDelete(externalCommentId, commentKind, ingestionLogId)`
    - Try Reference deletion + orphan cleanup; if no Reference, try RejectedComment deletion; if neither, emit `edit_for_unknown_comment`
    - Note: the Polling_Fetcher does NOT call this — it cannot reliably distinguish deletion from "outside lookback window" per Requirement 6.9
    - _Requirements: 11.4, 11.5, 11.6, 6.9_

  - [x] 9.3 Implement `orphanCleanup`
    - Helper that counts remaining References for a checklist; if 0, deletes the checklist (cascade removes the embedding)
    - _Requirements: 11.2, 18.6_

  - [ ]* 9.4 Property test for cleanup
    - **Property 6: Cleanup Property** — last reference deleted → checklist + embedding both gone
    - _Requirements: 18.6_

- [x] 10. Rejected comments API
  - [x] 10.1 Implement rejected comment service
    - Create `backend/src/services/rejectedCommentService.ts` with `listRejected(params)` (paginated, filterable by `verdictReason`, `commentAuthorUsername`, `prAuthorUsername`, `commentKind`), `deleteRejected(id)`, `promoteRejected(id, ingestionLogId?)`
    - `promoteRejected` builds a synthetic `RawComment` from the row and calls `pipeline.processQualifiedComment` (skipping the gate); on success, deletes the RejectedComment and emits `promoted_from_rejected`
    - _Requirements: 13.1, 13.2, 13.3, 13.4_

  - [x] 10.2 Create rejected comments routes (admin-only)
    - Create `backend/src/routes/v1/rejectedComments.ts` with `GET /` (paginated/filterable), `POST /:id/promote`, `DELETE /:id`
    - All routes use `authMiddleware` + `requireRole('admin')`
    - Wire into route aggregator under `/api/v1/rejected-comments`
    - _Requirements: 13.2, 13.3, 13.4, 13.6_

- [x] 11. Author lifecycle updates and historical fetcher
  - [x] 11.1 Update `authorService.createAuthor` to validate via adapter
    - Before creating the Author, call `adapter.validateUser(ctx, username)`. On `exists: false`, return HTTP 404 with `errorCode: 'github_user_not_found'`
    - Pass the existing `IngestionGitHubConfig`-derived `AdapterRequestContext`; if missing, fail with `missing_ingestion_github_config`
    - _Requirements: 3.1, 3.2_

  - [x] 11.2 Add `refetch` author endpoint
    - Add `POST /:id/refetch` to `backend/src/routes/v1/authors.ts` (admin-only) that enqueues a new historical job for the existing author without creating duplicates
    - _Requirements: 3.5, 3.6_

  - [x] 11.3 Update author deletion to mark in-flight jobs failed
    - On `deleteAuthor(id)`, before deleting the row, find any `IngestionLog` rows with `authorId = X` and `status IN ('running', 'paused')`, update them to `status='failed', errorDetails='author_removed'`
    - _Requirements: 3.3_

  - [x] 11.4 Rewrite `historicalIngestion.ts` around the platform adapter
    - Use `getAdapter(author.platform)` for all GitHub calls
    - Walk `searchPullRequestsByAuthor` → `fetchCommentsForPR` for each kind in `['pr_review_body', 'review_comment', 'issue_comment']`
    - Filter out comments where `commentAuthorUsername === author.username` (self-comment exclusion)
    - Persist cursor on `IngestionLog.cursor` after every page completion
    - Call `pipeline.processRawComment` per comment; aggregate counts
    - On success: mark log `completed`, update `Author.lastIngested`
    - _Requirements: 4.1, 4.2, 4.3, 4.5, 4.6, 7.1_

  - [x] 11.5 Implement rate-limit and retry handling in historical loop
    - Wrap adapter calls with `callWithRateLimit` that catches `RateLimitError`, sets log `paused`, sleeps until `resetAt + 5s`, sets log `running`, retries
    - On `RateLimitError`: emit `rate_limited` and `paused` events
    - On retry exhaustion: mark log `failed` with `errorDetails`, emit `processing_failed`
    - _Requirements: 5.2, 5.3, 5.4, 5.5_

  - [x] 11.6 Skip already-ingested comments
    - Before calling pipeline, check if a Reference or RejectedComment exists for `(externalCommentId, commentKind)`; if so, increment `commentsFetched` only and skip the pipeline call
    - _Requirements: 5.7_

  - [x] 11.7 Implement job bootstrap on server startup
    - Create `backend/src/jobs/jobBootstrap.ts` exporting `bootstrapPipeline()` that:
      - finds all `IngestionLog` rows with `status IN ('running', 'paused')` and `source='historical'`, and re-enqueues `runHistoricalIngestion(log.id, log.authorId)` for each
      - marks any `IngestionLog` rows with `status IN ('running', 'paused')` and `source='polling:github'` as `failed` with `errorDetails='process_restart_during_polling'` (these are cheap to redo on the next polling tick — we don't bother resuming them)
      - calls `startPollingScheduler()` unless `INGESTION_POLLING_ENABLED=false`
    - Call from `backend/src/server.ts` after Express app starts (only when not in test mode)
    - _Requirements: 5.6, 6.1, 17.3_

  - [ ]* 11.8 Integration test for resume
    - Start a historical fetch, kill the job mid-page, restart bootstrap, assert resumption from cursor and no double-processed comments
    - _Requirements: 5.6, 5.7_

- [x] 12. URL backfill endpoint
  - [x] 12.1 Implement backfill route
    - Create `backend/src/routes/v1/ingestionBackfill.ts` with `POST /backfill-reference-keys` (admin-only)
    - Loops through Reference rows where `externalCommentId IS NULL`; for each, calls `gitHubAdapter.parseCommentUrl(reference.url)`; if it matches, updates the Reference with the keys
    - Returns `{ processed, matched, unchanged }`
    - Wire under `/api/v1/ingestion/backfill-reference-keys`
    - _Requirements: 16.3_

- [x] 13. Checkpoint — Verify backend pipeline
  - Wire the new pipeline factory call into all callers (polling fetcher, historical fetcher, edit handler, rejected promote)
  - Run all property tests if implemented
  - Manually test the full flow: configure both ingestion configs, add a tracked author, observe historical job, wait one polling cycle, verify a checklist gets created and the second cycle skips it without AI calls
  - Ask the user if questions arise

- [x] 14. Frontend — Pipeline configuration pages
  - [x] 14.1 Add Pipeline sidebar group (admin-only)
    - Update `frontend/src/components/layout/Sidebar.tsx` to add a "Pipeline" group containing: Authors (existing), Rejected Comments (new), Ingestion Logs (existing), Ingestion → GitHub (new), Ingestion → AI Config (new)
    - Group is hidden for non-admin users
    - _Requirements: 15.2, 15.5_

  - [x] 14.2 Implement Ingestion → GitHub config page
    - Create `frontend/src/pages/IngestionGitHubConfigPage.tsx` with form fields (credential kind dropdown, credential textarea, allowed scopes multi-input), "Test connection" action
    - Test connection calls `POST /api/v1/ingestion/github-config/test` and shows the result inline
    - On submit, calls `PUT /api/v1/ingestion/github-config`
    - Add to App routing as admin-only protected route
    - _Requirements: 1.8, 15.2_

  - [x] 14.3 Implement Ingestion → AI Config page
    - Create `frontend/src/pages/IngestionAIConfigPage.tsx` with two dropdowns showing all admin users' active processing and embedding `AIModelConfig`s respectively (one of each), with current selection highlighted
    - Submit calls `PUT /api/v1/ingestion/ai-config`
    - Display health badge from `GET /api/v1/ingestion/ai-config/health`
    - Add to App routing as admin-only
    - _Requirements: 2.8, 15.2_

  - [x] 14.4 Implement Pipeline-pages banner for missing config
    - Create `frontend/src/components/pipeline/PipelineConfigBanner.tsx` that polls both health endpoints and renders a warning banner with deep links when either config is missing or invalid
    - Mount the banner at the top of all five Pipeline pages (Authors, Rejected Comments, Ingestion Logs, both config pages)
    - _Requirements: 15.4_

- [x] 15. Frontend — Rejected Comments page
  - [x] 15.1 Implement Rejected Comments list page
    - Create `frontend/src/pages/RejectedCommentsPage.tsx` with paginated DataTable, filters (verdict reason chip cloud, comment author search, PR author search, comment kind dropdown), and per-row actions: "View comment on GitHub" (link), "Promote to Checklist" (button, with confirm dialog), "Delete" (button, with confirm dialog)
    - Each row shows body preview (truncated), reason badge, comment author, PR author, gate version
    - On promote success, optimistically remove the row and toast the new ReviewChecklist link
    - _Requirements: 13.5, 15.2_

  - [x] 15.2 Add Rejected Comments to App routing
    - Add `/rejected-comments` route under admin protection in `App.tsx`
    - _Requirements: 13.6_

- [x] 16. Frontend — Authors page enhancements
  - [x] 16.1 Add per-author stats and refetch action
    - In `frontend/src/pages/AuthorsPage.tsx`, surface `username`, `lastIngested`, total saved checklists from this author (via References → group by `prAuthorUsername`), and a "Re-run historical fetch" button per row
    - Refetch calls `POST /api/v1/authors/:id/refetch`; toast with the new IngestionLog ID
    - _Requirements: 3.5, 15.3_

  - [x] 16.2 Add polling status and pause/resume controls
    - For each author row, fetch and display polling status (`lastRunAt`, `lastRunStatus`, `pollingPaused`) from `GET /api/v1/ingestion/polling/status`
    - Add a "Pause polling" / "Resume polling" toggle that calls the corresponding `POST /api/v1/authors/:id/polling/pause|resume` endpoint
    - Display a status chip (Active / Paused / Failed)
    - _Requirements: 6.11, 6.12_

- [x] 17. Frontend — Ingestion Logs detail with event timeline
  - [x] 17.1 Add event timeline to log detail
    - In `frontend/src/pages/IngestionLogsPage.tsx` or a new detail subpage `IngestionLogDetailPage.tsx`, fetch `GET /api/v1/ingestion-logs/:id/events`, render a chronological list with one row per event (kind chip, timestamp, comment external ID if present, verdict if present, error details if present)
    - Add a filter dropdown for `kind`
    - _Requirements: 12.5, 15.3_

- [x] 18. Frontend — Review Checklist source surfacing
  - [x] 18.1 Show source badge on Review Checklists list
    - In `frontend/src/pages/ReviewChecklistsPage.tsx`, add a `source` column (chip rendering `ingested` or `manual`) and a source filter
    - Already partially supported — verify and refine
    - _Requirements: 15.1_

  - [x] 18.2 Add "Why this exists" link on detail page
    - In `frontend/src/pages/ReviewChecklistDetailPage.tsx`, when `source === 'ingested'`, add a "Why this exists" link that navigates to the Ingestion Logs page filtered to events whose `reviewChecklistId` matches the current item
    - _Requirements: 15.1_

- [ ]* 19. Frontend tests
  - Page-level rendering tests for all new pages
  - Form submission round-trips for the two config pages
  - Promote/delete action flow on Rejected Comments
  - _Requirements: 15.2, 15.4, 15.5_

- [ ] 20. Documentation
  - [x] 20.1 Update backend README
    - Document the new env vars from task 1.5
    - Add a "Pipeline" section explaining: how to set up `IngestionGitHubConfig` and `IngestionAIConfig`, how the gate works, and how the rejected comments tuning loop works
    - Document the legacy admin-fallback removal (Requirement 16.5)
    - _Requirements: 16.5, 17.5_

  - [x] 20.2 Add "Adding a new platform adapter" guide
    - Section in the backend README listing the `PlatformAdapter` interface, the `RawComment` shape, the `CommentKind` enum, and the integration points (webhook route, historical fetcher, ingestion config UI)
    - _Requirements: 19.6_

  - [x] 20.3 Document MCP retrieval as a follow-up
    - Note in the README that the MCP server today serves only existing `ReviewChecklist` rows via the existing tools; the diff-based retrieval tool is a future effort tracked in the spec's Out of Scope
    - _Requirements: 14.3_

- [x] 21. Final checkpoint — Full system verification
  - Run end-to-end manual test: configure both ingestion configs, add a tracked author, observe historical job, wait at least one polling cycle, verify a checklist gets created and deduplicated correctly, verify a discarded comment appears in Rejected Comments, promote it, verify the checklist appears, verify the next polling cycle skips already-processed comments without AI calls
  - Run all property tests if implemented
  - Ask the user if any rough edges remain before considering the spec done

- [ ] 22. Optional — Webhook Handler (only when operator has GitHub repo-admin)
  - This entire task is optional and NOT on the v1 critical path. Implement only when the operator has GitHub repo-admin or org-admin access and wants to reduce ingestion latency from minutes to seconds. The Polling_Fetcher (Task 8) is fully sufficient without this.

  - [ ]* 22.1 Rewrite `webhooks.ts` around the platform adapter
    - Use `getAdapter('github')` for signature verification, payload parsing, delivery ID
    - On missing `WEBHOOK_SECRET` → 503 `webhook_not_configured`
    - On missing `X-GitHub-Delivery` → 400 `missing_delivery_id`
    - On signature mismatch → 401
    - _Requirements: optional webhook section in design doc; no blocking v1 requirement_

  - [ ]* 22.2 Implement webhook delivery deduplication
    - Create `backend/src/services/webhookDeliveryService.ts` with `recordIfNew(deliveryId, platform, eventType): Promise<boolean>`
    - Use the unique constraint on `WebhookDelivery.deliveryId`; catch the violation and return `false`
    - Webhook handler returns `200 { received: true, deduplicated: true }` when `recordIfNew` returns `false`
    - _Requirements: optional_

  - [ ]* 22.3 Implement async webhook event dispatcher
    - After 200-acknowledging within 2 seconds, run `handleParsedEvent(parsed)` in `setImmediate`
    - Resolve PR author from parsed payload, look up `Author` by `username + platform='github'`
    - If untracked: persist `RejectedComment` with reason `untracked_pr_author`, emit `comment_rejected`, return
    - If tracked: create `IngestionLog { source: 'webhook:github', platform: 'github', authorId, status: 'running' }` then dispatch by parse kind to `pipeline.processRawComment`, `editHandler.applyEdit`, or `editHandler.applyDelete`
    - _Requirements: optional_

  - [ ]* 22.4 Property tests for webhook idempotency
    - Two webhook deliveries with the same `X-GitHub-Delivery` → second responds `deduplicated: true`, no second pipeline run
    - Two deliveries with same comment but different delivery IDs → P1 still holds via Reference unique constraint
    - _Requirements: optional_

## Notes

- **Code style**: minimal comments, only for non-obvious decisions. No `// Create user` style noise.
- **Tests marked with `*`** are optional for MVP — the deterministic gate rules and idempotency constraints are simple enough to verify manually for a v1 launch, but the property tests should be backfilled before the system is depended on by more than the originating team.
- **Existing code being modified, not deleted**: `processingPipeline.ts`, `historicalIngestion.ts`, and `webhooks.ts` are rewritten in place. The existing `reviewChecklistService.ts`, `reviewChecklists.ts`, and the MCP server are unchanged.
- **Migration safety**: existing `Reference` rows survive intact with NULL idempotency keys; the URL backfill endpoint (task 12.1) is the recovery path for matching old data to new keys.
- **Deferred decisions** from the design doc (edit reattachment depth, MCP retrieval auth, gate version replay) are not implemented in this plan — they're flagged in the design's Open Issues section for revisit after v1.

## Task Dependency Graph

```mermaid
graph TD
    T1[1. Schema, migrations, types]
    T2[2. AI provider classifyComment]
    T3[3. Ingestion configs]
    T4[4. GitHub platform adapter]
    T5[5. Qualification gate]
    T6[6. Ingestion events service]
    T7[7. Pipeline rewrite]
    T8[8. Polling fetcher PRIMARY]
    T9[9. Edit/delete handler]
    T10[10. Rejected comments API]
    T11[11. Author lifecycle + historical fetcher]
    T12[12. URL backfill endpoint]
    T13[13. Backend checkpoint]
    T13a[22. Optional webhook handler]
    T14[14. Frontend config pages]
    T15[15. Rejected Comments page]
    T16[16. Authors page enhancements]
    T17[17. Ingestion Logs event timeline]
    T18[18. Review Checklist source surfacing]
    T19[19. Frontend tests]
    T20[20. Documentation]
    T21[21. Final checkpoint]

    T1 --> T2
    T1 --> T3
    T1 --> T4
    T1 --> T6
    T2 --> T5
    T3 --> T4
    T3 --> T8
    T3 --> T7
    T4 --> T8
    T4 --> T11
    T4 --> T12
    T4 -.optional.-> T13a
    T5 --> T7
    T6 --> T7
    T7 --> T8
    T7 --> T9
    T7 --> T10
    T7 --> T11
    T7 -.optional.-> T13a
    T8 --> T13
    T9 --> T13
    T9 -.optional.-> T13a
    T10 --> T13
    T11 --> T13
    T12 --> T13
    T13 --> T14
    T13 --> T15
    T13 --> T16
    T13 --> T17
    T13 --> T18
    T14 --> T19
    T15 --> T19
    T16 --> T19
    T17 --> T19
    T18 --> T19
    T13 --> T20
    T19 --> T21
    T20 --> T21
```

The critical path is: schema → adapter + gate (parallel) → pipeline → polling fetcher + edit/delete + rejected + historical (parallel) → backend checkpoint → frontend → final verification. Tasks 2, 3, 4, 5, 6 can be parallelized once schema is done. Frontend tasks 14-18 can be parallelized once the backend checkpoint passes. **Task 22 (optional webhook handler) is not on the critical path** — it can be implemented anytime after Task 9 lands and only if the operator gains GitHub repo-admin access.

```json
{
  "waves": [
    {
      "name": "Foundation",
      "tasks": ["1"]
    },
    {
      "name": "Adapter and Gate",
      "tasks": ["2", "3", "4", "5", "6"]
    },
    {
      "name": "Pipeline Core",
      "tasks": ["7"]
    },
    {
      "name": "Sources and Mutations",
      "tasks": ["8", "9", "10", "11", "12"]
    },
    {
      "name": "Backend Checkpoint",
      "tasks": ["13"]
    },
    {
      "name": "Frontend Surfaces",
      "tasks": ["14", "15", "16", "17", "18"]
    },
    {
      "name": "Tests and Docs",
      "tasks": ["19", "20"]
    },
    {
      "name": "Final Verification",
      "tasks": ["21"]
    }
  ]
}
```

Task 22 (optional webhook handler) is intentionally outside the wave structure — it's not blocking any other task and can be picked up after the v1 launch by anyone with GitHub repo-admin access who wants to reduce ingestion latency.
