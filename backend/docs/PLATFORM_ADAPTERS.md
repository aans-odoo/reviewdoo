# Adding a new Platform Adapter

The ingestion pipeline operates only on the platform-agnostic `RawComment` shape; everything platform-specific (auth, REST endpoints, webhook payloads, pagination, rate-limit semantics) is hidden behind a `PlatformAdapter`. Adding a new platform (GitLab, Bitbucket, Gitea, Forgejo, …) is a contained "write a new adapter" task — no pipeline changes are needed.

This guide walks through what the contract is, how the registry resolves platforms, and the step-by-step flow for shipping a new adapter using the existing GitHub adapter as a worked example.

> Source of truth for the contract: `backend/src/platforms/types.ts`. Source of truth for the registry: `backend/src/platforms/registry.ts`. The reference implementation lives under `backend/src/platforms/github/`.

## Overview

```
backend/src/platforms/
├── types.ts                     # PlatformAdapter contract — read this first
├── registry.ts                  # getAdapter(platform) — single lookup point
└── github/                      # Reference implementation
    ├── client.ts                #   Low-level HTTP client (auth, retries, rate limit)
    ├── search.ts                #   searchPullRequestsByAuthor
    ├── comments.ts              #   fetchCommentsForPR (3 endpoints, 4 kinds)
    ├── webhook.ts               #   verifyWebhookSignature, parseWebhookPayload, getDeliveryId
    ├── errors.ts                #   GitHubRequestError, RateLimitError
    └── index.ts                 #   Composes everything into `gitHubAdapter: PlatformAdapter`
```

The pipeline (historical fetcher, polling scheduler, webhook handler, qualification gate, extractor, dedupper, persister) consumes the adapter through the registry — it never imports anything from `platforms/<platform>/` directly. Keep that boundary clean: if the adapter needs a helper that doesn't fit the contract (like `parseCommentUrl` in the GitHub adapter), export it from the platform folder but **don't** add it to `PlatformAdapter`.

## The `PlatformAdapter` contract

Every adapter is an object that implements this interface (`backend/src/platforms/types.ts`):

```ts
export interface PlatformAdapter {
  readonly platform: string;

  validateUser(
    ctx: AdapterRequestContext,
    username: string,
  ): Promise<{ exists: boolean; isBot: boolean }>;

  validateCredential(
    ctx: AdapterRequestContext,
  ): Promise<{ ok: boolean; identity?: string; error?: string }>;

  searchPullRequestsByAuthor(
    ctx: AdapterRequestContext,
    username: string,
    cursor?: string,
    opts?: SearchPullRequestsOptions,
  ): Promise<PRSearchPage>;

  fetchCommentsForPR(
    ctx: AdapterRequestContext,
    pr: PullRequestRef,
    kind: CommentKind,
    cursor?: string,
  ): Promise<CommentPage>;

  verifyWebhookSignature(headers: Record<string, string>, rawBody: Buffer): boolean;
  parseWebhookPayload(eventType: string, body: unknown): WebhookParseResult;
  getDeliveryId(headers: Record<string, string>): string | null;
}
```

### What each method does

| Method | Used by | Contract |
|---|---|---|
| `platform` | Registry | Stable string key (`'github'`, `'gitlab'`). Must match `Author.platform` and `IngestionLog.platform`. |
| `validateUser` | Author onboarding (`POST /authors`) | Confirm the username resolves on the platform and detect bot accounts. Return `{ exists: false }` for a deterministic 404 — every other failure should bubble up. |
| `validateCredential` | Admin "Test connection" UI (`POST /ingestion/github-config/test`) and pre-flight checks | Hit a "who am I" endpoint with the supplied credential. Return `{ ok: false, error }` for deterministic auth failures (401/403/404); throw for transport problems so they're handled like any other transient error. |
| `searchPullRequestsByAuthor` | Historical fetcher and polling fetcher | List the PRs a given user has *opened* across every repository the credential can read. Optional `opts.updatedSince` narrows the result for polling. The cursor is opaque from the pipeline's perspective — encode whatever pagination scheme the upstream API uses (page numbers, opaque tokens, timestamps) as a string. |
| `fetchCommentsForPR` | Historical fetcher, polling fetcher | Fetch one *kind* of comment for a given PR. The pipeline iterates `['pr_review_body', 'review_comment', 'issue_comment']` per PR; if your platform exposes review-thread replies inline (like GitHub does), promote them per-item via `parentExternalCommentId` rather than introducing a fourth fetch. |
| `verifyWebhookSignature` | Webhook handler (optional) | Verify the platform's signature header against `WEBHOOK_SECRET` using a constant-time comparison. Return `false` (don't throw) when the header is missing, malformed, or the secret isn't configured. |
| `parseWebhookPayload` | Webhook handler (optional) | Map the platform's webhook events onto the `WebhookParseResult` union (`comment_created`, `comment_edited`, `comment_deleted`, `ignored`). Anything that doesn't fit returns `{ kind: 'ignored', reason }` so the route can ack with HTTP 200 instead of erroring. |
| `getDeliveryId` | Webhook handler (optional) | Pull the platform's per-delivery id (e.g. `X-GitHub-Delivery`). Returns `null` when the header is missing — the route surfaces `missing_delivery_id` rather than persisting an empty key. |

