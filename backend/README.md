# Reviewdoo — Backend

Node.js/Express REST API with Prisma ORM, PostgreSQL + pgvector, and AI provider integrations.

## Setup

```bash
# Install dependencies (from repo root)
npm install

# Configure environment
cp .env.example .env
# Edit .env with your values (see Environment Variables below)

# Set up database
npx prisma migrate dev
npx prisma generate

# Start development server
npm run dev
```

## Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Start dev server with hot reload (tsx watch) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run start` | Run compiled server |
| `npm run test` | Run tests (vitest) |
| `npm run prisma:generate` | Regenerate Prisma client |
| `npm run prisma:migrate` | Run database migrations |
| `npm run prisma:seed` | Seed database with sample data |

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `DATABASE_URL` | Yes | — | PostgreSQL connection string (must have pgvector extension) |
| `JWT_SECRET` | Yes | — | Secret for signing JWT tokens (min 32 chars) |
| `ENCRYPTION_KEY` | Yes | — | AES-256-GCM key for encrypting API keys and SMTP passwords (64 hex chars) |
| `PORT` | No | `3000` | Backend server port |
| `CORS_ORIGINS` | No | `http://localhost:5173` | Comma-separated allowed CORS origins |
| `API_KEY` | No | — | API key for external tool access to Retrieval API |
| `GEMINI_API_KEY` | No | — | Default Gemini API key (users configure their own via UI) |
| `OPENROUTER_API_KEY` | No | — | Default OpenRouter API key (users configure their own via UI) |
| `WEBHOOK_SECRET` | No | — | Secret for verifying GitHub webhook signatures. Optional — the webhook handler is dormant unless this is set, and ongoing ingestion runs through polling regardless. Set this only if the operator has repo-admin access and wants the optional low-latency webhook path. |
| `INGESTION_DEDUP_SIMILARITY_THRESHOLD` | No | `0.92` | Cosine-similarity threshold above which a new comment merges into an existing checklist. Must be strictly between 0 and 1. |
| `INGESTION_HISTORICAL_PAGE_SIZE` | No | `100` | Page size used by the historical fetcher when calling platform search/list endpoints. |
| `INGESTION_HISTORICAL_MAX_RETRIES` | No | `3` | Maximum retry attempts for transient errors (5xx, network) inside the historical fetch loop and the GitHub HTTP client. |
| `INGESTION_PIPELINE_RETRIES` | No | `3` | Maximum retry attempts for transient errors inside a single pipeline stage (extract, embed, dedup). |
| `INGESTION_POLLING_INTERVAL_MIN` | No | `10` | Cadence (in minutes) at which the polling scheduler walks tracked authors. |
| `INGESTION_POLLING_LOOKBACK_BUFFER_MIN` | No | `60` | Extra lookback (in minutes) added to `Author.lastIngested` when computing each polling cycle's window. Guards against clock skew and late-arriving comments. |
| `INGESTION_POLLING_ENABLED` | No | `true` | Whether the polling scheduler runs at all. Set to `false` only for tests or one-off operational scenarios. |

## API Endpoints

All endpoints are prefixed with `/api/v1`.

### Authentication

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/auth/login` | None | Log in with email and password, returns JWT |
| `POST` | `/auth/logout` | JWT | Invalidate current session |
| `POST` | `/auth/setup` | None | Set password via invite token, returns JWT |
| `GET` | `/auth/me` | JWT | Get current user info |

### User Management (Admin Only)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/users` | JWT + Admin | List all users |
| `POST` | `/users` | JWT + Admin | Create user (sends invite email) |
| `PUT` | `/users/:id` | JWT + Admin | Update user role or status |
| `POST` | `/users/:id/reinvite` | JWT + Admin | Resend invitation email |

### SMTP Configuration (Admin Only)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/smtp-config` | JWT + Admin | Get SMTP config (password masked) |
| `PUT` | `/smtp-config` | JWT + Admin | Create or update SMTP config |
| `POST` | `/smtp-config/test` | JWT + Admin | Send test email |

