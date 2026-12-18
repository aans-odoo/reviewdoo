# Design Document: Review Checklist Pipeline

## Overview

The Review Checklist Pipeline ingests code review feedback that a team's PR authors receive on GitHub, decides which comments are reusable team learnings, deduplicates them against existing knowledge, and stores them as `ReviewChecklist` rows that the existing MCP server already serves to AI IDEs.

This design supersedes the checklist-related portions of the older `review-intelligence-system` design. The prompt generator, guidelines management, MCP server, user/SMTP/admin management, AI provider abstraction, and the existing CRUD/semantic-search for `ReviewChecklist` are already implemented and reused as-is.

The pipeline has six logical stages, run in order on every Raw_Comment from any source (polling cycle, historical fetch, or — optionally — a webhook delivery):

1. **Normalize** — strip bot markers, collapse whitespace, compute content hash.
2. **Qualification Gate** — deterministic rules first, AI classifier only if no rule matches; emits `save | discard` with a reason and confidence.
3. **Insight Extraction** — only if verdict is `save`; calls the processing AI to extract description, severity, category, languages, file patterns.
4. **Embedding** — only if verdict is `save`; embeds the extracted insight description.
5. **Deduplication** — pgvector cosine search; if nearest neighbor is above the threshold, downgrade verdict to `merge`.
6. **Persistence** — create a `ReviewChecklist + Reference` (verdict `save`), attach a `Reference` to the matched checklist (verdict `merge`), or write a `RejectedComment` row (verdict `discard`).

**Primary ongoing ingestion is polling, not webhooks.** The system is targeted at teams that contribute to repositories they don't own — and therefore can't configure webhooks on. A periodic Polling_Fetcher per author re-queries the GitHub Search API every 10 minutes (configurable) over a 1-hour overlap window, pushing any new or edited comments through the same pipeline. Comment-level idempotency on `(externalCommentId, commentKind)` makes the overlap free: already-processed comments skip the AI calls entirely. The Webhook_Handler is preserved as optional infrastructure for installations that *do* have repo-admin access — its only effect when enabled is reducing ingestion latency from minutes to seconds.

Idempotency is enforced at two layers: webhook deliveries (when in use) use the GitHub `X-GitHub-Delivery` header, and per-comment writes use a unique `(externalCommentId, commentKind)` constraint on both `Reference` and `RejectedComment`. Edits are handled identically whether detected by polling (via content hash mismatch) or by a webhook event. Deletes are only handled via webhooks — polling cannot reliably distinguish "comment deleted upstream" from "comment outside our search window," and acting on that ambiguity would be destructive.

The platform-specific code (GitHub REST/GraphQL, webhook payload parsing, signature verification) is isolated behind a `PlatformAdapter` interface, so adding a self-hosted git platform later is a contained adapter implementation, not a pipeline rewrite.

### Key Design Decisions

- **Tracked person is the PR author, not the reviewer** — we watch comments left *on* a team member's PRs, not comments left *by* them on others' PRs. This matches the "stop repeating mistakes our PRs were called out on" use case.
- **Polling is the primary ingestion path** — webhooks would require repo-admin access we don't have. Polling trades a few minutes of latency for "works for any contributor on any repo they can read." For an asynchronous workflow ("review-before-PR-submit"), the latency genuinely doesn't matter.
- **Deletion only via webhooks** — polling can't tell a deleted comment apart from one that fell outside the lookback window. Rather than guess, we keep deleted comments around in the polling-only deployment. Rare problem, big destruction risk if we get it wrong.
- **Two new system-wide configs** — `IngestionGitHubConfig` (one GitHub credential, admin-managed, encrypted) and `IngestionAIConfig` (pointer at one processing + one embedding `AIModelConfig` to use for all ingestion work). Replaces the current "first active admin" hack in webhooks.
- **Qualification Gate is deterministic-first, AI-fallback** — keeps cost and latency down, makes most discards instant and explainable. The AI call uses `temperature=0` so verdicts are reproducible across re-runs of the same comment under the same `gateVersion`.
- **Rejected comments are a first-class table** — admins inspect them in the dashboard, can promote misclassified rejections to checklists in one click. This is the tuning loop that lets the gate improve without re-fetching.
- **Idempotency by external comment id, not by URL** — GitHub comment IDs are stable across edits and URL changes; URLs are not. Existing references with NULL `externalCommentId` (created by the current implementation) get an admin-triggered backfill endpoint.
- **GitHub-only adapter, but isolated** — the pipeline operates only on `RawComment`. Multi-platform is out of scope but enabled by a clean `PlatformAdapter` boundary.
- **PR-level state is not stored** — we re-derive the list of PRs from the GitHub Search API on each polling cycle (with the lookback window narrowing the search); cheap to re-list, expensive to re-process, so idempotency is enforced at the comment level via unique constraints.
- **In-memory job queue stays** — adequate for one team's volume; survives restart by re-enqueuing any `running`/`paused` `IngestionLog` rows on boot from their persisted page cursor, plus restarting the polling scheduler. No Redis, no BullMQ.

### What's Reused (Not Redesigned)

These components are already implemented and the design assumes them as-is:

- `AIProvider` interface and the Gemini/OpenRouter implementations (`backend/src/providers/`)
- `aiConfigService.getActiveProvider(userId, usageType)` — used for *user-scoped* operations only; ingestion uses the new ingestion-scoped provider resolution described in this doc
- `encrypt`/`decrypt` (AES-256-GCM, 32-byte key from `ENCRYPTION_KEY` env var)
- `ReviewChecklist`, `Reference`, `ReviewChecklistEmbedding` Prisma models and `reviewChecklistService` for CRUD/semantic search
- `IngestionLog` model and `ingestionService.listLogs/getLogDetail`
- The `enqueue` job queue at `backend/src/jobs/jobQueue.ts`
- The `MCP server` at `backend/src/mcp/` — no changes; serves existing `ReviewChecklist` rows via tag-based lookup today, MCP retrieval is out of scope

## Architecture

### High-Level Architecture

```mermaid
graph TB
    subgraph External
        GH[GitHub<br/>REST + Search]
        AI[AI Providers<br/>Gemini / OpenRouter]
    end

    subgraph Backend["Backend"]
        SCHED[Polling Scheduler<br/>per-author cadence]
        WH["Webhook Handler<br/>(optional)"]
        HIST[Historical Fetcher<br/>one-shot per author]
        IGC[Ingestion GitHub<br/>Config Service]
        IAC[Ingestion AI<br/>Config Service]

        subgraph PlatformAdapter["Platform Adapter"]
            ADP[GitHub Adapter]
        end

        subgraph Pipeline["Ingestion Pipeline"]
            NORM[Normalize]
            GATE[Qualification Gate]
            EXT[Extract Insight]
            EMB[Embed]
            DEDUP[Deduplicate]
            PERSIST[Persist]
        end

        subgraph Stores["Persistence"]
            RC[(ReviewChecklist<br/>+ Reference)]
            RJC[(RejectedComment)]
            EVT[(IngestionEvent)]
            LOG[(IngestionLog)]
            WD[(WebhookDelivery<br/>optional)]
            EMBV[(pgvector)]
        end
    end

    SCHED -->|poll cycle| ADP
    HIST -->|REST| ADP
    GH -->|webhook<br/>optional| WH
    WH --> ADP
    ADP -->|REST| GH

    ADP --> NORM
    NORM --> GATE
    GATE --> EXT
    GATE -->|discard| RJC
    EXT --> EMB
    EMB --> DEDUP
    DEDUP --> PERSIST
    PERSIST --> RC
    PERSIST --> EMBV

    GATE -.uses.-> IAC
    EXT -.uses.-> IAC
    EMB -.uses.-> IAC
    SCHED -.uses.-> IGC
    HIST -.uses.-> IGC

    Pipeline -.emits.-> EVT
    SCHED -.writes.-> LOG
    HIST -.writes.-> LOG
    WH -.uses.-> WD

    IAC -.references.-> AIM[(AIModelConfig)]
```

### Comment Flow (End to End)

