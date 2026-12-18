# Implementation Plan: Simplified Gemini AI Config

## Overview

Replace per-user `AIModelConfig` rows with a team-wide `GeminiPoolKey` pool, a fixed embedding model (`gemini-embedding-001`, 768 dims), key rotation with failover, and a background Indexer. Implementation is TypeScript (backend Express + Prisma, frontend React), following design.md.

Per the user's constraint, this plan contains no test-writing tasks. Verification is limited to `npm run build` (backend and frontend), type-checking, running the remaining existing test suite (Req 12.7), and manual checks.

Backend work runs first (tasks 1–7), then a checkpoint, then frontend (task 9), a checkpoint, then seed and docs, and a final checkpoint.

## Tasks

- [x] 1. Backend foundations: config, Gemini client, errors, redaction, fingerprint
  - [x] 1.1 Create `backend/src/config/embedding.ts`
    - Export `EMBEDDING_MODEL = 'gemini-embedding-001'`, `EMBEDDING_DIMENSION = 768`, `EMBEDDING_MAX_INPUT_CHARS = 8000`, `KEY_VALIDATION_TEXT`, `EmbedKind`, and `buildEmbedRequest(text, kind)` (`RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY`, `outputDimensionality: 768`, input sliced to the char cap)
    - _Requirements: 7.1, 7.2, 7.3_
  - [x] 1.2 Add new error classes to `backend/src/utils/errors.ts`
    - `AINotConfiguredError` (503, `AI_NOT_CONFIGURED`, "No Gemini key available"), `AIKeysBusyError` (503, `AI_KEYS_BUSY`, "All keys are busy, try again shortly"), `KeyValidationError` (422, `KEY_VALIDATION_FAILED`, carries the reason), `EmptyEmbeddingInputError` (400), `InvalidVectorError` (502)
    - Keep `AIRateLimitError` for now; it is removed in task 7.1 once its consumers are gone
    - _Requirements: 2.8, 6.5, 6.6, 7.4, 7.5, 10.3_
  - [x] 1.3 Create `backend/src/providers/geminiClient.ts`
    - `GeminiErrorCategory`, `GeminiError extends AIProviderError` (message holds only category and HTTP status), and `embedContent(apiKey, body)`
    - POST to `${BASE}/${EMBEDDING_MODEL}:embedContent` with the key only in the `x-goog-api-key` header and `AbortSignal.timeout(10_000)`
    - Classify: 429 → `rate_limited` (retry hint via `parseRetryAfterMs` / `parseRetryDelayFromBody`, copied in from `aiProvider.ts`), 401/403 and 400 with `reason: "API_KEY_INVALID"` → `key_rejected`, 5xx → `upstream_unavailable`, fetch throw/abort → `network`, anything else or non-JSON → `unexpected_response`; discard the body after classifying
    - Return raw `embedding.values`
    - _Requirements: 11.1, 11.5, 6.2, 6.3, 6.4_
  - [x] 1.4 Create `backend/src/utils/redact.ts` and use it in the error handler
    - `registerSecret(value)` / unregister, and `redactError(err)` that deep-copies `message`, `stack`, `details`, and the `cause` chain, replacing registered values and `/AIza[0-9A-Za-z_\-]{35}/` with `[REDACTED]`
    - Change `backend/src/middleware/errorHandler.ts` to log `redactError(err)`; keep the generic 500 body for non-`AppError`s
    - _Requirements: 11.4_
  - [x] 1.5 Add `keyFingerprint(value)` to `backend/src/utils/encryption.ts`
    - HMAC-SHA256 over the trimmed value, keyed by `hkdfSync('sha256', ENCRYPTION_KEY, empty salt, 'reviewdoo:gemini-key-fingerprint:v1', 32)`, hex output
    - _Requirements: 2.4, 5.6_