### AI Model Configuration

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/ai-model-configs` | JWT | List current user's AI configs |
| `POST` | `/ai-model-configs` | JWT | Create AI model config |
| `PUT` | `/ai-model-configs/:id` | JWT | Update AI model config |
| `DELETE` | `/ai-model-configs/:id` | JWT | Delete AI model config |

### Authors

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/authors` | JWT | List all authors with ingestion status |
| `POST` | `/authors` | JWT | Create author (triggers historical ingestion) |
| `DELETE` | `/authors/:id` | JWT + Admin | Delete author |
| `POST` | `/authors/:id/refetch` | JWT + Admin | Re-enqueue a fresh historical ingestion job for the author |
| `POST` | `/authors/:id/polling/pause` | JWT + Admin | Pause polling for the author (sets `pollingPaused=true`) |
| `POST` | `/authors/:id/polling/resume` | JWT + Admin | Resume polling for the author (sets `pollingPaused=false`) |

### Checklist Items

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/checklist-items` | JWT | List items (paginated, filterable, text search) |
| `GET` | `/checklist-items/:id` | JWT | Get item detail with references |
| `POST` | `/checklist-items` | JWT | Create item manually |
| `PUT` | `/checklist-items/:id` | JWT | Update item (recomputes embedding) |
| `DELETE` | `/checklist-items/:id` | JWT | Delete item and associated data |
| `POST` | `/checklist-items/:id/references` | JWT | Add reference to item |
| `DELETE` | `/checklist-items/:id/references/:refId` | JWT | Remove reference |
| `POST` | `/checklist-items/semantic-search` | JWT | Semantic search across items |

### Guideline Sets

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/guideline-sets` | JWT | List all guideline sets with guidelines |
| `POST` | `/guideline-sets` | JWT | Create guideline set |
| `PUT` | `/guideline-sets/:id` | JWT | Update guideline set |
| `DELETE` | `/guideline-sets/:id` | JWT | Delete set and all guidelines |
| `POST` | `/guideline-sets/:id/guidelines` | JWT | Add guideline to set |

### Guidelines

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `PUT` | `/guidelines/:id` | JWT | Update guideline (recomputes embedding) |
| `DELETE` | `/guidelines/:id` | JWT | Delete guideline |
| `POST` | `/guidelines/semantic-search` | JWT | Semantic search across guidelines |

### Ingestion Logs

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/ingestion-logs` | JWT | List logs (paginated, filterable by status/author) |
| `GET` | `/ingestion-logs/:id` | JWT | Get log detail |
| `GET` | `/ingestion-logs/:id/events` | JWT | List structured `IngestionEvent` rows for the run (paginated, filterable by `kind`) |

### Ingestion Configuration (Admin Only)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/ingestion/github-config` | JWT + Admin | Get the active `IngestionGitHubConfig` (credential masked) |
| `PUT` | `/ingestion/github-config` | JWT + Admin | Create or update the active `IngestionGitHubConfig` (credential is encrypted at rest) |
| `POST` | `/ingestion/github-config/test` | JWT + Admin | Run `validateCredential` against the supplied (or stored) credential without persisting anything |
| `GET` | `/ingestion/ai-config` | JWT + Admin | Get the active `IngestionAIConfig` (processing + embedding `AIModelConfig` ids) |
| `PUT` | `/ingestion/ai-config` | JWT + Admin | Create or update the active `IngestionAIConfig` |
| `GET` | `/ingestion/ai-config/health` | JWT + Admin | Resolve both providers and report whether they're usable for ingestion |
| `GET` | `/ingestion/ai-config/options` | JWT + Admin | List `AIModelConfig` rows eligible to back ingestion (admin-owned, processing- or embedding-capable) |
| `POST` | `/ingestion/backfill-reference-keys` | JWT + Admin | Backfill `(externalCommentId, commentKind)` on legacy `Reference` rows by parsing their stored URLs |
| `GET` | `/ingestion/polling/status` | JWT + Admin | Per-author snapshot of polling health (last-run status, `lastIngested`, paused flag) |

### Rejected Comments (Admin Only)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/rejected-comments` | JWT + Admin | List comments the Qualification Gate discarded (paginated, filterable by `verdictReason`, comment author, PR author, comment kind) |
| `POST` | `/rejected-comments/:id/promote` | JWT + Admin | Override the gate verdict and run the comment through the rest of the pipeline (extract → embed → dedup → persist) |
| `DELETE` | `/rejected-comments/:id` | JWT + Admin | Permanently delete a rejected comment |