### The shared types

Read `backend/src/platforms/types.ts` before writing any code. The shapes the adapter has to produce are:

- **`RawComment`** — the unit of work for every downstream stage. Note that `contentHash` can be left as `''`; the pipeline computes it from the normalized body.
- **`CommentKind`** — `'pr_review_body' | 'review_comment' | 'issue_comment' | 'review_thread_reply'`. Every comment your platform exposes must map onto one of these. If your platform has a model that doesn't fit, talk to the team before extending the enum — the gate, extractor, and idempotency keys all key off it.
- **`PullRequestRef`** — the minimal handle the comment fetchers need. `prAuthorUsername` is the *PR author* (the tracked author whose feedback we're capturing), not the comment author.
- **`AdapterRequestContext`** — your adapter receives the decrypted credential here. `allowedScopes` is a list of `owner/repo` strings; an empty list means "all repos accessible to the credential".
- **`WebhookParseResult`** — discriminated union the webhook handler consumes. `comment_edited` may carry `previousContentHash` if the platform exposes one; the GitHub adapter intentionally leaves it undefined because GitHub gives a previous *body*, not a hash, and the edit handler recomputes the hash from the current body anyway.

## How the registry resolves platforms

The registry (`backend/src/platforms/registry.ts`) is intentionally minimal:

```ts
const adapters = new Map<string, PlatformAdapter>([
  ['github', gitHubAdapter],
]);

export function getAdapter(platform: string): PlatformAdapter {
  const a = adapters.get(platform);
  if (!a) throw new Error(`No platform adapter registered for "${platform}"`);
  return a;
}
```

Callers (the historical fetcher, polling scheduler, route handlers, qualification gate factory) look the adapter up by the string stored on `Author.platform` or `IngestionLog.platform`. The registry deliberately throws on misses — surfacing the configuration error early is more useful than degrading to a no-op.

## Step-by-step: adding a new adapter

### 1. Create the platform folder

```
backend/src/platforms/<platform>/
├── client.ts          # Low-level HTTP client
├── search.ts          # searchPullRequestsByAuthor
├── comments.ts        # fetchCommentsForPR
├── webhook.ts         # verifyWebhookSignature, parseWebhookPayload, getDeliveryId
├── errors.ts          # Adapter-specific error types
└── index.ts           # Composes everything into the exported adapter object
```

You don't have to follow this exact layout, but mirroring the GitHub adapter keeps the diff small and makes it obvious to future readers what the shape is.

### 2. Implement the low-level HTTP client (`client.ts`)

This is your single chokepoint for outbound API calls. Cribbing from `backend/src/platforms/github/client.ts`, you should:

- Attach the credential and standard headers to every request.
- Parse the platform's pagination signal (Link header on GitHub/GitLab, opaque cursor token on Bitbucket, etc.) and return it alongside the parsed body so callers don't touch the raw `Response`.
- Detect rate-limit responses and convert them into a typed error carrying `resetAt`. The pipeline catches rate-limit errors and pauses the run with a `paused` `IngestionLog` cleanly.
- Retry transient failures (network errors, 5xx) with exponential backoff up to `INGESTION_HISTORICAL_MAX_RETRIES` attempts (`getConfig().ingestion.historicalMaxRetries`). Don't retry deterministic failures (4xx other than rate-limit) — they won't get better and the wait time isn't free.

### 3. Implement `validateUser` and `validateCredential`

These are usually thin wrappers over the HTTP client:

- `validateUser`: hit the "lookup user" endpoint. Catch a deterministic 404 and return `{ exists: false, isBot: false }`. Detect bots however the platform exposes them (GitHub uses `user.type === 'Bot'`; on platforms that don't have a flag, the username convention may be the only signal).
- `validateCredential`: hit the "who am I" endpoint. Catch 401/403/404 and return `{ ok: false, error }` with the platform's error message; let everything else throw. The admin "Test connection" UI renders the `error` string, so make it readable (extract the platform's `message` field rather than dumping the raw response body when you can).

The GitHub adapter (`backend/src/platforms/github/index.ts`) is a 30-line reference for both.

### 4. Implement `searchPullRequestsByAuthor` and `fetchCommentsForPR`

This is where the bulk of platform-specific shape juggling happens. The patterns to follow:

**Cursor encoding.** Pick the simplest scheme that survives a stop/restart of the pipeline. GitHub uses page numbers because its Search API is page-indexed; if your platform uses opaque tokens, store them verbatim. The pipeline persists the cursor in `IngestionLog.cursor` and hands it back on resume — corrupted cursors should clamp to "start from the beginning" rather than throw, otherwise an admin has to manually edit the database to unwedge a job.

**Trust upstream pagination signals over length-based heuristics.** GitHub Search caps at 1000 results regardless of `total_count`, so checking `items.length === pageSize` would loop forever past the cap. Always derive `nextCursor` from a `next` link or token returned by the API, not from "did we get a full page back?".

**Map every comment to a `RawComment` in one place.** Don't filter at the adapter; the gate is the right layer for that. The only filtering the GitHub adapter does is dropping reviews with empty bodies (because there's literally no signal to extract), and that's documented inline. Self-comment exclusion (`commentAuthor === prAuthor`) lives in the fetcher, not the adapter — applying it at the adapter would hide records from idempotency lookups.