- [x] 2. Data model, carry-over script, and migration
  - [x] 2.1 Update `backend/prisma/schema.prisma`
    - Add enums `GeminiKeyStatus` and `GeminiKeyErrorCategory`, and model `GeminiPoolKey` (fields, `@unique keyFingerprint`, `@@index([ownerId])`, `@@index([status])`, owner FK `onDelete: Cascade`)
    - On `User`: add `keyPoolNoticeAckAt DateTime?` and `geminiPoolKeys`; remove `aiModelConfigs`
    - On `ReviewChecklistEmbedding`: `vector Unsupported("vector(768)")`, add `model String?`
    - Remove `AIModelConfig` and `AIUsageType`; run `npx prisma generate`
    - _Requirements: 5.11, 7.7, 12.1, 12.2_
  - [x] 2.2 Create `backend/prisma/carryOverGeminiKeys.ts`
    - Exit 0 with "nothing to carry over" if `to_regclass('"AIModelConfig"')` is null
    - Raw-SQL select of `gemini` rows for active users (any `usageType`, any `isActive`), ordered `createdAt DESC, id`
    - Decrypt and trim in memory; skip undecryptable, empty, or >256-char values and count them; compute `keyHint` and `keyFingerprint`; dedupe by fingerprint (most recent wins); cap 5 per user (most recent)
    - In one transaction: drop/create `"GeminiKeyCarryOverStaging"` and insert rows with the original ciphertext via parameterised `$executeRaw`
    - Log only `carried=<n> skipped=<m>`; no Gemini calls; use `$queryRaw` / `$executeRaw` only
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.10_
  - [x] 2.3 Create `backend/prisma/migrations/20260720000000_gemini_key_pool/migration.sql`
    - Wrap everything in `BEGIN; … COMMIT;`
    - Guard `DO $$ … $$` that raises "Run npm run keys:carry-over before prisma migrate deploy" when `AIModelConfig` has eligible Gemini rows but no staging table exists
    - Create enums, `GeminiPoolKey`, indexes, FK; add `User."keyPoolNoticeAckAt"`
    - If staging exists: insert into `GeminiPoolKey` (status `active`, `carriedOver = true`) joined to active users, then drop staging
    - Drop `AIModelConfig` and `AIUsageType`
    - Delete embeddings with `vector_dims(vector) <> 768`, alter column to `vector(768)`, add `"model" TEXT`, create `ReviewChecklistEmbedding_vector_hnsw_idx` (hnsw, `vector_cosine_ops`)
    - Touch no `ReviewChecklist`, `Reference`, `Category`, `User` values, or `AppSettings`
    - _Requirements: 5.1, 5.8, 5.9, 5.11, 12.1, 12.2, 12.3, 12.4_
  - [x] 2.4 Wire deploy scripts in `backend/package.json`
    - Add `"keys:carry-over": "tsx prisma/carryOverGeminiKeys.ts"`
    - Update `start` and `postinstall` to run the carry-over step before `prisma migrate deploy`, exactly as in the design's Deploy steps
    - _Requirements: 5.8, 5.9_

- [x] 3. Key rotation and embedding service
  - [x] 3.1 Rework `failoverProvider.ts` into `keyRotation.ts`
    - `git mv backend/src/providers/failoverProvider.ts backend/src/providers/keyRotation.ts`, then rewrite it; delete `backend/src/providers/failoverProvider.test.ts`
    - Export `withPoolKey(call)`, `coolingDownUntil(keyId)`, `clearCooldown(keyId)`, `hasSelectableKey()`; module state `cooldownUntil` map and `lastSelectedKeyId`
    - Implement the design's per-call algorithm: load active keys ordered `(createdAt, id)`, throw `AINotConfiguredError` with no request when empty, cyclic pick after the cursor (cursor set at pick time) skipping tried/cooling keys, decrypt in-frame and `registerSecret` the plaintext for the call
    - Outcomes: success → async `lastUsedAt` update; `rate_limited` → cooldown (hint or 60 s) + record error + next key; `key_rejected` → set `invalid` + record error + next key; `upstream_unavailable` / `network` → record error, one retry per call; `unexpected_response` → rethrow; all untried active keys cooling → `AIKeysBusyError`
    - Remove sleep-and-wait and the `classifyComment` / `extractInsight` passthroughs
    - _Requirements: 5.11, 5.12, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 11.2, 12.5_
  - [x] 3.2 Create `backend/src/services/embeddingService.ts`
    - `isValidVector`, `embedDocument`, `embedQuery` (both via `withPoolKey` + `buildEmbedRequest`), `embedWithKey(apiKey, text)` (no rotation, query formatting)
    - Reject empty/whitespace input with `EmptyEmbeddingInputError` before any request; reject non-Valid_Vector or zero-norm results with `InvalidVectorError`; return the L2-normalised vector
    - `writeChecklistEmbedding(db, checklistId, vector, model, expectedDescription?)`: verify `isValidVector` and `model === EMBEDDING_MODEL`, run the single atomic `INSERT … SELECT … ON CONFLICT DO UPDATE` with the description guard, return whether a row was written; this is the only write path for `ReviewChecklistEmbedding`
    - _Requirements: 7.3, 7.4, 7.5, 7.6, 7.7, 7.9_