### Webhooks

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/webhooks/github` | Signature | Receive GitHub webhook events |

### Retrieval API

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/retrieval` | API Key | Retrieve relevant items for PR context |

### Prompt Generator

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/prompt-generator/types` | JWT | List registered prompt types and their input fields |
| `POST` | `/prompt-generator` | JWT | Generate review prompt for AI IDE |

## Ingestion Pipeline

The ingestion pipeline turns review feedback that tracked PR authors *receive* on their pull requests into reusable `ReviewChecklist` rows. End-to-end it has six stages: fetch (polling or webhooks) → qualification gate → extract → embed → dedup → persist. The frontend surfaces (Ingestion Configs, Ingestion Logs, Rejected Comments) at `/admin/ingestion` are the day-to-day operating UI; the endpoints above are the API.

See `.kiro/specs/review-checklist-pipeline/design.md` for the full architecture, and [`docs/PLATFORM_ADAPTERS.md`](docs/PLATFORM_ADAPTERS.md) for how to add a new platform.

### Two ingestion configs, both required

The pipeline is driven by two singleton config rows that an admin sets up once:

- **`IngestionGitHubConfig`** — the platform credential. Holds a GitHub PAT (or, in the future, a GitHub App installation token), an `allowedScopes` list (empty means "all repos the credential can read"), and the credential kind. Encrypted at rest with `ENCRYPTION_KEY`. Manage via `GET/PUT /ingestion/github-config`; verify via `POST /ingestion/github-config/test`.
- **`IngestionAIConfig`** — points at two existing admin-owned `AIModelConfig` rows: one for *processing* (gate classification + extraction, must be a chat-completion model) and one for *embedding* (must be an embedding model). Manage via `GET/PUT /ingestion/ai-config`; check that both providers resolve via `GET /ingestion/ai-config/health`; list eligible configs via `GET /ingestion/ai-config/options`.

Both configs are global to the deployment and admin-only. The pipeline never falls back to "the first active admin's keys" — that legacy webhook hack is removed; if either config is missing or unhealthy, ingestion runs fail with a deterministic error in `IngestionLog`.

### Polling vs webhooks — polling is primary

The default ongoing-ingestion path is **polling**. The scheduler (`backend/src/jobs/pollingScheduler.ts`) wakes every `INGESTION_POLLING_INTERVAL_MIN` minutes and walks every non-paused tracked author, asking the platform adapter for PRs updated since `Author.lastIngested - INGESTION_POLLING_LOOKBACK_BUFFER_MIN`. Each polling run produces an `IngestionLog` with `source='polling:github'` so admins can inspect what happened.

This is the v1 deployment target because the operating team contributes to repos they don't own and so cannot configure GitHub webhooks (which need repo-admin access). Polling acceptably trades a few minutes of latency for "works for any contributor on any repo they can read."

The **Webhook_Handler** at `POST /webhooks/github` is kept in the codebase as an *optional accelerator* for installations that do have repo-admin access:

- It is dormant unless `WEBHOOK_SECRET` is set; without it, the route returns `HTTP 503 webhook_not_configured` and incoming deliveries are rejected.
- Even when set, it does not replace polling — it complements it. Polling is the source of truth; webhooks just shorten the latency from minutes to seconds.
- Polling and webhooks share the same idempotency key `(externalCommentId, commentKind)`, so the same comment arriving via both paths is deduplicated automatically.

### Qualification Gate

Before any AI extraction or embedding happens, every `RawComment` flows through the **Qualification_Gate** (`backend/src/services/qualificationGate.ts`). It is a deterministic rule funnel followed by an LLM classifier:

1. Reject self-reviews (`commentAuthor === prAuthor`).
2. Reject comments authored by bots (`user.type === 'Bot'` or `[bot]` username suffix).
3. Reject comments shorter than the configured floor (administrative noise like `lgtm`, `+1`).
4. For everything that survives, ask the processing AI provider to classify the comment as `actionable_review_feedback` / `social_or_logistical` / `code_question_or_clarification`. Only the first classification produces a `save` verdict; the others produce `discard`.

Discarded comments are persisted as `RejectedComment` rows so admins can review and tune the gate. Saved comments are extracted, embedded, and either merged into a similar existing checklist (when cosine similarity ≥ `INGESTION_DEDUP_SIMILARITY_THRESHOLD`) or persisted as a new one.

### Rejected comments — the tuning loop

Every `discard` verdict from the gate writes a `RejectedComment` row carrying the original comment, the structured `verdictReason` (e.g. `bot_author`, `too_short`, `social_or_logistical`), and the AI's classification reasoning where applicable. Admins use the **Rejected Comments** page to:

- Spot-check what the gate is filtering out.
- **Promote** misclassifications back into the pipeline. A promoted comment skips the gate and runs straight through extract → embed → dedup → persist (`POST /rejected-comments/:id/promote`), exactly as if the gate had returned `save`. This is the primary tuning mechanism — promotions tell admins where the gate is too aggressive, no re-fetching required.
- Permanently delete uninteresting rejections.

### Idempotency model

The pipeline keys ingestion off `(externalCommentId, commentKind)`, not URLs (GitHub comment IDs are stable across edits and URL changes; URLs are not). A partial unique index on the `Reference` table enforces this at the database level. Existing `Reference` rows that pre-date this schema (where these columns are NULL) can be backfilled from their stored URLs via `POST /ingestion/backfill-reference-keys`.

## MCP Server

Reviewdoo exposes a Model Context Protocol server at `POST /mcp` that AI IDEs (Antigravity, Codex, Kiro, Claude Desktop with remote support) can register as a tool source. The endpoint is **open and unauthenticated** — operators should restrict network access to `/mcp` if the backend is exposed to the public internet (firewall, VPN, reverse proxy, etc.).

Two tools are registered:

| Tool | Purpose |
|------|---------|
| `list_guideline_tags` | Returns every tag in the system with a count of guidelines per tag. Pass no arguments. |
| `get_guidelines_by_tags` | Returns the guidelines associated with the requested tag names (logical OR, deduplicated). Accepts `{ "tags": ["javascript", "general"] }`. Pass `__untagged__` to retrieve guidelines with no tags. |

The transport is the SDK's [Streamable HTTP transport](https://modelcontextprotocol.io/specification/draft/basic/transports#streamable-http) in stateless mode. Only `POST` is accepted; other methods return `405`.

### Test with curl

```bash
# List both tools
curl -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}'

