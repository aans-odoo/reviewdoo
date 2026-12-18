# Design Document: Simplified Gemini AI Config

## Overview

This design replaces per-user `AIModelConfig` rows with one team-wide pool of Gemini API keys (`GeminiPoolKey`). The embedding model, its formatting, and its 768 dimension are fixed in one backend module. Embeddings are written only by a background Indexer, and saving a checklist never waits on Gemini. Every stored vector carries the model that produced it, so a model change makes old vectors stale and the next startup re-indexes them.

Key decisions:

| Decision | Choice | Why |
|---|---|---|
| Embedding model | `gemini-embedding-001` at `outputDimensionality: 768` | Stable, text-only, native `taskType` (`RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY`), 768 is a recommended size. `gemini-embedding-2` is also stable but is multimodal-first, uses prompt-prefix formatting for text, and its vectors are incompatible with 001. Swapping later is a one-module change plus an automatic re-index. |
| Key auth to Google | `x-goog-api-key` header only | Matches Google's REST examples, keeps keys out of URLs and access logs (today's code puts `?key=` in the URL). |
| Cooldown state | In memory only, keyed by `GeminiPoolKey.id` | Req 6.1 scopes it to the backend process. Cooldowns last seconds to minutes, so persisting them would add a DB write on every 429 for no benefit. A restart clears them, and the next 429 sets them again. |
| Round-robin cursor | In memory (`lastSelectedKeyId`) | Same reasoning. "Next key after the last one picked" in stable `(createdAt, id)` order stays correct as keys are added or removed. |
| Fingerprint | HMAC-SHA256 over the trimmed key, keyed by HKDF(ENCRYPTION_KEY) | Detects duplicates without storing a reversible value. Ciphertexts can't be compared because AES-GCM uses a random IV. |
| "Queue" for the Indexer | DB state (missing/stale embedding) plus an in-process trigger | No queue table is needed. A missing or stale row *is* the work item, so a restart loses nothing. |
| Migration | One transactional SQL migration plus a carry-over script that runs **before** `prisma migrate deploy` and writes a staging table | Decryption needs Node and ENCRYPTION_KEY. Staging the computed hint and fingerprint lets one SQL transaction do the carry-over and drop `AIModelConfig` together (see Migration). |