- [x] 4. Key pool service, `/ai-keys` routes, and user deactivation
  - [x] 4.1 Add view types to `backend/src/types/api.ts`
    - `KeyFailureReason`, `PoolKeyView`, `PoolKeyAdminView`, `IndexerStatus` as in the design (old AI-config types are removed in task 7.1)
    - _Requirements: 4.1, 11.3_
  - [x] 4.2 Create `backend/src/services/keyPoolService.ts`
    - `toView()` as the only serializer (no `encryptedKey` / `keyFingerprint`; includes `coolingDownUntil` from `keyRotation`)
    - `listKeys` (Members: own keys + `hasActiveKey`; Admins: also `allKeys` with owner), `getStatus` (`hasActiveKey`, `migrationNotice` from carried-over keys and `keyPoolNoticeAckAt`)
    - `addKey`: consent → length → fingerprint duplicate (409 "This key is already in the pool") → 5-key limit → `embedWithKey(trimmed, KEY_VALIDATION_TEXT)` mapped to the four reasons → transaction with `SELECT … FOR UPDATE` on the owner row, recount, encrypted insert; map P2002 to the same 409
    - `removeKey`, `recheckKey` (owner or admin else `ForbiddenError`; recheck only on invalid keys; success sets active, clears error fields and cooldown; failure records category/time), `acknowledgeMigrationNotice`, `deleteKeysOwnedBy(tx, userId)`
    - Register the submitted plaintext with `registerSecret` during validation
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 4.2, 4.3, 4.4, 4.5, 4.7, 5.11, 5.14, 5.17, 5.18, 5.19, 11.2, 11.3_
  - [x] 4.3 Create `backend/src/routes/v1/aiKeys.ts` and register it
    - `router.use(authMiddleware)`; `GET /`, `GET /status`, `POST /` (validator reads only `apiKey` and `consent`, ignores provider/model/dimension fields), `DELETE /:id`, `POST /:id/recheck`, `POST /migration-notice/ack` (204), with responses per the design's API table
    - Mount at `/ai-keys` in `backend/src/routes/index.ts` (leave `/ai-model-configs` until task 7.1)
    - _Requirements: 2.2, 4.2, 4.3, 4.4, 4.5, 4.7, 4.9, 5.17, 7.2, 11.3, 11.6_
  - [x] 4.4 Delete a deactivated user's keys in `backend/src/services/userService.ts`
    - In `updateUser`, when `isActive === false`, run the update and `deleteKeysOwnedBy(tx, userId)` in one `$transaction`; `deleteUser` relies on the cascade FK
    - _Requirements: 4.8_