# Call list_guideline_tags
curl -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"list_guideline_tags","arguments":{}},"id":2}'
```

The response is sent as Server-Sent Events; the JSON-RPC payload is in the `data:` line.

For more on the MCP TypeScript SDK and the protocol, see the [official MCP documentation](https://modelcontextprotocol.io/) and the [SDK repository](https://github.com/modelcontextprotocol/typescript-sdk).

### Known follow-up: MCP retrieval for review checklists

The MCP server today serves only **guidelines** (via `list_guideline_tags` and `get_guidelines_by_tags`). It does not yet expose `ReviewChecklist` rows over MCP — AI IDEs that want checklist data still go through the JWT-authenticated REST endpoints under `/api/v1/review-checklists/*`.

A future "MCP retrieval for review checklists" tool would let IDEs fetch the relevant checklists for an open diff (filtered by language, file pattern, or category) and is **explicitly out of scope** for the [review-checklist-pipeline spec](../.kiro/specs/review-checklist-pipeline). The data model and embeddings produced by the ingestion pipeline (`ReviewChecklist` rows, `ReviewChecklistEmbedding` vectors, `Reference` rows) are deliberately structured so this future tool can be wired up by issuing the same cosine-distance query the existing semantic-search endpoint already uses, with no schema changes.

The blocker for shipping that tool is the auth model rather than the retrieval logic: a per-IDE retrieval flow likely needs a user-scoped API key on the MCP server so the caller's own embedding `AIModelConfig` can embed the diff. Designing that auth model is a separate effort.

## Database

The backend uses PostgreSQL with the pgvector extension via Prisma ORM.

### Migrations

```bash
# Create and apply a new migration
npx prisma migrate dev --name <migration-name>

# Apply migrations in production
npx prisma migrate deploy

# Reset database (destructive)
npx prisma migrate reset
```

### Seed Data

```bash
npm run prisma:seed
```

The seed script creates:
- Default admin user (`admin@example.com` / `admin123`)
- 2 sample member users
- 5+ sample checklist items with references
- 2 guideline sets with 3+ guidelines each
- 2 sample authors
- Sample ingestion logs
- Sample AI model configurations