**Apply scope filtering client-side if the platform doesn't support it.** GitHub's Search syntax has no "in this list of repos" filter, so the adapter post-filters items by `allowedScopes` after fetching. Document the limitation if you do this, and prefer server-side filters whenever the platform exposes them.

### 5. Implement webhook helpers (or stub them)

If your platform supports webhooks **and** you intend to ship the optional webhook handler:

- `verifyWebhookSignature`: HMAC the raw body with `WEBHOOK_SECRET`, compare via `crypto.timingSafeEqual`. Read `WEBHOOK_SECRET` on every call so operators can rotate it without restarting the process. Return `false` (don't throw) on every failure mode.
- `parseWebhookPayload`: narrow the platform's webhook payload to the fields you actually consume. Map create/edit/delete actions onto the union arms; ignore anything else with a structured `reason` string. The historical fetcher and the webhook parser must produce **identical** `(externalCommentId, commentKind)` keys for the same comment — that's how idempotency between paths works.
- `getDeliveryId`: pull the platform's per-delivery id; return `null` for missing/empty.

If your platform doesn't support webhooks (or you don't plan to wire them up), provide passive stubs:

```ts
verifyWebhookSignature: () => false,
parseWebhookPayload: () => ({ kind: 'ignored', reason: 'webhooks_not_supported' }),
getDeliveryId: () => null,
```

The webhook route already returns `503 webhook_not_configured` when `WEBHOOK_SECRET` is unset, so the stubs are belt-and-braces.

### 6. Compose and register

Wire everything together in `index.ts`:

```ts
export const myPlatformAdapter: PlatformAdapter = {
  platform: '<platform>',
  validateUser,
  validateCredential,
  searchPullRequestsByAuthor,
  fetchCommentsForPR,
  verifyWebhookSignature,
  parseWebhookPayload,
  getDeliveryId,
};
```

Then add it to the registry in `backend/src/platforms/registry.ts`:

```ts
import { myPlatformAdapter } from './<platform>/index.js';

const adapters = new Map<string, PlatformAdapter>([
  ['github', gitHubAdapter],
  ['<platform>', myPlatformAdapter],
]);
```

That's the full integration — no other file in the pipeline needs to change. The historical fetcher, polling scheduler, qualification gate factory, and (optional) webhook route all resolve the adapter through `getAdapter(author.platform)` at runtime.

## Tips

- **Cursor encoding.** Decimal page numbers are the simplest scheme; opaque base64 tokens are fine if the platform forces you. The cursor is a string in `IngestionLog.cursor` — keep it human-readable when you can so admins can debug a wedged job from `psql`.
- **Rate limit handling.** Convert "exhausted" responses into a typed error with `resetAt`. The pipeline's job runner catches rate-limit errors specifically and pauses the run — every other error type retries-then-fails. Don't try to be cute and sleep inside the adapter; let the runner own the wait.
- **Error types.** Subclass `Error`, expose the HTTP status / URL / response body as fields, and document which class is for which case (transient vs deterministic vs rate-limit). The pipeline pattern-matches on the class to decide what to do.
- **Idempotency keys.** Whatever you pick for `externalCommentId` must be stable across edits and URL renames on the platform's side. Numeric comment IDs are usually safe; URL slugs are usually not.
- **Bot detection.** Use the platform's flag if it has one. Falling back to username conventions (`[bot]` suffix, etc.) gives you decent coverage but expect false negatives — the AI classifier in the gate is the safety net for those.
- **Tests.** Mirror the existing fixtures in `backend/src/platforms/github/*.test.ts`. Mock the HTTP layer at `fetch`, not at higher levels — that's the seam where you can replay realistic platform responses.

## Reference: the GitHub adapter

The GitHub adapter (`backend/src/platforms/github/`) is the worked example for everything in this guide:

- `client.ts` — auth, pagination via Link header, `RateLimitError`/`GitHubRequestError`, retries with backoff.
- `search.ts` — `searchPullRequestsByAuthor` over `/search/issues?q=author:X+type:pr`, page-number cursor, client-side scope filtering, optional `updatedSince` for polling.
- `comments.ts` — three REST endpoints mapping onto four `CommentKind`s; review-thread replies promoted per-item via `in_reply_to_id`.
- `webhook.ts` — HMAC-SHA-256 verification, three event types (`pull_request_review`, `pull_request_review_comment`, `issue_comment`), four actions (`created`/`submitted`, `edited`, `deleted`, ignored), consistent idempotency keys with the historical/polling path.
- `index.ts` — composes the adapter object and exports a GitHub-specific `parseCommentUrl` helper used only by the URL-backfill admin endpoint.

Reading those five files end-to-end is the fastest way to internalize the contract before writing your own.