Sources: [Gemini embeddings guide](https://ai.google.dev/gemini-api/docs/embeddings) (model versions table: both models stable; 001 updated June 2025, 2,048 input tokens; 768/1536/3072 recommended; 001 needs manual normalisation below 3072; task types for 001; header auth in REST samples). [Prisma discussion #3774](https://github.com/prisma/prisma/discussions/3774) and [prisma/orm#22922](https://github.com/prisma/orm/issues/22922) (Postgres migrations are not wrapped in a transaction automatically, so we add `BEGIN; … COMMIT;` explicitly). Content was rephrased for compliance with licensing restrictions.

## Architecture

```mermaid
flowchart LR
  subgraph Frontend
    AIK[AI Keys page /ai-config]
    RCP[Review Checklists page]
    FD[Checklist form dialog]
    MN[Migration notice]
    H[useKeyPoolStatus]
  end
  subgraph Backend
    R1[/ai-keys routes/]
    R2[/review-checklists routes/]
    R3[/retrieval route/]
    KPS[keyPoolService]
    RCS[reviewChecklistService]
    RS[retrievalService]
    ES[embeddingService]
    IDX[indexer]
    KR[keyRotation]
    GC[geminiClient]
    CFG[(config/embedding.ts)]
  end
  DB[(Postgres + pgvector)]
  G[Gemini API]

  AIK --> R1 --> KPS
  MN --> R1
  H --> R1
  RCP --> R2
  FD --> R2
  R2 --> RCS
  R3 --> RS
  KPS -- validate key --> GC
  KPS -- trigger --> IDX
  RCS -- trigger --> IDX
  RCS -- query embedding --> ES
  RS --> ES
  IDX --> ES
  ES --> KR --> GC --> G
  ES -.reads.-> CFG
  KPS & RCS & RS & IDX & KR --> DB
```

### Add key

```mermaid
sequenceDiagram
  participant U as User
  participant FE as Add Gemini key dialog
  participant API as POST /ai-keys
  participant KPS as keyPoolService
  participant GC as geminiClient
  participant DB
  U->>FE: paste key, tick consent, Add
  FE->>API: { apiKey, consent: true }
  API->>KPS: addKey(user, apiKey, consent)
  KPS->>KPS: trim, length, consent checks
  KPS->>DB: fingerprint exists? owner count < 5?
  KPS->>GC: embedContent(plaintext, test text) [x-goog-api-key]
  GC-->>KPS: vector or GeminiError(category)
  alt Valid_Vector
    KPS->>DB: tx: lock owner row, recount, INSERT GeminiPoolKey(encrypted)
    KPS->>KPS: indexer.requestRun('key-added')
    API-->>FE: 201 { key, hasActiveKey: true }
    FE->>FE: clear key state, close, refresh list
  else failure
    API-->>FE: 422 { message: "Key rejected by Gemini" | ... }
  end
```

### Save checklist, then the Indexer

```mermaid
sequenceDiagram
  participant FE
  participant RCS as reviewChecklistService
  participant DB
  participant IDX as indexer
  participant ES as embeddingService
  FE->>RCS: PUT /review-checklists/:id (description changed)
  RCS->>DB: tx: UPDATE checklist + DELETE its embedding
  RCS-->>FE: 200 (no Gemini call)
  RCS->>IDX: requestRun('checklist-saved')
  IDX->>DB: SELECT checklists with missing/stale embedding
  loop each candidate
    IDX->>DB: re-read description + embedding model
    IDX->>ES: embedDocument(description)
    ES-->>IDX: Valid_Vector
    IDX->>DB: upsert vector+model WHERE description unchanged
  end
```

### Query embedding with rotation

```mermaid
sequenceDiagram
  participant ES as embeddingService
  participant KR as keyRotation
  participant DB
  participant GC as geminiClient
  ES->>KR: withKey(call)
  KR->>DB: SELECT active keys ORDER BY createdAt, id
  alt no active key
    KR-->>ES: AINotConfiguredError (no request sent)
  end
  KR->>KR: pick next after cursor, skipping cooling/invalid
  KR->>GC: call(decrypt(key A))
  GC-->>KR: 429 retryDelay 30s
  KR->>KR: cooldown A 30s, pick B
  KR->>GC: call(decrypt(key B))
  GC-->>KR: 200
  KR->>DB: UPDATE B.lastUsedAt (async)
  KR-->>ES: values
```

Runtime note: the Indexer runs inside the Express process. Under `npm start` (long-lived Node) it behaves as described. On the Vercel deployment (`backend/vercel.json`), work only continues while an instance is warm, so runs are best-effort there. The startup trigger fires on each cold start, and Admins can press "Re-index now".

## Components and Interfaces

### Backend

#### `src/config/embedding.ts` (new, single source of truth: Req 7.1, 7.2, 7.3)

```ts
export const EMBEDDING_MODEL = 'gemini-embedding-001';
export const EMBEDDING_DIMENSION = 768;
/** gemini-embedding-001 accepts ~2,048 input tokens; cap chars so long diffs never error. */
export const EMBEDDING_MAX_INPUT_CHARS = 8000;
export const KEY_VALIDATION_TEXT = 'Reviewdoo key check: embed this fixed sentence.';

export type EmbedKind = 'document' | 'query';

/** Exact REST body for POST /v1beta/models/{EMBEDDING_MODEL}:embedContent */
export function buildEmbedRequest(text: string, kind: EmbedKind) {
  return {
    model: `models/${EMBEDDING_MODEL}`,
    content: { parts: [{ text: text.slice(0, EMBEDDING_MAX_INPUT_CHARS) }] },
    taskType: kind === 'document' ? 'RETRIEVAL_DOCUMENT' : 'RETRIEVAL_QUERY',
    outputDimensionality: EMBEDDING_DIMENSION,
  };
}
```

- Document (`RETRIEVAL_DOCUMENT`): checklist descriptions (Indexer, and import of current-model vectors).
- Query (`RETRIEVAL_QUERY`): semantic search text, duplicate-check draft description, retrieval diff/file list, and the key-validation text.
- Response shape: `{ "embedding": { "values": number[] } }`.
- If the model moves to `gemini-embedding-2`, only this module changes: drop `taskType` and prefix the text (`task: search result | query: …` / `title: none | text: …`). The README documents this.

#### `src/providers/geminiClient.ts` (replaces `geminiProvider.ts`: Req 11.1, 11.5)

```ts
export type GeminiErrorCategory =
  'rate_limited' | 'key_rejected' | 'upstream_unavailable' | 'network' | 'unexpected_response';

export class GeminiError extends AIProviderError {           // 502, code AI_PROVIDER_ERROR
  constructor(readonly category: GeminiErrorCategory,
              readonly httpStatus?: number,
              readonly retryAfterMs?: number) {
    super(`Gemini request failed: ${category}${httpStatus ? ` (HTTP ${httpStatus})` : ''}`);
  }
}

export async function embedContent(apiKey: string, body: object): Promise<unknown>;
```

- `fetch(`${BASE}/${EMBEDDING_MODEL}:embedContent`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }, body, signal: AbortSignal.timeout(10_000) })`.
- Classification: 429 → `rate_limited` (retry hint from `Retry-After` or the body's `RetryInfo.retryDelay`, reusing `parseRetryAfterMs` / `parseRetryDelayFromBody` moved into this file). 401/403 → `key_rejected`. 400 whose body has `reason: "API_KEY_INVALID"` → `key_rejected` (Gemini reports a malformed or unknown key this way, not as 401). 5xx → `upstream_unavailable`. A fetch throw or abort → `network`. Any other status, or a non-JSON body → `unexpected_response`.
- The response body is read only to classify and is then discarded. The error message carries only category and status, never the body, URL, or key.
- It returns the raw `embedding.values`. Validation happens in `embeddingService`.

#### `src/providers/keyRotation.ts` (reworked from `failoverProvider.ts` via `git mv`: Req 6, 5.11, 5.12)

```ts
export async function withPoolKey<T>(call: (apiKey: string) => Promise<T>): Promise<T>;
export function coolingDownUntil(keyId: string): Date | null;   // for list views
export function hasSelectableKey(): Promise<boolean>;
```

Module state: `cooldownUntil: Map<keyId, epochMs>` and `lastSelectedKeyId: string | null`.

Algorithm per call:
1. Load `SELECT id, "encryptedKey" FROM "GeminiPoolKey" WHERE status='active' ORDER BY "createdAt", id`. If the list is empty, throw `AINotConfiguredError` with no Gemini request (6.6).
2. `tried = new Set()`, `transientRetryUsed = false`.
3. Pick the first key after `lastSelectedKeyId` in cyclic order that is not in `tried` and not cooling down. Set `lastSelectedKeyId` synchronously at pick time, so concurrent calls advance the cursor independently (6.1, 6.9). If no key qualifies: when every untried active key is cooling down, throw `AIKeysBusyError` (6.5). Otherwise rethrow the last error.
4. `call(decrypt(key.encryptedKey))`. Plaintext lives only in this stack frame (11.2).
   - success: fire-and-forget `UPDATE … SET "lastUsedAt"=now()` (6.7) and return.
   - `rate_limited`: `cooldownUntil.set(id, now + (retryAfterMs ?? 60_000))`, record `lastErrorCategory/At`, go to step 3 (6.2).
   - `key_rejected`: `UPDATE status='invalid', lastErrorCategory='key_rejected', lastErrorAt=now()`, go to step 3 (6.3, 5.12).
   - `upstream_unavailable` / `network`: record the error. If `!transientRetryUsed`, set it and go to step 3. Otherwise rethrow (6.4).
   - `unexpected_response`: rethrow (no failover; a key change won't fix a malformed response).
5. Invalid keys never enter the candidate list, and cooling keys are skipped in step 3 (6.8).

The old ingestion-era behaviour (sleep-and-wait when the whole pool is limited, `classifyComment` / `extractInsight` passthroughs) is removed.

#### `src/services/embeddingService.ts` (new: Req 7.3–7.6, 7.9)

```ts
export function isValidVector(v: unknown): v is number[];        // length 768, every element finite
export async function embedDocument(text: string): Promise<number[]>;
export async function embedQuery(text: string): Promise<number[]>;
export async function embedWithKey(apiKey: string, text: string): Promise<number[]>; // key validation, no rotation
export async function writeChecklistEmbedding(
  db: Prisma.TransactionClient | PrismaClient,
  checklistId: string, vector: number[], model: string,
  expectedDescription?: string,
): Promise<boolean>;
```

- Empty or whitespace-only input → `EmptyEmbeddingInputError` (400) before any request (7.4).
- After the call: if `!isValidVector(values)` or the L2 norm is 0 → `InvalidVectorError` (502, `unexpected_response`) (7.5). Otherwise return the L2-normalised vector. The guide asks for normalisation of sub-3072 vectors from 001. Cosine ranking doesn't need it, but it keeps stored vectors uniform.
- `writeChecklistEmbedding` is the **only** code path that writes `ReviewChecklistEmbedding` (7.6, 7.7). It checks `isValidVector` and `model === EMBEDDING_MODEL`, then runs one atomic statement:

```sql
INSERT INTO "ReviewChecklistEmbedding" (id, vector, model, "reviewChecklistId", "createdAt")
SELECT gen_random_uuid(), $1::vector(768), $2, rc.id, NOW()
FROM "ReviewChecklist" rc
WHERE rc.id = $3 AND ($4::text IS NULL OR rc.description = $4)
ON CONFLICT ("reviewChecklistId") DO UPDATE
  SET vector = EXCLUDED.vector, model = EXCLUDED.model, "createdAt" = NOW();
```

  The `description = $4` guard drops the write if the checklist was edited or deleted while Gemini was answering. The function returns `false` in that case, and the edit has already queued its own run.

#### `src/services/keyPoolService.ts` (new; replaces `aiConfigService.ts`: Req 2, 4, 5.13–5.19)

```ts
listKeys(user): Promise<{ hasActiveKey; myKeys: PoolKeyView[]; allKeys?: PoolKeyAdminView[] }>;
getStatus(user): Promise<{ hasActiveKey; migrationNotice: { pending: boolean; keys: { id; keyHint }[] } }>;
addKey(user, input: { apiKey: unknown; consent: unknown }): Promise<PoolKeyView>;
removeKey(user, keyId): Promise<void>;
recheckKey(user, keyId): Promise<{ key: PoolKeyView; ok: boolean; reason?: KeyFailureReason }>;
acknowledgeMigrationNotice(user): Promise<void>;
deleteKeysOwnedBy(tx, userId): Promise<void>;     // used by userService on deactivation
```

`addKey` order (each rejection leaves the pool unchanged):
1. `consent !== true` → `ValidationError('Consent is required')` (2.2).
2. `typeof apiKey !== 'string'`, or `trimmed.length === 0`, or `trimmed.length > 256` → `ValidationError` (2.3).
3. `fp = keyFingerprint(trimmed)`. If a row exists → `ConflictError('This key is already in the pool')` (2.4).
4. Owner count ≥ 5 → `ValidationError('You can add up to 5 keys')` (2.5).
5. `embedWithKey(trimmed, KEY_VALIDATION_TEXT)` (2.6). Map failure to `KeyValidationError(reason)` (422) (2.8):

| Gemini outcome | Reason shown |
|---|---|
| `key_rejected` | "Key rejected by Gemini" |
| `rate_limited` | "Quota exceeded" |
| `upstream_unavailable`, `network` | "Gemini unreachable" |
| `unexpected_response`, invalid vector | "Unexpected response from Gemini" |

6. `$transaction`: `SELECT 1 FROM "User" WHERE id=$1 FOR UPDATE`, recount (≤ 4), then `create({ encryptedKey: encrypt(trimmed), keyHint: trimmed.slice(-4), keyFingerprint: fp, status: 'active', ownerId })` (2.7). A unique violation on `keyFingerprint` (P2002) from a concurrent add maps to the same 409.
7. `indexer.requestRun('key-added')`.

Ownership rule for `removeKey` / `recheckKey`: allowed when `key.ownerId === user.id || user.role === 'admin'`, else `ForbiddenError` (4.4, 4.7). `recheckKey` on an Active key → `ValidationError('Only invalid keys can be re-checked')` (4.6). On success it sets `status='active'`, clears the error fields and the in-memory cooldown, and triggers the Indexer. On failure the key stays `invalid` and `lastErrorCategory/At` is recorded (4.5).

`toView()` maps rows to views. Views never include `encryptedKey` or `keyFingerprint` (11.3).

#### `src/services/indexer.ts` (new: Req 9)

```ts
export function requestRun(reason: 'startup'|'checklist-saved'|'key-added'|'key-rechecked'|'admin'|'retry'): void;
export async function getStatus(): Promise<IndexerStatus>;
```

- Single flight: `running` and `rerunRequested` flags. `requestRun` sets `rerunRequested = true` when a run is in progress. Otherwise it starts `loop()` without awaiting it. `loop` does `do { rerunRequested = false; await runOnce(); } while (rerunRequested)`, so triggers that arrive during a run add exactly one follow-up run (9.2).
- `runOnce`:
  1. If there is no Active key, record `stopReason: 'no_active_key'` and return (9.5).
  2. Candidates: `SELECT rc.id FROM "ReviewChecklist" rc LEFT JOIN "ReviewChecklistEmbedding" e ON e."reviewChecklistId" = rc.id WHERE e.id IS NULL OR e.model IS DISTINCT FROM $EMBEDDING_MODEL ORDER BY rc."createdAt"` (9.3, 9.6).
  3. For each id, sequentially: re-read `description` and the current embedding model. Skip the item if it was deleted or is already current (9.3, 9.9). Call `embedDocument`, then `writeChecklistEmbedding(…, description)`.
  4. `AINotConfiguredError`: stop, leaving the rest untouched (9.5). `AIKeysBusyError`: stop and schedule one `requestRun('retry')` after the soonest cooldown (clamped 5 s–5 min, `unref()`'d timer). Any other error: `failed++`, log `[indexer] item failed: <category>` with no text or key, continue (9.4).
- Status (in memory plus two counts): `{ indexed: COUNT(embeddings WHERE model = EMBEDDING_MODEL), total: COUNT(checklists), running, lastRun: { endedAt, failed, stopReason } | null }` (9.7).
- Triggers: `server.ts` calls `requestRun('startup')` when `NODE_ENV !== 'test'` (9.1, 9.6). `reviewChecklistService` triggers after commit. `keyPoolService` triggers after add and re-check. The admin route triggers on "Re-index now".

#### `src/services/reviewChecklistService.ts` (changed: Req 8, 7.8, 7.10, 10.3, 10.7)

- `create`: one `prisma.reviewChecklist.create`, no AI call. After commit, `indexer.requestRun('checklist-saved')` (8.1, 8.2).
- `update`: one `$transaction`. Update the row and, when `description` changed, `DELETE FROM "ReviewChecklistEmbedding" WHERE "reviewChecklistId" = $1` (8.3). Then trigger the Indexer. An unchanged description leaves the embedding alone (8.4).
- `importReviewChecklists`: per item, inside one `$transaction` per item, create the checklist. If `item.embeddingModel === EMBEDDING_MODEL && isValidVector(item.embedding)`, call `writeChecklistEmbedding` in the same tx. Otherwise ignore the supplied vector (7.8). After the loop, trigger the Indexer once. The `generateMissingEmbeddings` option is removed, and the route ignores it if sent.
- `exportReviewChecklists`: export `embedding` only for current embeddings and add `embeddingModel`. The file `version` becomes 2. v1 files carry no model, so their vectors are ignored on import and re-indexed.
- `semanticSearch(query, { limit, excludeId })`: no `userId`. Calls `embedQuery`. `AINotConfiguredError` → 503 "No Gemini key available" (10.3). The SQL adds `WHERE e.model = $EMBEDDING_MODEL` and keeps `ORDER BY e.vector <=> $1::vector(768)` (7.10, 10.7).

#### `src/services/retrievalService.ts` (changed: Req 10.3, 10.6, 10.9)

- Drops `getEmbeddingProvider` and the `userId` parameter. `embedQuery([diff, ...files].join('\n'))`.
- `AINotConfiguredError` → `ServiceUnavailableError('No Gemini key available')`. Any other embedding failure → `ServiceUnavailableError('Semantic retrieval is temporarily unavailable')`. Both return 503 with no checklists.
- The query adds `e.model = $EMBEDDING_MODEL`. `metadata.modelUsed = EMBEDDING_MODEL`.

#### `src/services/userService.ts` (changed: Req 4.8)

- `updateUser`: when `updates.isActive === false`, run the update and `deleteKeysOwnedBy(tx, userId)` in one `$transaction`.
- `deleteUser`: FK `onDelete: Cascade` removes the keys.

#### `src/utils/encryption.ts` (extended: Req 2.4, 5.6)

```ts
const FINGERPRINT_INFO = 'reviewdoo:gemini-key-fingerprint:v1';
function fingerprintKey(): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(getConfig().encryptionKey, 'hex'),
                              Buffer.alloc(0), FINGERPRINT_INFO, 32));
}
export function keyFingerprint(value: string): string {
  return createHmac('sha256', fingerprintKey()).update(value.trim(), 'utf8').digest('hex');
}
```

HKDF gives a separate subkey, so the AES key is never reused directly as a MAC key. Rotating `ENCRYPTION_KEY` already requires re-encrypting every secret, and it changes fingerprints too. The README notes both.

#### `src/utils/redact.ts` (new: Req 11.4)

`redactError(err: unknown): unknown` deep-copies `message`, `stack`, `details`, and the `cause` chain. It replaces two things with `[REDACTED]`: any value registered via `registerSecret(value)` (the rotation and add/re-check paths register the plaintext for the duration of the call), and anything matching `/AIza[0-9A-Za-z_\-]{35}/`. `errorHandler` logs `redactError(err)` instead of `err`. The Indexer and rotation log only categories and counts. `morgan('dev')` logs method, path, and status, and the key is never in the path.

#### `src/routes/v1/aiKeys.ts` (new; replaces `aiModelConfigs.ts`)

`router.use(authMiddleware)` → 401 for unauthenticated requests (4.9, 11.6). Validators read only `apiKey` and `consent`. Other fields such as `provider`, `modelId`, or `dimension` are ignored (7.2).

#### `src/utils/errors.ts` (changed)

Add `AINotConfiguredError` (503, `AI_NOT_CONFIGURED`, "No Gemini key available"), `AIKeysBusyError` (503, `AI_KEYS_BUSY`, "All keys are busy, try again shortly"), `KeyValidationError` (422, `KEY_VALIDATION_FAILED`), `EmptyEmbeddingInputError` (400), and `InvalidVectorError` (502). `AIRateLimitError` is removed, because rate limits become `GeminiError('rate_limited')`.

### API

All routes are under `/api/v1/ai-keys` and require JWT. `/ai-model-configs` is removed.

| Method | Path | Who | Request | Response |
|---|---|---|---|---|
| GET | `/ai-keys` | any | none | `{ hasActiveKey, myKeys: PoolKeyView[], allKeys?: PoolKeyAdminView[] }`. `allKeys` is sent to Admins only (4.2, 4.3) |
| GET | `/ai-keys/status` | any | none | `{ hasActiveKey, migrationNotice: { pending, keys: [{ id, keyHint }] } }` |
| POST | `/ai-keys` | any | `{ apiKey: string, consent: true }` | 201 `{ key: PoolKeyView, hasActiveKey }`. Errors: 400 validation/limit, 409 duplicate, 422 `{ error: { code: 'KEY_VALIDATION_FAILED', message: reason } }` |
| DELETE | `/ai-keys/:id` | owner or admin | none | 200 `{ hasActiveKey }`. 403 for another user's key, 404 if missing |
| POST | `/ai-keys/:id/recheck` | owner or admin | none | 200 `{ key, ok, reason? }`. 400 if the key is Active, 403 for another user's key |
| POST | `/ai-keys/migration-notice/ack` | any | none | 204. Sets `User.keyPoolNoticeAckAt = now()` if null |
| GET | `/ai-keys/indexer` | admin | none | `IndexerStatus` |
| POST | `/ai-keys/indexer/run` | admin | none | 202 `IndexerStatus`. 503 `AI_NOT_CONFIGURED` if no Active key |

Unchanged paths: `POST /review-checklists/semantic-search` (503 when no key) and `POST /retrieval` (503 per 10.3 and 10.6).

### Frontend

| Item | Change |
|---|---|
| `hooks/useKeyPoolStatus.ts` (new; replaces `useEmbeddingModel`) | `useKeyPoolStatus(enabled = true)` → `{ hasActiveKey, migrationNotice, loading, refresh }` from `GET /ai-keys/status`. Skipped when `enabled` is false (anonymous detail view). Defaults `hasActiveKey` to `true` on a network error, so the server stays the source of truth. |
| `pages/AIKeysPage.tsx` (new; replaces `AIModelConfigPage`) at route `/ai-config` | Status `Alert` (`success`: "Semantic features are on"; `info`: "Add a Gemini key to turn on semantic search and duplicate detection") (1.2, 1.3). Card "My keys" with an "Add key" button (1.4). For Admins, a Card "All keys" with an Owner column, plus `IndexingPanel` (1.5). Refetches `GET /ai-keys` after add, remove, or re-check, with no reload (2.9). |
| `components/aiKeys/KeyTable.tsx` | Columns: Key ("…" + `keyHint`, plus a "Carried over" `Badge` when `carriedOver`), Owner (admin table only), Added, Last used, Status (`StatusBadge` Active/Invalid, plus "Cooling down" when `coolingDownUntil` is in the future), Last error (category label). Actions: "Remove" (`ConfirmDialog`) on every row and "Re-check" only when `status === 'invalid'`. No edit action (3.7, 4.1, 4.6, 5.13). |
| `components/aiKeys/AddGeminiKeyDialog.tsx` | See the security cues below (Req 2.1, 2.8, 3). |
| `components/aiKeys/IndexingPanel.tsx` | "X of Y checklists indexed", "Indexing…" while running, last run end time and failed count, and a "Re-index now" button that is disabled when `!hasActiveKey` or while running. Polls `GET /ai-keys/indexer` every 3 s while `running` (9.7, 9.8). |
| `components/aiKeys/MigrationNoticeDialog.tsx`, mounted in `DashboardLayout` | Opens when `migrationNotice.pending` (5.14, 5.19). Title "Your Gemini key is now in the team pool". Lists `…hint` per key. Body copy per 5.15. Exactly two buttons: "Go to AI Keys" (ack, then `navigate('/ai-config')`) and "Got it" (ack, then close) (5.16, 5.17). Escape and outside clicks are blocked (`onEscapeKeyDown` / `onInteractOutside` → `preventDefault`), and the corner X is hidden via a new `hideClose` prop on `DialogContent`. If the ack call fails, the dialog closes for this page load and reappears next time. Server-side ack covers all devices (5.18). |
| `components/shared/KeyPoolSetupBanner.tsx` (replaces `EmbeddingModelBanner`) | On `ReviewChecklistsPage` while `!hasActiveKey`: "Semantic search and duplicate detection are off. Add a Gemini key in AI Keys." with a `Link` to `/ai-config` and a dismiss X. Dismissal stores `sessionStorage['reviewdoo:setupBannerDismissed:<userId>'] = '1'` (1.6–1.8). |
| `ReviewChecklistsPage.tsx` | Uses `useKeyPoolStatus`. The `semantic` `SelectItem` is `disabled` when `!hasActiveKey`, with a one-line hint "Semantic search needs a Gemini key: add one in AI Keys" linking `/ai-config`. If the user is in semantic mode, the page falls back to `text`. Keyword search and filters are untouched (10.1). On a semantic-search failure, `setError('Semantic search is temporarily unavailable')` and `searchQuery` is kept (10.4). Create, edit, and import buttons are never gated (8.5). |
| `ReviewChecklistFormDialog.tsx` | Removes the blocking overlay (8.5). Prop `hasEmbeddingModel` becomes `similarityCheckEnabled`. When false, it saves directly with no notice (10.2). When true, it calls `findSimilarChecklists`. On error it sets `similarityNote = 'Duplicate check skipped.'` (small muted text under the actions), keeps the values, and calls `doSave()` (10.5). The existing threshold of 0.70, top 5, and descending order are kept (10.8). |
| `ReviewChecklistDetailPage.tsx` | Passes `hasActiveKey` from `useKeyPoolStatus(isAuthenticated)`. |
| `Sidebar.tsx`, `PublicSidebar.tsx`, `lib/loginMessages.ts` | Label "AI Keys" with the `KeyRound` icon. Login message "Log in to manage AI keys." (1.1). |
| `components/ui/dialog.tsx` | Optional `hideClose?: boolean` on `DialogContent`. |
| `AppSettingsPage.tsx` | No change (1.9). |

#### Add Gemini key dialog: security cues (Req 3)

- Title "Add Gemini key". Next to the input label, a `Lock` icon and a `Badge` reading "Encrypted at rest" (3.1).
- Input: `type={reveal ? 'text' : 'password'}`, `value` from local state initialised to `''`, `autoComplete="off"`, `autoCorrect="off"`, `autoCapitalize="off"`, `spellCheck={false}`, `name="gemini-api-key"`. A toggle button (`Eye` / `EyeOff`, `aria-label="Show key"` / "Hide key", `aria-pressed`) flips `reveal`. Only typed text exists to reveal (3.4).
- An always-visible note "How your key is handled" with these exact bullets (3.2):
  - Encrypted with AES-256-GCM before it is stored.
  - Never shown again after saving — only the last 4 characters are displayed.
  - Never written to logs and never returned by the API.
  - Sent only to Google's Gemini API, in a request header.
  - You can remove it at any time; removing deletes it from the database.
- Tip: "Use a dedicated Google Cloud project and restrict the key to the Generative Language (Gemini) API." The link points to [Google's API key docs](https://ai.google.dev/gemini-api/docs/api-key) (3.3).
- Consent: a native `<input type="checkbox" id="consent">` with a `<label>` holding the Consent_Statement. "Add key" is `disabled={!consent || !apiKey.trim() || saving}` (2.1).
- Error: the backend `message` is shown in an `Alert variant="error"` inside the dialog (2.8).
- Cleanup: `reset()` sets `apiKey = ''`, `reveal = false`, `consent = false`, and `error = ''`. It runs on success and in `onOpenChange(false)`. The key is sent only in the POST body, never in a query string, storage, or logs. The app has no analytics (3.5).
- Copy is limited to what the backend enforces. The dialog never claims a key "can't leak" (3.6).

## Data Models

### Prisma schema changes

```prisma
enum GeminiKeyStatus {
  active
  invalid
}

enum GeminiKeyErrorCategory {
  rate_limited
  key_rejected
  upstream_unavailable
  network
  unexpected_response
}

model GeminiPoolKey {
  id                String                  @id @default(uuid())
  encryptedKey      String                  /// AES-256-GCM, base64(iv|tag|ct), same format as encrypt()
  keyHint           String                  /// last 4 chars; UI renders "…" + keyHint
  keyFingerprint    String                  @unique /// hex HMAC-SHA256, see encryption.ts
  status            GeminiKeyStatus         @default(active)
  carriedOver       Boolean                 @default(false)
  ownerId           String
  owner             User                    @relation(fields: [ownerId], references: [id], onDelete: Cascade)
  lastUsedAt        DateTime?
  lastErrorCategory GeminiKeyErrorCategory?
  lastErrorAt       DateTime?
  createdAt         DateTime                @default(now())   /// "added time"
  updatedAt         DateTime                @updatedAt

  @@index([ownerId])
  @@index([status])
}

model User {
  // …existing fields…
  keyPoolNoticeAckAt DateTime?              /// Migration_Notice acknowledged
  geminiPoolKeys     GeminiPoolKey[]
  // aiModelConfigs removed
}

model ReviewChecklistEmbedding {
  id                String                     @id @default(uuid())
  vector            Unsupported("vector(768)")
  model             String?                    /// producing model id; NULL or != EMBEDDING_MODEL = stale
  reviewChecklistId String                     @unique
  reviewChecklist   ReviewChecklist            @relation(fields: [reviewChecklistId], references: [id], onDelete: Cascade)
  createdAt         DateTime                   @default(now())
  // HNSW index lives in SQL only (Prisma can't express hnsw/vector_cosine_ops)
}
// AIModelConfig model and AIUsageType enum removed.
```

Cooldown-until is a Pool_Key attribute held by `keyRotation` in memory and exposed as `coolingDownUntil` in views (see Overview for the rationale).

### API view types (`src/types/api.ts`)

```ts
type KeyFailureReason = 'Key rejected by Gemini' | 'Quota exceeded' | 'Gemini unreachable' | 'Unexpected response from Gemini';

interface PoolKeyView {
  id: string; keyHint: string; status: 'active' | 'invalid'; carriedOver: boolean;
  createdAt: string; lastUsedAt: string | null;
  lastErrorCategory: GeminiErrorCategory | null; lastErrorAt: string | null;
  coolingDownUntil: string | null;
}
interface PoolKeyAdminView extends PoolKeyView {
  owner: { id: string; name: string; email: string; avatarUrl: string };
}
interface IndexerStatus {
  indexed: number; total: number; running: boolean;
  lastRun: { endedAt: string; failed: number; stopReason: 'completed' | 'no_active_key' | 'keys_busy' } | null;
}
```

`CreateAIModelConfigInput`, `UpdateAIModelConfigInput`, `AIModelConfigResponse`, and `TestAIModelConfigResult` are deleted. `src/types/domain.ts` (only `ExtractedInsight`, `Severity`, and `Category`, used solely by the removed providers) is deleted.

### Migration

The carry-over step needs plaintext to compute the hint and the fingerprint (dedupe). Postgres can't decrypt our AES-GCM blobs, and `prisma migrate deploy` applies every pending migration in one go, so a Node step can't sit between two migrations. The approach:

1. **Carry-over step, `prisma/carryOverGeminiKeys.ts`** (runs before `migrate deploy`, using raw SQL through `PrismaClient`):
   - If `to_regclass('"AIModelConfig"')` is null, log "nothing to carry over" and exit 0. This covers fresh databases and reruns after the migration, so the step is idempotent.
   - `SELECT c."userId", c."encryptedKey", c."createdAt" FROM "AIModelConfig" c JOIN "User" u ON u.id = c."userId" WHERE c."providerName" = 'gemini' AND u."isActive" ORDER BY c."createdAt" DESC, c.id`. This takes any `usageType` and any `isActive` value (5.1–5.3).
   - For each row, `decrypt()`, then `trim()`. Rows that are undecryptable, empty, or over 256 characters are skipped and counted (5.7). Compute `keyHint` and `keyFingerprint`, then drop the plaintext reference (5.6).
   - Dedupe by fingerprint: the first row wins, which is the most recent `createdAt` (5.4). Then cap at 5 per user, keeping the most recent (5.5).
   - In one transaction: `DROP TABLE IF EXISTS "GeminiKeyCarryOverStaging"`, `CREATE TABLE "GeminiKeyCarryOverStaging" (id text, "ownerId" text, "encryptedKey" text, "keyHint" text, "keyFingerprint" text, "createdAt" timestamp(3))`, then parameterised inserts. The original ciphertext is kept (5.1). The staging table holds no plaintext.
   - Log only `carried=<n> skipped=<m>`. It never contacts Gemini (5.10).
2. **SQL migration `20260720000000_gemini_key_pool/migration.sql`**, wrapped in `BEGIN; … COMMIT;` (12.4):
   1. Guard `DO $$ … $$`: if `AIModelConfig` exists, the staging table does not, and eligible Gemini rows exist, then `RAISE EXCEPTION 'Run npm run keys:carry-over before prisma migrate deploy'`. This stops anyone from losing keys by skipping step 1.
   2. Create the enums, `GeminiPoolKey`, its indexes, and the FK (`ON DELETE CASCADE`). Add `User."keyPoolNoticeAckAt"`.
   3. If the staging table exists: `INSERT INTO "GeminiPoolKey" (…, status, "carriedOver", …) SELECT …, 'active', true, … FROM "GeminiKeyCarryOverStaging" s JOIN "User" u ON u.id = s."ownerId" AND u."isActive"`, then `DROP TABLE "GeminiKeyCarryOverStaging"` (5.1, 5.11, 12.1). No OpenRouter row is ever staged.
   4. `DROP TABLE "AIModelConfig"; DROP TYPE "AIUsageType";`. This runs after step 3 inside the same transaction (5.8, 12.1).
   5. `DELETE FROM "ReviewChecklistEmbedding" WHERE vector_dims(vector) <> 768;`, then `ALTER TABLE "ReviewChecklistEmbedding" ALTER COLUMN vector TYPE vector(768) USING vector::vector(768);`, then `ADD COLUMN "model" TEXT;`, then `CREATE INDEX "ReviewChecklistEmbedding_vector_hnsw_idx" ON "ReviewChecklistEmbedding" USING hnsw (vector vector_cosine_ops);` (12.2). Surviving 768-length vectors have `model = NULL`, so they are stale and get re-indexed. HNSW requires pgvector ≥ 0.5.0.
   6. No statement touches `ReviewChecklist`, `Reference`, `Category`, `User` values, or `AppSettings` (12.3).
3. **Failure and rerun**: if the SQL fails, Postgres rolls back the whole transaction. `AIModelConfig` and the staging table survive and the pool is untouched (5.9). Prisma marks the migration failed. The operator fixes the cause, runs `npx prisma migrate resolve --rolled-back 20260720000000_gemini_key_pool`, and redeploys. The carry-over step rebuilds staging from scratch on every run.

**Deploy steps** (`backend/package.json`):

```json
"keys:carry-over": "tsx prisma/carryOverGeminiKeys.ts",
"start": "npx tsx prisma/carryOverGeminiKeys.ts && npx prisma migrate deploy && npx tsx prisma/seed.ts && node dist/server.js",
"postinstall": "prisma generate && tsx prisma/carryOverGeminiKeys.ts && prisma migrate deploy && tsx prisma/seed.ts"
```

`prisma generate` runs first in `postinstall`. The new client has no `AIModelConfig` model, so the step uses `$queryRaw` / `$executeRaw` only. It also needs `ENCRYPTION_KEY`, `DATABASE_URL`, and `JWT_SECRET` (required by `getConfig()`), which the deploy environment already provides.

Historical migration files keep their `AIModelConfig` references. They are immutable history and are excluded from the Req 12.7 reference check, along with this migration and the carry-over script.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Each property below is an invariant that the code or the database enforces.

### Property 1: Add-key guard

For any add request, a `GeminiPoolKey` row is inserted only if every one of these holds: `consent === true`; the trimmed value is non-empty and at most 256 characters; its fingerprint is not already stored (also enforced by the `@unique` constraint); the owner holds fewer than 5 keys (rechecked under a row lock); and validation returned a Valid_Vector. Every other path returns an error and leaves the pool unchanged. A stored row satisfies `decrypt(encryptedKey) === trimmed` and `keyHint === trimmed.slice(-4)`.

**Validates: Requirements 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8**

### Property 2: Key visibility and authority

For any pool and any Member, `GET /ai-keys` returns only that Member's keys and no `allKeys`. Remove and re-check succeed only for the owner or an Admin. No response body contains `encryptedKey`, `keyFingerprint`, or a plaintext key, because `toView()` is the only serializer.

**Validates: Requirements 4.2, 4.3, 4.4, 4.7, 11.3**

### Property 3: Carry-over selection

For any set of `AIModelConfig` rows, the carried-over set contains only decryptable `gemini` rows of active users, at most one key per fingerprint (owned by the most recent row's user), and at most the 5 most recent keys per user. Each carried-over key is `active`, has `carriedOver = true`, and keeps its original ciphertext.

**Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5, 5.7, 12.1**

### Property 4: Rotation selection

For any sequence of calls, `keyRotation` selects only keys with `status = 'active'` that are not cooling down. When N Active keys are stable and none is cooling, N consecutive successful calls use each key exactly once. When the pool has no Active key, it sends no request and raises `AINotConfiguredError`.

**Validates: Requirements 6.1, 6.6, 6.8, 6.9, 10.3**

### Property 5: Failover outcome

For any failing call: a 429 puts that key in cooldown and moves on to the next key; `key_rejected` sets that key `invalid` and moves on; transient failures (5xx, network, timeout) cause at most one retry per call. When every Active key is cooling down, the call raises `AIKeysBusyError`.

**Validates: Requirements 6.2, 6.3, 6.4, 6.5, 5.12**

### Property 6: Vector validity and provenance

For any vector returned by `embeddingService` or stored in `ReviewChecklistEmbedding`, its length is 768 and every element is finite. This is guarded by `isValidVector` in the single write path and by the `vector(768)` column type, and pgvector also rejects NaN and Infinity. Every stored vector is written in one statement together with `model`. Every similarity query filters on `model = EMBEDDING_MODEL`, and import ignores vectors whose model differs from `EMBEDDING_MODEL`.

**Validates: Requirements 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 10.7**

### Property 7: Save never waits on AI

For any create, update, or import, the request path makes no Gemini call. An update that changes the description deletes the embedding in the same transaction. An update that leaves the description unchanged keeps the embedding as it was.

**Validates: Requirements 8.1, 8.3, 8.4**

### Property 8: Indexer convergence and idempotence

At most one run is active at a time, and any number of triggers during a run produce exactly one follow-up run. A run embeds only checklists whose embedding is missing or stale when they are processed. A run that starts with every embedding current sends zero requests. A run with zero failures leaves no missing or stale embedding among checklists that were not edited during the run, because the write guard is `description = expected`.

**Validates: Requirements 9.2, 9.3, 9.9, 9.10**

### Property 9: No key exposure

For any request, the key travels only in the `x-goog-api-key` header. `GeminiError` messages contain only a category and an HTTP status. For any logged error tree, `redactError` output contains no registered key value and no `AIza…` token.

**Validates: Requirements 11.1, 11.4, 11.5**

## Error Handling

| Condition | Error / status | Client behaviour |
|---|---|---|
| Unauthenticated `/ai-keys/*` | 401 `UNAUTHORIZED` | Existing interceptor redirects to login |
| Consent missing, bad length, key limit | 400 `VALIDATION_ERROR` | Message shown in the add dialog |
| Duplicate key | 409 `CONFLICT` "This key is already in the pool" | Shown in the add dialog |
| Validation failed | 422 `KEY_VALIDATION_FAILED` with one of the four reasons | Shown in the add dialog. Nothing stored |
| Member acts on another user's key | 403 `FORBIDDEN` | Not reachable from the UI (actions hidden) |
| Re-check on an Active key | 400 | Not reachable from the UI |
| No Active key (search, similarity, retrieval, re-index) | 503 `AI_NOT_CONFIGURED` "No Gemini key available" | UI disables semantic controls ahead of time |
| All keys cooling | 503 `AI_KEYS_BUSY` "All keys are busy, try again shortly" | Search shows "Semantic search is temporarily unavailable". Similarity check is skipped with an inline note |
| Gemini failure after failover | 502 `AI_PROVIDER_ERROR` (`category`, `httpStatus` only) | Same as above. Retrieval maps it to 503 |
| Empty embedding input | 400 | Prevented by route validators |
| Invalid vector from Gemini | 502 (`unexpected_response`) | Indexer counts it as a failure. Query paths behave as above |
| Indexer write races with an edit or delete | Write is skipped (`false`) | None. The edit has already queued a run |
| Migration guard or SQL failure | Exception, full rollback | Operator runs `migrate resolve --rolled-back` and redeploys |
| Undecryptable carried-over key | Row skipped, count logged | None |

All unhandled errors are logged through `redactError`. `errorHandler` keeps returning a generic 500 body for non-`AppError`s.

## Removal List (Req 12.5–12.7)

Backend:
- `src/routes/v1/aiModelConfigs.ts` and its registration in `src/routes/index.ts` (replaced by `aiKeys.ts` at `/ai-keys`).
- `src/services/aiConfigService.ts` (all of it; `keyPoolService.ts` replaces it).
- `src/providers/openRouterProvider.ts`, `src/providers/geminiProvider.ts` (replaced by `geminiClient.ts`), and `src/providers/aiProvider.ts` (the retry-hint parsers move into `geminiClient.ts`; the `AIProvider` interface, `ClassifyCommentResult`, `classifyComment`, and `extractInsight` are deleted).
- `src/providers/failoverProvider.ts` is reworked and renamed (`git mv`) to `keyRotation.ts`. `src/providers/failoverProvider.test.ts` is deleted: it covers only the removed `classifyComment` / sleep-and-wait behaviour, and no new tests are added per the user's constraint.
- `src/types/domain.ts`, and the AI-config types in `src/types/api.ts`.
- `AIRateLimitError` in `src/utils/errors.ts`.
- `prisma/seed.ts`: the AI-config block and `seedEncrypt`.
- `.env.example` and the README env table: `GEMINI_API_KEY` and `OPENROUTER_API_KEY`. Stale ingestion-era README sections that mention `processing` models are trimmed where they reference AI config.

Frontend:
- `pages/AIModelConfigPage.tsx`, `hooks/useEmbeddingModel.ts`, `components/shared/EmbeddingModelBanner.tsx`, and their imports and route usage. (No frontend tests reference them.)

After cleanup, `grep -rE "AIModelConfig|AIUsageType|text-embedding-004|aiConfigService|openRouter|classifyComment|extractInsight|useEmbeddingModel|EmbeddingModelBanner" backend/src backend/prisma/seed.ts frontend/src` must return nothing. Matches in historical migrations, the new migration, and `carryOverGeminiKeys.ts` are allowed. `npm run build` must pass in both packages and the remaining tests must pass (12.7).

## Docs and Seed (Req 11.6, 13)

- `prisma/seed.ts`: creates no `GeminiPoolKey` and makes no network calls. Users, categories, and app settings are upserted as they are today, so the seed is idempotent and exits 0 (13.1).
- `frontend/src/pages/HowToUsePage.tsx`: add one step, "Turn on semantic search: open **AI Keys** and add a Gemini key", with a link to [Google AI Studio](https://aistudio.google.com/app/apikey). No provider, model, or dimension choices. `AboutPage.tsx` line ~385: "each user configures under AI Config" becomes "turned on by adding a Gemini key in AI Keys" (13.2).
- `backend/README.md`:
  - Replace the "AI Model Configuration" API table with the `/ai-keys` table.
  - Explain that keys are added on AI Keys, and that keys from the same Google Cloud project share one quota (13.3).
  - "Changing the embedding model": edit `src/config/embedding.ts`; the new model must support 768-dimension output; the next startup re-indexes everything (13.4).
  - "Upgrading": Gemini keys from the old AI config move into the pool as Active, each owner sees a one-time notice and can remove the key, and OpenRouter keys are dropped. Document the deploy order (`keys:carry-over` → `migrate deploy`) and the `migrate resolve` recovery (13.5).
  - Security: serve Reviewdoo over HTTPS in production, and keep `ENCRYPTION_KEY` out of database backups, because anyone holding both can decrypt stored keys. Rotating `ENCRYPTION_KEY` invalidates stored keys and fingerprints (11.6).
- `backend/.env.example`: no Gemini key, model, or dimension variables (13.6).

## Requirement Traceability

| Design section | Requirements |
|---|---|
| Overview / key decisions, `config/embedding.ts` | 7.1, 7.2, 7.3 |
| `geminiClient.ts` | 11.1, 11.5, 2.8 (categories) |
| `keyRotation.ts` | 5.11, 5.12, 6.1–6.9 |
| `embeddingService.ts` | 7.3–7.7, 7.9 |
| `keyPoolService.ts`, `/ai-keys` API | 2.2–2.8, 4.1–4.9, 5.14–5.19, 7.2, 11.3, 11.6 |
| `encryption.ts` fingerprint, `redact.ts` | 2.4, 5.6, 11.2, 11.4 |
| `indexer.ts` | 9.1–9.10 |
| `reviewChecklistService.ts` | 7.8, 7.10, 8.1–8.4, 10.3, 10.7 |
| `retrievalService.ts` | 10.3, 10.6, 10.9 |
| `userService.ts` | 4.8 |
| Frontend: AI Keys page, KeyTable, IndexingPanel | 1.1–1.5, 1.9, 2.9, 3.7, 4.1, 4.6, 5.13, 9.7, 9.8 |
| Frontend: Add Gemini key dialog | 2.1, 2.8, 3.1–3.6 |
| Frontend: Setup banner, Migration notice | 1.6–1.8, 5.14–5.19 |
| Frontend: checklists page, form dialog, detail page | 8.5, 10.1, 10.2, 10.4, 10.5, 10.8 |
| Data Models, Migration, deploy steps | 5.1–5.10, 7.7, 12.1–12.4 |
| Removal list | 12.5–12.7 |
| Docs and Seed | 11.6, 13.1–13.6 |
| Correctness Properties | see each property's "Validates" line |

One deviation for review: `geminiClient` also classifies HTTP 400 with `reason: "API_KEY_INVALID"` as `key_rejected`, because Gemini reports unknown keys that way rather than as 401/403. As a result, rotation marks such keys Invalid, which goes beyond the literal 401/403 in Req 6.3 and 5.12. If you prefer the literal reading, those keys would fail as `unexpected_response` on every call without being marked Invalid.