```mermaid
sequenceDiagram
    participant GH as GitHub
    participant WH as Webhook Handler
    participant ADP as GitHub Adapter
    participant PIPE as Ingestion Pipeline
    participant GATE as Qualification Gate
    participant AI as Ingestion AI Provider
    participant DB as Postgres + pgvector

    GH->>WH: POST /api/v1/webhooks/github (X-Hub-Signature-256)
    WH->>WH: Verify signature, check X-GitHub-Delivery
    WH->>DB: INSERT WebhookDelivery (unique on deliveryId)
    WH-->>GH: 200 { received: true }

    Note over WH,PIPE: Async after 200

    WH->>ADP: parseWebhookPayload(eventType, body)
    ADP-->>WH: RawComment | null
    WH->>DB: Lookup Author by PR author username
    alt PR author untracked
        WH->>DB: INSERT RejectedComment (untracked_pr_author)
        WH->>DB: IngestionEvent (comment_rejected)
    else PR author tracked
        WH->>PIPE: processRawComment(rawComment, logId)
        PIPE->>PIPE: normalize body, compute contentHash
        PIPE->>GATE: classify(rawComment)

        alt Deterministic rule matches
            GATE-->>PIPE: { discard, reason }
        else No rule matches
            GATE->>AI: classify (temperature=0)
            AI-->>GATE: { classification, confidence, reason }
            GATE-->>PIPE: verdict
        end

        alt verdict = discard
            PIPE->>DB: UPSERT RejectedComment
            PIPE->>DB: IngestionEvent (comment_rejected)
        else verdict = save
            PIPE->>AI: extractInsight (processing model)
            AI-->>PIPE: ExtractedInsight
            PIPE->>AI: generateEmbedding (embedding model)
            AI-->>PIPE: vector
            PIPE->>DB: SELECT 1 - (vec <=> $1) FROM ReviewChecklistEmbedding ORDER BY vec <=> $1 LIMIT 1
            DB-->>PIPE: nearest similarity
            alt similarity >= threshold
                PIPE->>DB: INSERT Reference on existing checklist
                PIPE->>DB: IngestionEvent (dedup_matched, reference_added)
            else
                PIPE->>DB: INSERT ReviewChecklist + Reference + Embedding
                PIPE->>DB: IngestionEvent (checklist_created)
            end
        end
    end
```

### Project Structure (Additions)

```
backend/src/
├── platforms/
│   ├── types.ts                    # PlatformAdapter, RawComment, CommentKind
│   ├── registry.ts                 # registerAdapter / getAdapter(platform)
│   └── github/
│       ├── index.ts                # GitHubAdapter implements PlatformAdapter
│       ├── client.ts               # Fetch wrapper with rate-limit + retry
│       ├── search.ts               # PR search by author (with optional updated:>= filter)
│       ├── comments.ts             # Per-PR comment listing for each kind
│       ├── webhook.ts              # Signature verify + payload parse (optional)
│       └── types.ts                # GitHub-specific shapes
├── services/
│   ├── ingestionGitHubConfigService.ts   # NEW
│   ├── ingestionAIConfigService.ts       # NEW
│   ├── qualificationGate.ts              # NEW
│   ├── rejectedCommentService.ts         # NEW
│   ├── ingestionEventService.ts          # NEW
│   ├── webhookDeliveryService.ts         # NEW (used only when webhook is configured)
│   ├── pollingService.ts                 # NEW — primary ingestion driver
│   └── processingPipeline.ts             # MODIFIED — see below
├── jobs/
│   ├── historicalIngestion.ts            # MODIFIED — uses platform adapter, persists cursor
│   ├── pollingScheduler.ts               # NEW — drives Polling_Fetcher per author
│   └── jobBootstrap.ts                   # NEW — re-enqueues running/paused logs + starts scheduler on boot
├── routes/v1/
│   ├── webhooks.ts                       # MODIFIED — uses adapter, drops "first admin" hack; optional
│   ├── ingestionGitHubConfig.ts          # NEW
│   ├── ingestionAIConfig.ts              # NEW
│   ├── ingestionPolling.ts               # NEW — status endpoint, pause/resume per author
│   ├── rejectedComments.ts               # NEW
│   ├── ingestionLogs.ts                  # MODIFIED — adds /:id/events endpoint
│   ├── ingestionBackfill.ts              # NEW — POST /backfill-reference-keys
│   └── authors.ts                        # MODIFIED — adds POST /:id/refetch and POST /:id/polling/{pause,resume}
└── mcp/
    └── (unchanged)
```

## Components and Interfaces

### 1. Platform Adapter

The adapter contract is the single boundary between platform-specific code and the rest of the system. The pipeline operates only on `RawComment`.

```typescript
// backend/src/platforms/types.ts

export type CommentKind =
  | 'pr_review_body'
  | 'review_comment'
  | 'issue_comment'
  | 'review_thread_reply';

export interface RawComment {
  externalCommentId: string;
  commentKind: CommentKind;
  body: string;
  contentHash: string;          // sha256 of normalized body, populated by pipeline if absent
  commentAuthorUsername: string;
  commentAuthorIsBot: boolean;
  prAuthorUsername: string;
  prUrl: string;
  commentUrl: string;
  parentExternalCommentId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CommentPage {
  comments: RawComment[];
  nextCursor?: string;          // adapter-specific opaque cursor
}

export interface PullRequestRef {
  owner: string;
  repo: string;
  number: number;
  prAuthorUsername: string;
  prUrl: string;
}

export interface PRSearchPage {
  pullRequests: PullRequestRef[];
  nextCursor?: string;
}

export interface RateLimitInfo {
  remaining: number;
  resetAt: Date;
}

export interface AdapterRequestContext {
  /** Decrypted credential for the platform call */
  credential: string;
  /** Optional list of allowed `owner/repo` scopes; empty means all accessible repos */
  allowedScopes: string[];
}

export interface PlatformAdapter {
  readonly platform: string;

  validateUser(ctx: AdapterRequestContext, username: string): Promise<{ exists: boolean; isBot: boolean }>;

  validateCredential(ctx: AdapterRequestContext): Promise<{ ok: boolean; identity?: string; error?: string }>;

  searchPullRequestsByAuthor(
    ctx: AdapterRequestContext,
    username: string,
    cursor?: string
  ): Promise<PRSearchPage>;

  fetchCommentsForPR(
    ctx: AdapterRequestContext,
    pr: PullRequestRef,
    kind: CommentKind,
    cursor?: string
  ): Promise<CommentPage>;

  verifyWebhookSignature(headers: Record<string, string>, rawBody: Buffer): boolean;

  parseWebhookPayload(eventType: string, body: unknown): WebhookParseResult;

  getDeliveryId(headers: Record<string, string>): string | null;
}

export type WebhookParseResult =
  | { kind: 'comment_created'; comment: RawComment }
  | { kind: 'comment_edited'; comment: RawComment; previousContentHash?: string }
  | { kind: 'comment_deleted'; externalCommentId: string; commentKind: CommentKind }
  | { kind: 'ignored'; reason: string };
```

```typescript
// backend/src/platforms/registry.ts

import type { PlatformAdapter } from './types.js';
import { gitHubAdapter } from './github/index.js';

const adapters = new Map<string, PlatformAdapter>([
  ['github', gitHubAdapter],
]);

export function getAdapter(platform: string): PlatformAdapter {
  const a = adapters.get(platform);
  if (!a) throw new Error(`No platform adapter registered for "${platform}"`);
  return a;
}
```

### 2. Ingestion Configuration

#### IngestionGitHubConfig

A single row, admin-managed, encrypted credential. We don't use the existing `AIModelConfig` table for it because the credential and its scoping are GitHub-specific.

```typescript
// backend/src/services/ingestionGitHubConfigService.ts

export type IngestionGitHubCredentialKind = 'pat' | 'app_installation';

export interface IngestionGitHubConfigInput {
  credentialKind: IngestionGitHubCredentialKind;
  credential: string;           // plaintext on input only
  allowedScopes: string[];      // e.g., ["odoo/odoo", "odoo/upgrade"]; empty = all accessible
}

export interface IngestionGitHubConfigResponse {
  credentialKind: IngestionGitHubCredentialKind;
  allowedScopes: string[];
  credentialSet: boolean;       // true iff a credential is stored
  validatedAt: Date | null;
  validationError: string | null;
}

export async function getConfig(): Promise<IngestionGitHubConfigResponse | null>;
export async function upsertConfig(input: IngestionGitHubConfigInput): Promise<IngestionGitHubConfigResponse>;
export async function getAdapterRequestContext(): Promise<AdapterRequestContext>;
```

`upsertConfig` calls `adapter.validateCredential(ctx)` before persisting — if the validation HTTP status is ≥ 400 the call throws `ValidationError` and nothing is written.

`getAdapterRequestContext` is the only function the rest of the system calls. It loads the row, decrypts the credential, returns the `AdapterRequestContext` — or throws `ServiceUnavailableError("missing_ingestion_github_config")` if no row exists.

#### IngestionAIConfig (failover pool)

An *ordered failover pool* per usage type, stored as `IngestionAIPoolEntry` rows (one ordered list for `processing`, one for `embedding`). Each entry references an existing `AIModelConfig` and carries a `priority` (ascending = tried first). All referenced configs must be active and belong to admin users with `isActive=true`. We don't duplicate API keys — we reference the existing per-user configs.

The pool is the resilience mechanism against provider rate limits (HTTP 429): the pipeline tries entries in priority order and fails over to the next on a 429. See "AI provider rate-limit handling" below.

```typescript
// backend/src/services/ingestionAIConfigService.ts

// Array order IS the failover priority (index 0 = primary). Replaces both pools
// atomically; an empty array clears that usage type's pool.
export interface IngestionAIConfigInput {
  processing: string[];   // AIModelConfig ids, in failover order
  embedding: string[];
}

export interface IngestionAIPoolMember {
  configId: string;
  providerName: string;
  modelId: string;
  ownerEmail: string;
  usable: boolean;        // false if the underlying config was deactivated / owner demoted
}

export interface IngestionAIConfigResponse {
  processing: IngestionAIPoolMember[];
  embedding: IngestionAIPoolMember[];
  health: { ok: boolean; missing: Array<'processing' | 'embedding'> };
}

export async function getConfig(): Promise<IngestionAIConfigResponse>;
export async function upsertConfig(input: IngestionAIConfigInput): Promise<IngestionAIConfigResponse>;
export async function getProcessingProvider(): Promise<AIProvider>;
export async function getEmbeddingProvider(): Promise<AIProvider>;
```