- [x] 5. Background Indexer
  - [x] 5.1 Create `backend/src/services/indexer.ts`
    - `requestRun(reason)` with single-flight `running` / `rerunRequested` loop; `getStatus()` returning `IndexerStatus` (`indexed` = embeddings with `model = EMBEDDING_MODEL`, `total`, `running`, `lastRun`)
    - `runOnce`: stop with `no_active_key` when the pool has no Active key; select missing/stale candidates ordered by `createdAt`; per item re-read description and current model, skip deleted/current items, `embedDocument`, `writeChecklistEmbedding(…, description)`
    - `AINotConfiguredError` stops the run; `AIKeysBusyError` stops and schedules one `requestRun('retry')` after the soonest cooldown (clamped 5 s–5 min, `unref()`'d timer); other errors increment `failed` and log only `[indexer] item failed: <category>`
    - _Requirements: 9.2, 9.3, 9.4, 9.5, 9.7, 9.9, 9.10_
  - [x] 5.2 Wire Indexer triggers
    - `backend/src/server.ts`: `requestRun('startup')` when `NODE_ENV !== 'test'`
    - `keyPoolService.ts`: `requestRun('key-added')` after a successful add and `requestRun('key-rechecked')` after a successful re-check
    - _Requirements: 9.1, 9.6_
  - [x] 5.3 Add Indexer endpoints to `backend/src/routes/v1/aiKeys.ts`
    - Admin-only `GET /ai-keys/indexer` (status) and `POST /ai-keys/indexer/run` (202 with status, 503 `AI_NOT_CONFIGURED` when no Active key)
    - _Requirements: 9.1, 9.7, 9.8_

- [x] 6. Checklist and retrieval services
  - [x] 6.1 Update `backend/src/services/reviewChecklistService.ts` and `backend/src/routes/v1/reviewChecklists.ts`
    - `create`: plain create, no AI call, then `requestRun('checklist-saved')`
    - `update`: one `$transaction` updating the row and, only when `description` changed, deleting its embedding; then trigger the Indexer
    - `importReviewChecklists`: per-item transaction; write the supplied vector via `writeChecklistEmbedding` only when `embeddingModel === EMBEDDING_MODEL && isValidVector(embedding)`; trigger the Indexer once after the loop; drop `generateMissingEmbeddings` (route ignores it if sent)
    - `exportReviewChecklists`: `version: 2`, export `embedding` only for current embeddings, add `embeddingModel`
    - `semanticSearch(query, { limit, excludeId })`: no `userId`, uses `embedQuery`, filters `e.model = EMBEDDING_MODEL`, keeps `ORDER BY e.vector <=> $1::vector(768)`; `AINotConfiguredError` → 503 "No Gemini key available"
    - Remove the `aiConfigService` import and update the route callers to the new signatures
    - _Requirements: 7.8, 7.10, 8.1, 8.2, 8.3, 8.4, 9.1, 10.3, 10.7_
  - [x] 6.2 Update `backend/src/services/retrievalService.ts` and `backend/src/routes/v1/retrieval.ts`
    - Remove `getEmbeddingProvider` and the `userId` parameter; embed `[diff, ...files].join('\n')` via `embedQuery`
    - `AINotConfiguredError` → 503 "No Gemini key available"; any other embedding failure → 503 "Semantic retrieval is temporarily unavailable", no checklists
    - Add `e.model = EMBEDDING_MODEL` to the query; set `metadata.modelUsed = EMBEDDING_MODEL`
    - _Requirements: 10.3, 10.6, 10.7, 10.9_

- [x] 7. Remove old backend code
  - [x] 7.1 Delete retired backend modules and types
    - Delete `backend/src/routes/v1/aiModelConfigs.ts` and its registration in `backend/src/routes/index.ts`
    - Delete `backend/src/services/aiConfigService.ts`, `backend/src/providers/openRouterProvider.ts`, `backend/src/providers/geminiProvider.ts`, `backend/src/providers/aiProvider.ts`, and `backend/src/types/domain.ts`
    - Remove `CreateAIModelConfigInput`, `UpdateAIModelConfigInput`, `AIModelConfigResponse`, `TestAIModelConfigResult` from `backend/src/types/api.ts`, and `AIRateLimitError` from `backend/src/utils/errors.ts`
    - Fix any remaining imports of these modules (e.g. MCP or match services) so nothing references `processing`, `classifyComment`, or `extractInsight`
    - _Requirements: 12.5, 12.7_

- [x] 8. Checkpoint - Backend builds
  - Run `npm run build` in `backend/` with zero errors and run the remaining existing backend test suite (`npm test`); ask the user if questions arise.

- [x] 9. Frontend
  - [x] 9.1 Create `frontend/src/hooks/useKeyPoolStatus.ts`
    - `useKeyPoolStatus(enabled = true)` → `{ hasActiveKey, migrationNotice, loading, refresh }` from `GET /ai-keys/status`; skipped when disabled; defaults `hasActiveKey` to `true` on network error
    - _Requirements: 1.6, 1.8, 5.14, 5.19, 10.1, 10.2_
  - [x] 9.2 Add `hideClose?: boolean` to `DialogContent` in `frontend/src/components/ui/dialog.tsx`
    - Hide the corner X when set; default behaviour unchanged
    - _Requirements: 5.16_
  - [x] 9.3 Create `frontend/src/components/aiKeys/KeyTable.tsx`
    - Columns: Key ("…" + `keyHint`, "Carried over" badge when `carriedOver`), Owner (admin table only), Added, Last used, Status (Active/Invalid `StatusBadge`, plus "Cooling down" when `coolingDownUntil` is in the future), Last error category
    - Actions: "Remove" with `ConfirmDialog` on every row, "Re-check" only for invalid keys; no edit action
    - _Requirements: 3.7, 4.1, 4.6, 5.13_
  - [x] 9.4 Create `frontend/src/components/aiKeys/AddGeminiKeyDialog.tsx`
    - Title "Add Gemini key"; `Lock` icon and "Encrypted at rest" badge by the input label
    - Password input, empty on open, `autoComplete`/`autoCorrect`/`autoCapitalize` off, `spellCheck={false}`, `name="gemini-api-key"`, with an `Eye`/`EyeOff` toggle (`aria-label`, `aria-pressed`)
    - Always-visible "How your key is handled" note with the exact five bullets from Req 3.2; tip linking to Google's API key docs
    - Native consent checkbox with the Consent_Statement label; "Add key" disabled unless consent, non-empty key, and not saving
    - POST `{ apiKey, consent: true }` in the body only; show backend `message` in an error `Alert`; `reset()` clears key, reveal, consent, and error on success and on close; no storage/URL use and no "can't leak" claims
    - _Requirements: 2.1, 2.8, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_
  - [x] 9.5 Create `frontend/src/components/aiKeys/IndexingPanel.tsx`
    - Show "X of Y checklists indexed", "Indexing…" while running, last run end time and failed count; "Re-index now" disabled when `!hasActiveKey` or running; poll `GET /ai-keys/indexer` every 3 s while running
    - _Requirements: 1.5, 9.1, 9.7, 9.8_
  - [x] 9.6 Create `frontend/src/pages/AIKeysPage.tsx` and route it
    - Status `Alert` ("Semantic features are on" / "Add a Gemini key to turn on semantic search and duplicate detection"), "My keys" card with "Add key", and for Admins an "All keys" card (with Owner column) plus `IndexingPanel`
    - Refetch `GET /ai-keys` after add, remove, and re-check without a reload
    - In `frontend/src/App.tsx`, point `/ai-config` at `AIKeysPage`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.9, 2.9, 4.4, 4.5_
  - [x] 9.7 Create `frontend/src/components/aiKeys/MigrationNoticeDialog.tsx` and mount it in `DashboardLayout`
    - Opens when `migrationNotice.pending`; title "Your Gemini key is now in the team pool"; lists "…hint" per key; body copy per Req 5.15
    - Exactly two buttons: "Go to AI Keys" (ack then `navigate('/ai-config')`) and "Got it" (ack then close); block Escape and outside clicks, `hideClose`; on ack failure close for this page load only
    - _Requirements: 5.14, 5.15, 5.16, 5.17, 5.18, 5.19_
  - [x] 9.8 Create `frontend/src/components/shared/KeyPoolSetupBanner.tsx`
    - Text "Semantic search and duplicate detection are off. Add a Gemini key in AI Keys." with a `Link` to `/ai-config` and a dismiss X storing `sessionStorage['reviewdoo:setupBannerDismissed:<userId>'] = '1'`
    - _Requirements: 1.6, 1.7, 1.8_
  - [x] 9.9 Update `frontend/src/pages/ReviewChecklistsPage.tsx`
    - Replace `useEmbeddingModel` / `EmbeddingModelBanner` with `useKeyPoolStatus` / `KeyPoolSetupBanner` (shown while `!hasActiveKey`)
    - Disable the `semantic` option when `!hasActiveKey` with the one-line hint linking `/ai-config`, falling back to `text` mode; keep keyword search and filters unchanged
    - On semantic-search failure show "Semantic search is temporarily unavailable" and keep `searchQuery`; never gate create/edit/import; pass `similarityCheckEnabled` to the form dialog
    - _Requirements: 1.6, 1.8, 8.5, 10.1, 10.4_
  - [x] 9.10 Update `frontend/src/components/checklists/ReviewChecklistFormDialog.tsx`
    - Remove the blocking overlay; rename prop `hasEmbeddingModel` → `similarityCheckEnabled`
    - When disabled, save directly with no notice; when enabled, call `findSimilarChecklists` and on error show muted "Duplicate check skipped." and proceed with `doSave()` keeping values; keep the 0.70 threshold, top 5, descending order
    - _Requirements: 8.5, 10.2, 10.5, 10.8_
  - [x] 9.11 Update `frontend/src/pages/ReviewChecklistDetailPage.tsx`
    - Use `useKeyPoolStatus(isAuthenticated)` and pass `similarityCheckEnabled={hasActiveKey}` to the form dialog
    - _Requirements: 10.2_
  - [x] 9.12 Update navigation labels
    - `Sidebar.tsx` and `PublicSidebar.tsx`: label "AI Keys" with the `KeyRound` icon; `frontend/src/lib/loginMessages.ts`: "Log in to manage AI keys."
    - _Requirements: 1.1_
  - [x] 9.13 Remove retired frontend code
    - Delete `frontend/src/pages/AIModelConfigPage.tsx`, `frontend/src/hooks/useEmbeddingModel.ts`, `frontend/src/components/shared/EmbeddingModelBanner.tsx`, and any remaining imports
    - _Requirements: 12.6_

- [x] 10. Checkpoint - Frontend builds
  - Run `npm run build` in `frontend/` with zero errors (type-check included); ask the user if questions arise.

- [x] 11. Seed, docs, and copy
  - [x] 11.1 Update `backend/prisma/seed.ts`
    - Remove the AI-config block and `seedEncrypt`; create no `GeminiPoolKey`, make no network calls, keep upserts idempotent
    - _Requirements: 13.1_
  - [x] 11.2 Update `backend/README.md`
    - Replace the AI Model Configuration API table with the `/ai-keys` table; describe adding keys on AI Keys and shared quota per Google Cloud project
    - Add "Changing the embedding model" (edit `src/config/embedding.ts`, model must support 768 output, next startup re-indexes)
    - Add "Upgrading" (Gemini keys carried over as Active, one-time notice, OpenRouter dropped, deploy order `keys:carry-over` → `migrate deploy`, `migrate resolve --rolled-back` recovery)
    - Security: HTTPS in production, keep `ENCRYPTION_KEY` out of DB backups, rotating it invalidates stored keys and fingerprints; remove `GEMINI_API_KEY` / `OPENROUTER_API_KEY` from the env table and trim stale `processing` references
    - _Requirements: 11.6, 13.3, 13.4, 13.5_
  - [x] 11.3 Update `backend/.env.example`
    - Remove `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, and any model/dimension variables
    - _Requirements: 13.6_
  - [x] 11.4 Update `frontend/src/pages/HowToUsePage.tsx` and `frontend/src/pages/AboutPage.tsx`
    - How-To-Use: add one step "Turn on semantic search: open AI Keys and add a Gemini key" linking Google AI Studio; About (~line 385): "turned on by adding a Gemini key in AI Keys"; no provider/model/dimension instructions
    - _Requirements: 13.2_

- [x] 12. Final checkpoint - Builds, existing tests, grep, manual migration
  - Run `npm run build` in `backend/` and `frontend/` with zero errors, and run the remaining existing test suites.
  - Run `grep -rE "AIModelConfig|AIUsageType|text-embedding-004|aiConfigService|openRouter|classifyComment|extractInsight|useEmbeddingModel|EmbeddingModelBanner" backend/src backend/prisma/seed.ts frontend/src` and confirm no matches (historical migrations, the new migration, and `carryOverGeminiKeys.ts` are allowed).
  - Manually run `npm run keys:carry-over` then `npx prisma migrate deploy` against a copy of a dev DB, confirm carried-over keys appear and `AIModelConfig` is gone, then click through the AI Keys page (add, remove, re-check, migration notice, indexing panel).
  - Ask the user if questions arise.
  - _Requirements: 12.7_

## Notes

- No test tasks are included, per the user's constraint. `failoverProvider.test.ts` is deleted in task 3.1 as the design specifies.
- After task 2.1 regenerates the Prisma client, `aiConfigService.ts` and `aiModelConfigs.ts` no longer type-check until task 7.1 deletes them; `reviewChecklistService.ts` and `retrievalService.ts` stop depending on them in task 6. The backend build is expected to be green again at checkpoint 8.
- The Indexer status/run endpoints and the key-pool Indexer triggers are added in task 5 (not task 4), because they depend on `indexer.ts`.
- Each task references specific requirement clauses for traceability.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.4", "1.5", "2.1", "4.1"] },
    { "id": 1, "tasks": ["1.3", "2.2", "2.3", "2.4"] },
    { "id": 2, "tasks": ["3.1"] },
    { "id": 3, "tasks": ["3.2"] },
    { "id": 4, "tasks": ["4.2"] },
    { "id": 5, "tasks": ["4.3", "4.4", "5.1"] },
    { "id": 6, "tasks": ["5.2", "5.3"] },
    { "id": 7, "tasks": ["6.1", "6.2"] },
    { "id": 8, "tasks": ["7.1"] },
    { "id": 9, "tasks": ["9.1", "9.2", "9.3", "9.4", "9.5", "9.8", "9.12", "11.1", "11.2", "11.3", "11.4"] },
    { "id": 10, "tasks": ["9.6", "9.7", "9.10"] },
    { "id": 11, "tasks": ["9.9", "9.11"] },
    { "id": 12, "tasks": ["9.13"] }
  ]
}
```