`getProcessingProvider` and `getEmbeddingProvider`:

1. Load the ordered `IngestionAIPoolEntry` list for the usage type.
2. Keep only *usable* members: the referenced `AIModelConfig` still exists, has matching `usageType`, has `isActive=true`, and its owning user has `role="admin"` and `isActive=true`. Stale entries are skipped, not fatal.
3. If no usable member remains: throw `ServiceUnavailableError("missing_ingestion_ai_config")`.
4. Decrypt each key, instantiate each provider, and wrap the ordered list in a `FailoverProvider` (implements `AIProvider`, so it's a transparent drop-in for the pipeline/gate/edit handler).

Health for a usage type is "ok" iff its pool has ≥ 1 usable member. There's an `/api/v1/ingestion/ai-config/health` endpoint that returns the health object without throwing, for the dashboard banner.

Migration note: the original singleton `IngestionAIConfig.processingConfigId`/`embeddingConfigId` columns are retained as the data source for the pool migration — each existing pointer is seeded as a priority-0 entry — so upgrades keep working without re-selection.

</content>

### 3. Qualification Gate

The gate is a pure function over a `RawComment` plus the configured AI processing provider. It returns a `QualificationVerdict`. It does not write to the database; the caller (pipeline) decides what to persist.

```typescript
// backend/src/services/qualificationGate.ts

export const GATE_VERSION = 'gate-v1';   // bumped manually when rules or prompt change

export type Verdict = 'save' | 'merge' | 'discard';

export type VerdictReason =
  | 'bot_author'
  | 'self_comment_by_pr_author'
  | 'too_short'
  | 'approval_only'
  | 'acknowledgement_reply'
  | 'question_only'
  | 'empty_after_normalization'
  | 'untracked_pr_author'
  | 'pr_specific_nit'
  | 'question'
  | 'acknowledgement'
  | 'other'
  | 'generalizable_insight';

export interface QualificationVerdict {
  verdict: Verdict;
  verdictReason: VerdictReason;
  verdictConfidence: number;    // 0..1
  gateVersion: string;
  source: 'deterministic' | 'ai';
}

export interface GateDeps {
  processingProvider: () => Promise<AIProvider>;
}

export function makeQualificationGate(deps: GateDeps) {
  return async function classify(comment: RawComment): Promise<QualificationVerdict>;
}
```

#### Deterministic rules (in order)

Each rule receives the normalized body. First match wins.

1. `comment.commentAuthorIsBot || /\[bot\]$/i.test(comment.commentAuthorUsername)` → `bot_author`, confidence `1.0`.
2. `comment.commentAuthorUsername.toLowerCase() === comment.prAuthorUsername.toLowerCase()` → `self_comment_by_pr_author`, confidence `1.0`.
3. `body.replace(/\s+/g, '').length < 12` → `too_short`, confidence `1.0`.
4. Body matches one of the approval phrases (case-insensitive, full content): `lgtm`, `looks good`, `approved`, `ship it`, `+1`, `:+1:`, `👍`, `thanks`, `thank you` → `approval_only`, confidence `1.0`.
5. `commentKind === 'review_thread_reply'` AND body starts with one of (`thanks`, `done`, `fixed`, `updated`, `good catch`, `will do`, `agreed`) (case-insensitive, optional trailing punctuation) → `acknowledgement_reply`, confidence `0.9`.
6. Body ends with `?` AND no imperative verb from the configurable list (`use`, `prefer`, `avoid`, `extract`, `rename`, `move`, `add`, `remove`, `handle`, `validate`, `check`) appears as a whole word → `question_only`, confidence `0.85`.
7. Body is empty after normalization → `empty_after_normalization`, confidence `1.0`. (Defensive — pipeline should catch this earlier.)

If no rule matches, fall through to the AI classifier.

#### AI classifier

```typescript
const CLASSIFIER_PROMPT = `You are a code review comment classifier. Decide whether the following PR review comment is a generalizable team learning that's worth saving as a reusable review checklist, or whether it's PR-specific noise.

Return ONLY a single JSON object with these fields, no surrounding text:
{
  "classification": "generalizable_insight" | "pr_specific_nit" | "question" | "acknowledgement" | "other",
  "confidence": <number between 0 and 1>,
  "reason": "<one short sentence>"
}

Definitions:
- generalizable_insight: an actionable rule, principle, or coding-standard correction that would apply on future PRs (e.g., "always validate user input on the server side", "this should use the existing Logger utility instead of console.log", "extract this duplicated logic into a helper").
- pr_specific_nit: tied to this exact change and not transferable (e.g., "rename this variable from x to y", "you forgot a comma here").
- question: the reviewer is asking for clarification.
- acknowledgement: agreement, thanks, or status update.
- other: anything else.

Comment kind: <COMMENT_KIND>
Comment body:
<BODY>`;
```

The gate calls the processing provider with `temperature: 0` and a strict JSON shape. Behavior on response:

- Valid JSON, `classification == "generalizable_insight"`, `confidence >= 0.6` → verdict `save`, reason `generalizable_insight`.
- Valid JSON, any other classification or `confidence < 0.6` → verdict `discard`, reason = the classification value (`pr_specific_nit`, `question`, `acknowledgement`, `other`).
- Parse fails or schema mismatch → throw `AIProviderError`. The pipeline's retry wrapper handles this; if retries exhaust, the comment is left unprocessed and an `IngestionEvent { kind: 'processing_failed' }` is recorded.

The Gemini provider already supports a JSON-extraction step (`parseInsightResponse` in `geminiProvider.ts`); we add a sibling method on the provider — `classifyComment(prompt: string)` — that runs the same chat call but with `temperature: 0`. This keeps the gate decoupled from provider internals.

```typescript
// Provider interface extension
export interface AIProvider {
  generateEmbedding(text: string): Promise<number[]>;
  extractInsight(comment: string): Promise<ExtractedInsight>;
  classifyComment(prompt: string): Promise<{ classification: string; confidence: number; reason: string }>;
}
```

`classifyComment` is implemented in both Gemini and OpenRouter providers using their respective chat completion endpoints with `temperature: 0` and the JSON-extract helper. Adding the method is non-breaking for callers that only use embedding/insight.

`gateVersion` is the constant `'gate-v1'`. Bumped in code whenever rules or prompt change.

### 4. Ingestion Pipeline

`processingPipeline.ts` is rewritten around the gate. The current direct-to-AI flow becomes the post-gate path.

```typescript
// backend/src/services/processingPipeline.ts (new shape)

export interface PipelineDeps {
  gate: QualificationGate;
  processingProvider: () => Promise<AIProvider>;
  embeddingProvider: () => Promise<AIProvider>;
  similarityThreshold: number;
}

export interface PipelineInput {
  rawComment: RawComment;
  ingestionLogId: string;
}

export interface PipelineOutcome {
  action:
    | 'created'
    | 'merged'
    | 'rejected'
    | 'reference_already_exists'
    | 'rejected_already_exists_updated'
    | 'failed';
  reviewChecklistId?: string;
  referenceId?: string;
  rejectedCommentId?: string;
  verdict?: QualificationVerdict;
  error?: string;
}

export function makePipeline(deps: PipelineDeps) {
  return async function processRawComment(input: PipelineInput): Promise<PipelineOutcome>;
}
```

Internal stages:

```typescript
async function processRawComment(input) {
  // Stage A: normalize (in-process, no IO)
  const normalizedBody = normalizeComment(input.rawComment.body);
  const contentHash = sha256(normalizedBody);
  const comment = { ...input.rawComment, body: normalizedBody, contentHash };

  await emitEvent({ kind: 'comment_seen', externalCommentId: comment.externalCommentId, commentKind: comment.commentKind, ingestionLogId });

  if (!normalizedBody) {
    return persistDiscard(comment, {
      verdict: 'discard',
      verdictReason: 'empty_after_normalization',
      verdictConfidence: 1,
      gateVersion: GATE_VERSION,
      source: 'deterministic',
    });
  }

  // Stage B: qualification gate
  const verdict = await deps.gate(comment);

  if (verdict.verdict === 'discard') {
    return persistDiscard(comment, verdict);
  }

  // Stage C+D: extract + embed (with retry)
  const insight = await withRetry(() => deps.processingProvider().then(p => p.extractInsight(normalizedBody)));
  const vector = await withRetry(() => deps.embeddingProvider().then(p => p.generateEmbedding(insight.description)));

  // Stage E: deduplicate
  const nearest = await findNearestChecklist(vector);
  if (nearest && nearest.similarity >= deps.similarityThreshold) {
    return persistMerge(comment, insight, nearest.reviewChecklistId);
  }

  // Stage F: persist new checklist
  return persistCreate(comment, insight, vector);
}
```

#### Persistence helpers

All three writers are wrapped in a single Prisma transaction. Each handles the unique-constraint violations idempotently.

**`persistCreate`**:

```sql
INSERT INTO ReviewChecklist (...) VALUES (...)
INSERT INTO Reference (externalCommentId, commentKind, contentHash, ...) VALUES (...)
  ON CONFLICT (externalCommentId, commentKind) DO NOTHING
INSERT INTO ReviewChecklistEmbedding (vector, reviewChecklistId, ...) VALUES (...)
```

If the `ON CONFLICT` triggers (which means the comment was already processed concurrently), the transaction rolls back and we re-fetch, then return `reference_already_exists`.

**`persistMerge`**:

```sql
INSERT INTO Reference (externalCommentId, commentKind, contentHash, reviewChecklistId, ...) VALUES (...)
  ON CONFLICT (externalCommentId, commentKind) DO NOTHING
UPDATE ReviewChecklist SET updatedAt = NOW() WHERE id = $1
```

If `ON CONFLICT` triggers, return `reference_already_exists`.

**`persistDiscard`** (used for both gate-discards and content-empty short-circuit):

```sql
INSERT INTO RejectedComment (externalCommentId, commentKind, body, contentHash, commentAuthorUsername, prAuthorUsername, prUrl, commentUrl, verdictReason, verdictConfidence, gateVersion, ...)
  VALUES (...)
  ON CONFLICT (externalCommentId, commentKind) DO UPDATE
    SET body = EXCLUDED.body,
        contentHash = EXCLUDED.contentHash,
        verdictReason = EXCLUDED.verdictReason,
        verdictConfidence = EXCLUDED.verdictConfidence,
        gateVersion = EXCLUDED.gateVersion,
        updatedAt = NOW()
  RETURNING id, (xmax = 0) AS inserted   -- pgvector trick: xmax=0 means actual insert
```

Maps to `action: 'rejected'` (insert) or `action: 'rejected_already_exists_updated'` (update).

#### URL-to-key backfill

If a `Reference` exists with NULL `externalCommentId` but a matching `commentUrl` for the incoming comment, we update that row in place rather than inserting a new one. The pipeline does this lookup before the `ON CONFLICT` insert path:

```sql
SELECT id FROM Reference
WHERE commentUrl = $1
  AND externalCommentId IS NULL
LIMIT 1;
```

If found, `UPDATE` it with the keys instead of inserting. This keeps existing references attached to their existing checklists.

#### Retries

`withRetry` is unchanged from current implementation: 3 attempts, exponential backoff starting at 1s. On final failure: emit `IngestionEvent { kind: 'processing_failed', errorDetails }` and return `action: 'failed'`. The Raw_Comment is *not* persisted as rejected — failed processing is distinct from a gate discard.

### 5. Webhook Handler (Optional)

The Webhook_Handler is **optional infrastructure** — it's only enabled when `WEBHOOK_SECRET` is set in the environment, and it requires the operator to have repo-admin or org-admin access on GitHub to configure the webhook there. For the v1 launch target (a team without repo-admin access), this handler is dormant; the Polling_Fetcher (section 7) handles all ongoing ingestion.

When enabled, the webhook is a strict latency optimization over polling — it produces the same `RawComment` shape and feeds the same pipeline. Comments arriving via webhook are skipped by the next polling cycle automatically via the per-comment idempotency check.

```typescript
// backend/src/routes/v1/webhooks.ts (rewrite)

router.post('/github', async (req, res, next) => {
  try {
    const adapter = getAdapter('github');
    const headers = req.headers as Record<string, string>;
    const rawBody = (req as any).rawBody as Buffer;

    if (!process.env.WEBHOOK_SECRET) {
      throw new ServiceUnavailableError('webhook_secret_not_configured');
    }

    const deliveryId = adapter.getDeliveryId(headers);
    if (!deliveryId) throw new ValidationError('missing_delivery_id');

    if (!adapter.verifyWebhookSignature(headers, rawBody)) {
      throw new UnauthorizedError('Invalid webhook signature');
    }

    // Insert WebhookDelivery — unique on deliveryId
    const inserted = await webhookDeliveryService.recordIfNew(deliveryId);
    if (!inserted) {
      return res.status(200).json({ received: true, deduplicated: true });
    }

    const eventType = headers['x-github-event'] as string;
    const parsed = adapter.parseWebhookPayload(eventType, req.body);

    if (parsed.kind === 'ignored') {
      return res.status(200).json({ received: true, ignored: parsed.reason });
    }

    // Acknowledge before doing any AI work
    res.status(200).json({ received: true });

    setImmediate(() => handleParsedEvent(parsed).catch(() => {}));
  } catch (err) {
    next(err);
  }
});
```

`handleParsedEvent` is async-only:

```typescript
async function handleParsedEvent(parsed: WebhookParseResult) {
  // 1. Look up Author by prAuthorUsername (in `comment` field for created/edited; needs separate lookup for deleted)
  // 2. If author untracked → persist RejectedComment with reason="untracked_pr_author", emit event, done.
  // 3. Create IngestionLog row { source: "webhook:github", platform: "github", authorId, status: "running" }.
  // 4. Dispatch by kind:
  //    - comment_created → pipeline.processRawComment
  //    - comment_edited  → editHandler.applyEdit
  //    - comment_deleted → editHandler.applyDelete
  // 5. On success/failure, update IngestionLog.
}
```

The current "first active admin user" hack at `webhooks.ts:91-99` is removed entirely — the pipeline now uses `IngestionAIConfig` exclusively, and if it's missing the pipeline call fails and the IngestionLog is marked `failed` with `errorDetails="missing_ingestion_ai_config"`.

### 6. Edit and Delete Handler

```typescript
// backend/src/services/editHandler.ts

export async function applyEdit(rawComment: RawComment, ingestionLogId: string): Promise<void>;
export async function applyDelete(externalCommentId: string, commentKind: CommentKind, ingestionLogId: string): Promise<void>;
```

`applyEdit` algorithm:

```typescript
async function applyEdit(rawComment: RawComment, ingestionLogId: string) {
  const existingRef = await prisma.reference.findUnique({
    where: { externalCommentId_commentKind: { externalCommentId, commentKind } },
    include: { reviewChecklist: { include: { embedding: true } } },
  });

  if (existingRef) {
    // Re-run pipeline on new body
    const verdict = await gate(rawComment);

    if (verdict.verdict === 'discard') {
      // Promote to RejectedComment, drop reference, orphan-cleanup parent
      await prisma.$transaction([
        prisma.reference.delete({ where: { id: existingRef.id } }),
        prisma.rejectedComment.upsert({ ... }),
      ]);
      await orphanCleanup(existingRef.reviewChecklistId);
      emitEvent({ kind: 'edit_applied', verdict: 'discard', ... });
      return;
    }

    // verdict is save → re-extract + re-embed, then dedup against OTHER checklists (not parent)
    const insight = await processingProvider.extractInsight(rawComment.body);
    const vector = await embeddingProvider.generateEmbedding(insight.description);
    const nearest = await findNearestChecklistExcluding(vector, existingRef.reviewChecklistId);

    if (nearest && nearest.similarity >= threshold) {
      // Reattach reference to new parent, orphan-cleanup old parent
      await prisma.reference.update({
        where: { id: existingRef.id },
        data: { reviewChecklistId: nearest.reviewChecklistId, contentHash: rawComment.contentHash, description: insight.description },
      });
      await orphanCleanup(existingRef.reviewChecklistId);
      emitEvent({ kind: 'edit_applied', verdict: 'merge', reattached: true });
    } else {
      // In-place update of reference + parent body unchanged (per requirement 11.1: only Reference fields update)
      await prisma.reference.update({
        where: { id: existingRef.id },
        data: { contentHash: rawComment.contentHash, description: insight.description },
      });
      emitEvent({ kind: 'edit_applied', verdict: 'save', reattached: false });
    }
    return;
  }

  // No existing Reference — check RejectedComment
  const existingRejected = await prisma.rejectedComment.findUnique({
    where: { externalCommentId_commentKind: { externalCommentId, commentKind } },
  });

  if (existingRejected) {
    // Re-run gate on new body; either update RejectedComment (still discard) or run full pipeline (now save)
    const verdict = await gate(rawComment);
    if (verdict.verdict === 'discard') {
      await prisma.rejectedComment.update({ ... });
      emitEvent({ kind: 'edit_applied', verdict: 'discard', updatedRejected: true });
    } else {
      await prisma.rejectedComment.delete({ where: { id: existingRejected.id } });
      await pipeline.processRawComment({ rawComment, ingestionLogId });
      emitEvent({ kind: 'edit_applied', verdict: verdict.verdict, promotedFromRejected: true });
    }
    return;
  }

  // Unknown comment — process as new
  emitEvent({ kind: 'edit_for_unknown_comment' });
  await pipeline.processRawComment({ rawComment, ingestionLogId });
}
```

`applyDelete` is straightforward: delete the `Reference` if present (then orphan-cleanup), else delete the `RejectedComment` if present, else emit `edit_for_unknown_comment`.

```typescript
async function orphanCleanup(reviewChecklistId: string) {
  const remaining = await prisma.reference.count({ where: { reviewChecklistId } });
  if (remaining === 0) {
    // Cascade deletes the embedding via FK
    await prisma.reviewChecklist.delete({ where: { id: reviewChecklistId } });
  }
}
```

### 7. Polling Fetcher (Primary Ongoing Ingestion)

The Polling_Fetcher is the system's primary ongoing ingestion mechanism — it covers the case where webhooks aren't available (no repo-admin access). A scheduler runs per-author cycles at a configurable cadence; each cycle is a narrow re-run of the same logic the Historical Fetcher uses, just scoped to a recent time window.

**Design goal:** find any new comments, find any edits to existing ones, miss nothing during outages, and pay zero AI cost for already-seen comments.

```typescript
// backend/src/services/pollingService.ts

export async function runPollingCycle(authorId: string): Promise<PollingCycleResult>;

interface PollingCycleResult {
  authorId: string;
  ingestionLogId: string;
  startedAt: Date;
  completedAt: Date | null;
  status: 'completed' | 'failed';
  commentsSeen: number;
  commentsProcessed: number;   // pipeline ran (not skipped via idempotency)
  commentsSkipped: number;     // skipped via Reference/RejectedComment unique constraint
  edits: number;               // detected via contentHash mismatch
  errorDetails: string | null;
}
```

```typescript
// backend/src/jobs/pollingScheduler.ts

let timer: NodeJS.Timeout | null = null;

export function startPollingScheduler(): void {
  // Read INGESTION_POLLING_INTERVAL_MIN from config; if INGESTION_POLLING_ENABLED=false, return without starting.
  // The scheduler runs on a single setInterval at the configured cadence.
  // Per tick, it loads all Authors with platform='github' and pollingPaused=false,
  //   sorts by lastIngested ASC (oldest first) so backlogs catch up,
  //   and enqueues runPollingCycle(authorId) onto the existing in-process job queue,
  //   staggered so we don't hit GitHub all at once.
}

export function stopPollingScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
```

#### Per-cycle algorithm

```typescript
async function runPollingCycle(authorId: string): Promise<PollingCycleResult> {
  const author = await prisma.author.findUniqueOrThrow({ where: { id: authorId } });

  if (author.pollingPaused) {
    emitEvent({ kind: 'polling_skipped', meta: { reason: 'paused' } });
    return { /* skipped result */ };
  }

  const adapter = getAdapter(author.platform);
  let ctx: AdapterRequestContext;
  let providers: { processing: AIProvider; embedding: AIProvider };
  try {
    ctx = await ingestionGitHubConfigService.getAdapterRequestContext();
    providers = {
      processing: await ingestionAIConfigService.getProcessingProvider(),
      embedding: await ingestionAIConfigService.getEmbeddingProvider(),
    };
  } catch (err) {
    // Missing IngestionGitHubConfig or IngestionAIConfig — log, skip the cycle.
    const log = await prisma.ingestionLog.create({
      data: { source: 'polling:github', authorId, platform: author.platform, status: 'failed', errorDetails: errorToString(err), startedAt: new Date(), completedAt: new Date() },
    });
    return { /* failed result */ };
  }

  const cycleStartedAt = new Date();
  const lookbackBufferMs = config.pollingLookbackBufferMin * 60 * 1000;
  const lookbackStart = author.lastIngested
    ? new Date(author.lastIngested.getTime() - lookbackBufferMs)
    : author.createdAt;

  const log = await prisma.ingestionLog.create({
    data: { source: 'polling:github', authorId, platform: author.platform, status: 'running', startedAt: cycleStartedAt },
  });
  emitEvent({ kind: 'polling_run_started', ingestionLogId: log.id });

  let prSearchCursor: string | undefined;
  const counters = { seen: 0, processed: 0, skipped: 0, edits: 0 };

  try {
    while (true) {
      const prPage = await callWithRateLimit(() =>
        adapter.searchPullRequestsByAuthor(ctx, author.username, prSearchCursor, { updatedSince: lookbackStart })
      );

      for (const pr of prPage.pullRequests) {
        for (const kind of ['pr_review_body', 'review_comment', 'issue_comment'] as const) {
          let commentCursor: string | undefined;

          while (true) {
            const commentPage = await callWithRateLimit(() => adapter.fetchCommentsForPR(ctx, pr, kind, commentCursor));

            for (const rawComment of commentPage.comments) {
              if (rawComment.commentAuthorUsername.toLowerCase() === author.username.toLowerCase()) continue;
              counters.seen++;

              // Idempotency: skip the pipeline entirely if we've already processed this comment with this contentHash
              const normalizedBody = normalizeComment(rawComment.body);
              const contentHash = sha256(normalizedBody);
              const existingRef = await prisma.reference.findUnique({
                where: { externalCommentId_commentKind: { externalCommentId: rawComment.externalCommentId, commentKind: kind } },
              });

              if (existingRef && existingRef.contentHash === contentHash) {
                emitEvent({ kind: 'reference_already_exists', externalCommentId: rawComment.externalCommentId, commentKind: kind });
                counters.skipped++;
                continue;
              }
              if (existingRef && existingRef.contentHash !== contentHash) {
                // Upstream edit — same handler the optional webhook would call
                await editHandler.applyEdit({ ...rawComment, body: normalizedBody, contentHash }, log.id);
                counters.edits++;
                continue;
              }
              const existingRejected = await prisma.rejectedComment.findUnique({
                where: { externalCommentId_commentKind: { externalCommentId: rawComment.externalCommentId, commentKind: kind } },
              });
              if (existingRejected && existingRejected.contentHash === contentHash) {
                emitEvent({ kind: 'rejected_already_exists', externalCommentId: rawComment.externalCommentId, commentKind: kind });
                counters.skipped++;
                continue;
              }
              if (existingRejected && existingRejected.contentHash !== contentHash) {
                // Edit on a previously-rejected comment
                await editHandler.applyEdit({ ...rawComment, body: normalizedBody, contentHash }, log.id);
                counters.edits++;
                continue;
              }

              // New comment — full pipeline
              const result = await pipeline.processRawComment({ rawComment, ingestionLogId: log.id });
              if (result.action !== 'failed') counters.processed++;
            }

            if (!commentPage.nextCursor) break;
            commentCursor = commentPage.nextCursor;
          }
        }
      }

      if (!prPage.nextCursor) break;
      prSearchCursor = prPage.nextCursor;
    }

    // Advance lastIngested ONLY on successful completion. Anchor to the cycle's start, not its end,
    // so the next cycle's lookback window correctly covers anything posted while we were running.
    await prisma.$transaction([
      prisma.ingestionLog.update({
        where: { id: log.id },
        data: { status: 'completed', completedAt: new Date(), commentsTotal: counters.seen, commentsFetched: counters.processed + counters.edits },
      }),
      prisma.author.update({
        where: { id: authorId },
        data: { lastIngested: cycleStartedAt },
      }),
    ]);
    emitEvent({ kind: 'polling_run_completed', ingestionLogId: log.id, meta: counters });
    return { /* completed result */ };
  } catch (err) {
    await prisma.ingestionLog.update({
      where: { id: log.id },
      data: { status: 'failed', errorDetails: errorToString(err), completedAt: new Date() },
    });
    emitEvent({ kind: 'processing_failed', ingestionLogId: log.id, errorDetails: errorToString(err) });
    return { /* failed result */ };
  }
}
```

**Key invariants:**

- `lastIngested` advances only on successful completion. A failed cycle leaves `lastIngested` as-is so the next cycle re-attempts the same window.
- The lookback buffer (default 60 min) is a safety margin around the polling interval (default 10 min). It guarantees that if Reviewdoo is down for up to 50 minutes (interval + buffer minus some headroom), no comments are lost — the next successful cycle's lookback window covers them.
- Edits are detected by content-hash mismatch; the `editHandler.applyEdit` is the same code path used by the optional webhook's `*.edited` event.
- Deletes are NOT detected by polling. A comment that disappears from search results is assumed to have moved outside the lookback window, not deleted. Deletion handling is reserved for the optional webhook.

**Cost per cycle:**

- One GitHub Search API call per page (typically 1-2 pages per cycle for an active team)
- Three comment-listing calls per active PR (one per `commentKind`)
- Zero AI calls for already-seen comments (idempotency check happens before the pipeline)
- Pipeline AI calls only for genuinely new comments and detected edits

For a team of 10 with 5 active PRs each, expect ~50-80 GitHub API calls per cycle, well within the 5000/hour PAT budget even at a 10-minute interval.

### 8. Historical Fetcher

The job queries the platform adapter for PRs authored by the tracked user, then iterates pages of comments per kind, persisting the cursor on the `IngestionLog` after each page.

```typescript
// backend/src/jobs/historicalIngestion.ts (rewrite)

interface FetchCursor {
  prSearchCursor?: string;
  currentPR?: { owner: string; repo: string; number: number; prAuthorUsername: string; prUrl: string };
  currentKind?: CommentKind;
  currentCommentCursor?: string;
}

async function runHistoricalIngestion(logId: string, authorId: string) {
  const author = await prisma.author.findUniqueOrThrow({ where: { id: authorId } });
  const adapter = getAdapter(author.platform);
  const ctx = await ingestionGitHubConfigService.getAdapterRequestContext();

  await prisma.ingestionLog.update({ where: { id: logId }, data: { status: 'running' } });

  let cursor = await loadCursor(logId);   // resume support
  const seenCount = { value: 0, qualified: 0 };

  try {
    let prSearchCursor = cursor.prSearchCursor;

    while (true) {
      const prPage = await callWithRateLimit(() => adapter.searchPullRequestsByAuthor(ctx, author.username, prSearchCursor));
      emitEvent({ kind: 'page_fetched', logId, kind: 'pr_search' });

      for (const pr of prPage.pullRequests) {
        for (const kind of ['pr_review_body', 'review_comment', 'issue_comment'] as const) {
          let commentCursor = (cursor.currentPR?.number === pr.number && cursor.currentKind === kind) ? cursor.currentCommentCursor : undefined;

          while (true) {
            const commentPage = await callWithRateLimit(() => adapter.fetchCommentsForPR(ctx, pr, kind, commentCursor));
            emitEvent({ kind: 'page_fetched', logId, kind: 'comments', meta: { kind, pr: pr.number } });

            for (const rawComment of commentPage.comments) {
              if (rawComment.commentAuthorUsername.toLowerCase() === author.username.toLowerCase()) continue;   // exclude self

              seenCount.value++;
              const result = await pipeline.processRawComment({ rawComment, ingestionLogId: logId });
              if (result.action !== 'failed' && result.action !== 'reference_already_exists' && result.action !== 'rejected_already_exists_updated') {
                seenCount.qualified++;
              }
              await prisma.ingestionLog.update({ where: { id: logId }, data: { commentsFetched: seenCount.value, commentsTotal: seenCount.value } });
            }

            if (!commentPage.nextCursor) break;
            commentCursor = commentPage.nextCursor;
            await saveCursor(logId, { prSearchCursor, currentPR: pr, currentKind: kind, currentCommentCursor: commentCursor });
          }
        }
      }

      if (!prPage.nextCursor) break;
      prSearchCursor = prPage.nextCursor;
      await saveCursor(logId, { prSearchCursor });
    }

    await prisma.ingestionLog.update({
      where: { id: logId },
      data: { status: 'completed', completedAt: new Date(), commentsTotal: seenCount.value, commentsFetched: seenCount.qualified },
    });
    await prisma.author.update({ where: { id: authorId }, data: { lastIngested: new Date() } });
  } catch (err) {
    await prisma.ingestionLog.update({
      where: { id: logId },
      data: { status: 'failed', errorDetails: errorToString(err), completedAt: new Date() },
    });
  }
}
```

`callWithRateLimit` wraps adapter calls. The adapter raises `RateLimitError` with `resetAt: Date` on 403/`X-RateLimit-Remaining: 0`; the wrapper sets the IngestionLog to `paused`, sleeps until `resetAt + 5s`, then retries. On 5xx it retries up to 3 times with exponential backoff.

`saveCursor`/`loadCursor` persist `cursor` JSON onto the `IngestionLog.cursor` Json column (added in the migration).

`jobBootstrap.ts` runs on server startup:

```typescript
export async function bootstrapPipeline() {
  // 1. Re-enqueue any unfinished historical fetches from their persisted cursor
  const resumable = await prisma.ingestionLog.findMany({
    where: { status: { in: ['running', 'paused'] }, source: 'historical' },
  });
  for (const log of resumable) {
    if (!log.authorId) continue;
    enqueue(() => runHistoricalIngestion(log.id, log.authorId!));
  }

  // 2. Mark any unfinished polling cycles as failed (they're cheap to redo on the next tick)
  await prisma.ingestionLog.updateMany({
    where: { status: { in: ['running', 'paused'] }, source: 'polling:github' },
    data: { status: 'failed', errorDetails: 'process_restart_during_polling', completedAt: new Date() },
  });

  // 3. Start the polling scheduler (unless explicitly disabled)
  if (process.env.INGESTION_POLLING_ENABLED !== 'false') {
    startPollingScheduler();
  }
}
```

Called once from `server.ts` after the Express app starts.

### 9. Rejected Comment Service

Standard CRUD plus a `promote` action.

```typescript
// backend/src/services/rejectedCommentService.ts

export async function listRejected(params): Promise<{ data: RejectedComment[]; pagination }>;
export async function deleteRejected(id: string): Promise<void>;

export async function promoteRejected(id: string, ingestionLogId?: string): Promise<{ reviewChecklistId: string; referenceId: string }> {
  // 1. Load RejectedComment row.
  // 2. Build a synthetic RawComment from its fields.
  // 3. Skip the gate; call pipeline's post-gate path directly:
  //    extractInsight → embed → dedup → persistCreate or persistMerge.
  // 4. On success, delete the RejectedComment row.
  // 5. Emit IngestionEvent { kind: 'promoted_from_rejected', ... }.
}
```

The pipeline exposes the post-gate path as a public function for promotion:

```typescript
export async function processQualifiedComment(comment: RawComment, ingestionLogId?: string): Promise<PipelineOutcome>;
```

### 10. Ingestion Event Service

A thin write-only layer plus a paginated read endpoint per log.

```typescript
// backend/src/services/ingestionEventService.ts

export type EventKind =
  | 'page_fetched'
  | 'comment_seen'
  | 'comment_qualified'
  | 'comment_rejected'
  | 'dedup_matched'
  | 'checklist_created'
  | 'reference_added'
  | 'reference_already_exists'
  | 'processing_failed'
  | 'rate_limited'
  | 'paused'
  | 'resumed'
  | 'edit_applied'
  | 'delete_applied'
  | 'edit_for_unknown_comment'
  | 'promoted_from_rejected';

export async function emit(input: {
  ingestionLogId: string;
  kind: EventKind;
  externalCommentId?: string;
  commentKind?: CommentKind;
  verdict?: Verdict;
  verdictReason?: string;
  verdictConfidence?: number;
  reviewChecklistId?: string;
  referenceId?: string;
  errorDetails?: string;
  meta?: Record<string, unknown>;
}): Promise<void>;

export async function listEvents(logId: string, params): Promise<{ data: IngestionEvent[]; pagination }>;
```

`emit` is fire-and-forget — failures are swallowed and logged so the pipeline never blocks on observability writes.

### 11. Backfill Endpoint

```typescript
// backend/src/routes/v1/ingestionBackfill.ts

router.post('/backfill-reference-keys', authMiddleware, requireRole('admin'), async (req, res, next) => {
  // For all References where externalCommentId IS NULL,
  //   parse url against GitHub URL patterns
  //     /pull/(\d+)#discussion_r(\d+)            -> review_comment, id from group 2
  //     /pull/(\d+)#pullrequestreview-(\d+)      -> pr_review_body, id from group 2
  //     /pull/(\d+)#issuecomment-(\d+)           -> issue_comment, id from group 2
  //   On match: update Reference with externalCommentId + commentKind.
  // Return counts: { processed, matched, unchanged }.
});
```

URL parsing lives in `backend/src/platforms/github/index.ts` so it can be reused by the webhook adapter.

## Data Models

New Prisma models and one model edit. No existing data is destroyed.

```prisma
// New

model WebhookDelivery {
  id          String   @id @default(uuid())
  deliveryId  String   @unique             // X-GitHub-Delivery
  platform    String                       // "github"
  eventType   String?                      // x-github-event
  receivedAt  DateTime @default(now())

  @@index([receivedAt])
}

model RejectedComment {
  id                    String   @id @default(uuid())
  externalCommentId     String
  commentKind           String                       // CommentKind values
  body                  String
  contentHash           String
  commentAuthorUsername String
  prAuthorUsername      String?
  prUrl                 String
  commentUrl            String
  verdictReason         String
  verdictConfidence     Float
  gateVersion           String
  createdAt             DateTime @default(now())
  updatedAt             DateTime @updatedAt

  @@unique([externalCommentId, commentKind])
  @@index([verdictReason])
  @@index([prAuthorUsername])
  @@index([commentAuthorUsername])
  @@index([createdAt])
}

model IngestionEvent {
  id                String        @id @default(uuid())
  ingestionLogId    String
  ingestionLog      IngestionLog  @relation(fields: [ingestionLogId], references: [id], onDelete: Cascade)
  kind              String
  externalCommentId String?
  commentKind       String?
  verdict           String?
  verdictReason     String?
  verdictConfidence Float?
  reviewChecklistId String?
  referenceId       String?
  errorDetails      String?
  meta              Json?
  createdAt         DateTime      @default(now())

  @@index([ingestionLogId, createdAt])
  @@index([kind])
}

model IngestionGitHubConfig {
  id                  String    @id @default(uuid())
  credentialKind      String                          // "pat" | "app_installation"
  encryptedCredential String
  allowedScopes       String[]                        // owner/repo strings
  validatedAt         DateTime?
  validationError     String?
  createdAt           DateTime  @default(now())
  updatedAt           DateTime  @updatedAt
}

model IngestionAIConfig {
  id                  String    @id @default(uuid())
  processingConfigId  String?
  processingConfig    AIModelConfig? @relation("IngestionProcessing", fields: [processingConfigId], references: [id], onDelete: SetNull)
  embeddingConfigId   String?
  embeddingConfig     AIModelConfig? @relation("IngestionEmbedding", fields: [embeddingConfigId], references: [id], onDelete: SetNull)
  createdAt           DateTime  @default(now())
  updatedAt           DateTime  @updatedAt
}
```

Edits to existing models:

```prisma
// Reference: add idempotency keys + content hash
model Reference {
  // existing fields unchanged
  externalCommentId String?
  commentKind       String?
  contentHash       String?

  // Partial unique index — see migration notes below
}

// Author: add polling pause flag
model Author {
  // existing fields unchanged
  pollingPaused Boolean @default(false)
}

// IngestionLog: add cursor and event relation
model IngestionLog {
  // existing fields unchanged
  cursor   Json?                         // resume cursor for historical fetcher
  events   IngestionEvent[]
}

// AIModelConfig: add reverse relations
model AIModelConfig {
  // existing fields unchanged
  ingestionProcessingFor IngestionAIConfig[] @relation("IngestionProcessing")
  ingestionEmbeddingFor  IngestionAIConfig[] @relation("IngestionEmbedding")
}
```

### Migration Notes

The unique index on `Reference (externalCommentId, commentKind)` cannot be a simple `@@unique` because existing rows have NULL keys. We use a partial unique index expressed as a raw SQL migration step:

```sql
CREATE UNIQUE INDEX reference_external_id_kind_unique
  ON "Reference" ("externalCommentId", "commentKind")
  WHERE "externalCommentId" IS NOT NULL AND "commentKind" IS NOT NULL;
```

The Prisma schema records the nullable columns; the partial unique index is added via `prisma migrate dev --create-only` and editing the generated SQL. We don't use `@@unique` on those columns in the schema because that would be a non-partial unique that NULLs cannot collide on (Postgres treats NULLs as distinct), but Prisma's introspection would fight us. A raw SQL partial index is the cleanest path.

`RejectedComment.@@unique([externalCommentId, commentKind])` is non-partial and safe — both columns are NOT NULL.

The migration leaves all existing `Reference` rows untouched. The admin-triggered `POST /api/v1/ingestion/backfill-reference-keys` populates keys retroactively from URLs.

### Entity Relationship (Pipeline-Specific)

```mermaid
erDiagram
    Author ||--o{ IngestionLog : has_many
    IngestionLog ||--o{ IngestionEvent : has_many
    ReviewChecklist ||--o{ Reference : has_many
    ReviewChecklist ||--o| ReviewChecklistEmbedding : has_one
    AIModelConfig ||--o{ IngestionAIConfig : referenced_by_processing
    AIModelConfig ||--o{ IngestionAIConfig : referenced_by_embedding
    IngestionGitHubConfig ||--|| Singleton : "exactly one"
    IngestionAIConfig ||--|| Singleton : "exactly one"

    RejectedComment {
        uuid id PK
        string externalCommentId
        string commentKind
        string verdictReason
        float verdictConfidence
        string gateVersion
    }

    Reference {
        uuid id PK
        string externalCommentId "nullable"
        string commentKind "nullable"
        string contentHash "nullable"
        string url
    }

    WebhookDelivery {
        uuid id PK
        string deliveryId UK
    }
```

## Configuration

New environment variables (all optional):

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `INGESTION_DEDUP_SIMILARITY_THRESHOLD` | Optional | `0.92` | Cosine similarity threshold for merge-as-reference; validated to be in (0, 1) at startup |
| `INGESTION_HISTORICAL_PAGE_SIZE` | Optional | `100` | Page size hint passed to GitHub adapter |
| `INGESTION_HISTORICAL_MAX_RETRIES` | Optional | `3` | Max retries on 5xx in historical fetch |
| `INGESTION_PIPELINE_RETRIES` | Optional | `3` | Max retries on AI provider failures inside the pipeline |
| `INGESTION_POLLING_INTERVAL_MIN` | Optional | `10` | Minutes between polling cycles per author |
| `INGESTION_POLLING_LOOKBACK_BUFFER_MIN` | Optional | `60` | Safety overlap window subtracted from `lastIngested` when computing the polling search filter |
| `INGESTION_POLLING_ENABLED` | Optional | `true` | Master switch; set to `false` to disable polling (useful for tests and one-off ops) |
| `WEBHOOK_SECRET` | Optional | — | When set, enables the optional Webhook_Handler. Absence leaves the route disabled and rejects any incoming POST with 503 |

GitHub credentials and AI keys are *not* environment variables — they live in `IngestionGitHubConfig` and `AIModelConfig` rows, respectively.

`backend/src/config/index.ts` adds these to the `Config` interface and reads them in `loadConfig`.

## API Endpoints

New routes (all under `/api/v1/`):

| Method | Endpoint | Auth | Notes |
|---|---|---|---|
| GET | `/ingestion/github-config` | Session (admin) | Returns kind + allowedScopes + credentialSet flag |
| PUT | `/ingestion/github-config` | Session (admin) | Validates via adapter then upserts |
| GET | `/ingestion/ai-config` | Session (admin) | Returns IDs + health |
| PUT | `/ingestion/ai-config` | Session (admin) | Sets processing/embedding pointer |
| GET | `/ingestion/ai-config/health` | Session (admin) | `{ ok, missing }` |
| GET | `/ingestion/polling/status` | Session (admin) | Per-author `{ lastIngested, pollingPaused, lastRunAt, lastRunStatus }` |
| POST | `/ingestion/backfill-reference-keys` | Session (admin) | One-shot URL parser |
| GET | `/rejected-comments` | Session (admin) | Paginated, filterable |
| POST | `/rejected-comments/:id/promote` | Session (admin) | Skips gate, runs persistence |
| DELETE | `/rejected-comments/:id` | Session (admin) | Hard delete |
| POST | `/authors/:id/refetch` | Session (admin) | Enqueues new historical fetch job |
| POST | `/authors/:id/polling/pause` | Session (admin) | Sets `Author.pollingPaused=true` |
| POST | `/authors/:id/polling/resume` | Session (admin) | Sets `Author.pollingPaused=false` |
| GET | `/ingestion-logs/:id/events` | Session | Paginated event timeline |

Modified routes:

| Endpoint | Change |
|---|---|
| `POST /webhooks/github` *(optional)* | Adapter-driven; new dedup via `WebhookDelivery`; returns 503 if `WEBHOOK_SECRET` unset; rejects untracked PR authors at the route level. Only useful when the operator has GitHub repo-admin to configure the webhook there. |
| `POST /authors` | Validates GitHub username via adapter before insert; on success enqueues exactly one Historical_Fetcher and the per-author polling cycle picks up automatically on its next tick |

The MCP route and tools are unchanged.

## Error Handling

Error codes added to the standardized `ApiErrorResponse.error.code` taxonomy:

- `missing_ingestion_github_config` — pipeline tried to use GitHub adapter without credential
- `missing_ingestion_ai_config` — pipeline tried to use AI without ingestion config
- `webhook_not_configured` — webhook route hit but `WEBHOOK_SECRET` env var unset
- `missing_delivery_id` — webhook delivery missing `X-GitHub-Delivery`
- `github_user_not_found` — author validation failed
- `untracked_pr_author` — internal-only verdict reason, never an HTTP response
- `rate_limited` — internal-only event kind

Failures inside async pipeline work never propagate to HTTP responses; they are recorded as `IngestionLog.errorDetails` and `IngestionEvent { kind: 'processing_failed' }`.

## Testing Strategy

### Unit-level

- **Qualification Gate deterministic rules** — table-driven tests covering every rule + non-matching cases. No AI calls.
- **Qualification Gate AI fallback** — fake `AIProvider.classifyComment` returning known shapes; assert verdict mapping.
- **Normalize** — bot marker stripping, whitespace collapse, hash determinism.
- **Pipeline persistence helpers** — mock Prisma client; assert SQL writes for create/merge/discard paths.
- **Webhook signature verification** — known good/bad signatures against the GitHub adapter directly.
- **GitHub URL parsing for backfill** — table of URL → (id, kind).
- **Edit handler reattachment** — fake nearest-neighbor; assert reference moves and orphan cleanup runs.

### Integration-level

- **Webhook → pipeline → DB** — end-to-end with a real Postgres + pgvector test database (Testcontainers). Send a synthetic GitHub `pull_request_review_comment` payload with a valid signature, assert one `ReviewChecklist` + `Reference` exists, assert the second identical delivery is acknowledged as `deduplicated`.
- **Idempotency** — process the same `RawComment` 3× in a row, assert exactly one `Reference` and zero new `ReviewChecklist` after the first.
- **Edit then re-attach** — process comment A, process comment B (different content), edit A so its new embedding is closest to B's checklist, assert A's reference now points to B's checklist and A's old checklist is cleaned up if orphaned.
- **Rejection promotion** — process a rejected comment, then call `promote`, assert it becomes a `Reference` (or new checklist) and the `RejectedComment` row is gone.
- **Historical fetcher resume** — start a fetch, kill the queue mid-page, restart, assert the cursor resumes and no comment is double-processed.

### Property-based

Per Requirement 18, six properties:

1. **Idempotency**: any number of identical webhook deliveries → at most one `Reference` and one `RejectedComment` per `(externalCommentId, commentKind)`.
2. **Determinism**: same `RawComment` + same `gateVersion` + same `IngestionAIConfig` → same verdict (relies on `temperature=0`).
3. **Gate side-effects**: every `discard` verdict → no `ReviewChecklist`, no `Reference`, exactly one `RejectedComment`.
4. **Merge property**: B's insight similarity to A's checklist ≥ threshold → B becomes a `Reference` on A.
5. **Content equivalence**: same body from same author + same kind processed twice → 0 new `ReviewChecklist`.
6. **Cleanup**: deleted comment whose Reference was the last on its checklist → checklist + embedding both gone.

Test framework: Vitest + fast-check, matching the existing project's stack (already used in `backend/src/utils/jwt.test.ts`).

### What's Not Tested in This Spec

- Live GitHub API calls — adapter unit tests use recorded fixtures, integration tests use a fake adapter.
- AI provider quality — we test that the gate parses provider responses correctly; we don't evaluate classifier accuracy in CI. That's done manually via the Rejected Comments dashboard tuning loop.

## Correctness Properties

These are the invariants the implementation must preserve. They map directly to Requirement 18 from `requirements.md` and serve as targets for property-based tests in the testing strategy above.

### Property 1: Idempotency

**Validates: Requirements 10.1, 10.2, 10.5, 18.1**

For any sequence of N webhook deliveries (N ≥ 1) of the same `(externalCommentId, commentKind, contentHash)` payload processed end-to-end, the post-state must satisfy:

- `count(Reference where externalCommentId = X and commentKind = K) ≤ 1`
- `count(RejectedComment where externalCommentId = X and commentKind = K) ≤ 1`
- `count(Reference) + count(RejectedComment)` for `(X, K)` is ≤ 1

Enforced by: the `(externalCommentId, commentKind)` partial unique index on `Reference`, the full unique constraint on `RejectedComment`, and `ON CONFLICT DO NOTHING` / `DO UPDATE` in the persistence helpers.

### Property 2: Verdict Determinism

**Validates: Requirements 8.6, 18.2**

For any `RawComment` processed twice in a row without intervening configuration changes (same `gateVersion`, same `IngestionAIConfig`), the Qualification Gate must produce the same `verdict` and `verdictReason`.

Enforced by: deterministic rules are pure functions over the normalized body and metadata; the AI fallback uses `temperature: 0` and a fixed prompt template that includes `commentKind` and the verbatim normalized body. Provider-level non-determinism (e.g., load-shedding fallbacks) is the only realistic violation.

### Property 3: Gate Side-Effect Containment

**Validates: Requirements 8.7, 13.1, 18.3**

For any `RawComment` whose verdict is `discard`, the post-state must satisfy:

- No new `ReviewChecklist` is created.
- No new `Reference` is created.
- Exactly one `RejectedComment` exists for `(externalCommentId, commentKind)`.

Enforced by: `persistDiscard` is the only writer on the discard path and it touches only `RejectedComment`. The pipeline has no fallthrough from `discard` to extraction/embedding.

### Property 4: Merge Correctness

**Validates: Requirements 9.2, 9.3, 9.4, 18.4**

For any pair of `RawComment`s A and B where A is processed first and produces `ReviewChecklist` X with embedding `e_X`, and B's extracted-insight embedding `e_B` satisfies `cosine_similarity(e_B, e_X) ≥ similarityThreshold`, the post-state must satisfy:

- B produces no new `ReviewChecklist`.
- A new `Reference` row pointing at X exists with B's `externalCommentId`/`commentKind`/`contentHash`/`url`.
- X's `updatedAt` advances; X's `description`/`severity`/`category`/`languages`/`filePatterns` are unchanged.

Enforced by: `persistMerge` writes only `Reference` + `UPDATE ReviewChecklist SET updatedAt = NOW()`. The dedup query is the canonical nearest-neighbor lookup; no other code path attaches a reference to a checklist.

### Property 5: Content-Equivalence Idempotency

**Validates: Requirements 10.5, 18.5**

For any `RawComment` whose normalized body is byte-identical to a previously processed `RawComment` from the same author with the same `commentKind`, the count of new `ReviewChecklist` rows added by the second processing must be 0.

Enforced jointly by: Property 1 (same `externalCommentId` short-circuits in the persistence helpers) and Property 4 (different `externalCommentId` but identical body produces an identical embedding, which trivially exceeds any threshold below 1.0 against the previous embedding). The threshold default of `0.92` allows for small embedding drift across provider calls.

### Property 6: Cleanup Property

**Validates: Requirements 11.2, 11.4, 18.6**

For any `*.deleted` webhook event targeting an existing `Reference` R on `ReviewChecklist` C:

- R does not exist in the post-state.
- If C had no other `Reference` rows, then C does not exist and `ReviewChecklistEmbedding` for C does not exist.

Enforced by: `applyDelete` deletes R then calls `orphanCleanup`, which deletes C iff `count(Reference where reviewChecklistId = C.id) === 0`. The embedding is deleted via the existing `onDelete: Cascade` foreign key.

### Properties Not Enforced (and Why)

- **Per-user data isolation for ingestion** — there is none, by design. Ingestion uses one system-wide `IngestionAIConfig` and one system-wide `IngestionGitHubConfig`. Per-user isolation applies to manual operations (semantic search, manual checklist creation) via the existing `aiConfigService.getActiveProvider(userId, ...)` path, which this spec does not change.
- **Cross-platform consistency** — the spec is GitHub-only. The platform-adapter boundary in Requirement 19 is a structural property of the codebase, enforced by import discipline, not a runtime invariant.

## Operational Concerns

### Cost

The expensive operations are:

- AI insight extraction (1 call per non-discarded comment): runs only after the gate passes
- AI embedding (1 call per non-discarded comment)
- AI classification (1 call per comment that didn't match a deterministic rule)

For a team of 5-10 developers with normal PR volume, expect a few hundred comments/month → low single-digit dollars/month on Gemini Flash. Historical backfill is one-time; ongoing webhook traffic is steady-state.

The deterministic rules are deliberately broad (LGTM, thanks, short comments, questions) precisely to keep AI call volume down. We expect ≥ 30% of comments to short-circuit at the deterministic stage in a typical team's noise distribution.

### Rate Limits

- **GitHub PAT**: 5,000 requests/hour. Historical fetch for one large author takes single-digit thousands of requests; should fit in one hour. The `paused/resumed` flow handles overflow.
- **GitHub App installation**: 5,000-15,000 requests/hour depending on install. Same flow.
- **Gemini free tier**: 15 RPM, 1M tokens/day. The pipeline serializes AI calls per comment, so RPM is bounded by historical fetch speed (one comment at a time). Token usage per comment is small (< 2k tokens combined).
- **OpenRouter**: depends on the model selected; OpenRouter exposes rate-limit headers we honor identically.

### Observability

Every meaningful pipeline transition emits an `IngestionEvent` row. The Ingestion Logs page renders the timeline. For deeper debugging, `console.warn` / `console.error` in the AI provider error paths supplement DB events.

There is no metrics export (Prometheus, etc.) in this spec — admin dashboard inspection is sufficient at current scale.

### Privacy

Comment bodies are stored verbatim in `Reference` (existing behavior) and now also in `RejectedComment`. The dashboard restricts both to admin role per Requirement 13.6 and the existing checklist authorization. No comment bodies are sent anywhere except the configured AI providers.

The GitHub credential is encrypted at rest with the same `ENCRYPTION_KEY` as `AIModelConfig.encryptedKey` and never returned in API responses.

## Open Issues / Deferred Decisions

These are flagged because they came up while writing the design but were intentionally not resolved here:

1. **Edit reattachment depth**: when an edited comment moves to a different checklist, do we recursively re-evaluate other references on the new parent? Currently we don't — the edit only moves the one reference. If that creates pathological clustering, we revisit.
2. **MCP retrieval tool**: per the requirements doc's Out of Scope, this design does not add an MCP tool that takes an IDE-supplied diff and returns relevant `ReviewChecklist`s. The data model and embeddings produced here are sufficient for that future tool; the auth model for it is the larger blocker.
3. **Cursor data shape**: the historical fetcher's cursor JSON is stored without strong typing. If the shape changes between deployments, in-flight `paused` jobs may fail to resume; an admin can force-restart them via the existing `failed`-state UI.
4. **Bot detection precision**: relying on `user.type === "Bot"` and `[bot]` username suffix catches GitHub Apps and most bots, but not user-account-driven automation. False negatives become AI-classifier work, which is acceptable.
5. **`gateVersion` rollover**: when bumped, existing `RejectedComment` rows are not re-evaluated. Admins can manually inspect and promote anything they think the new gate would have saved. We don't auto-replay because that's an open-ended cost.
