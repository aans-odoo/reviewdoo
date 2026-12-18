# Reviewdoo — Backend

Node.js/Express REST API with Prisma ORM, PostgreSQL + pgvector, and Gemini embeddings for semantic features.

## Setup

Run everything from the repository root; see the [main README](../README.md#develop):

```bash
npm run setup               # install, create .env from .env.example
npm run dev -- --migrate    # apply migrations + seed, start backend and frontend
```

Semantic search, duplicate detection, and the Retrieval API need at least one Gemini key. Keys are not set in `.env`: any signed-in user adds them on the **AI Keys** page (see [AI Keys](#ai-keys)).

## Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Start dev server with hot reload (tsx watch) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run start` | Run `keys:carry-over`, `prisma migrate deploy`, the seed, then the compiled server |
| `npm run db:deploy` | Run `keys:carry-over`, `prisma migrate deploy` and the seed, without starting the server |
| `npm run keys:carry-over` | One-time step that stages old Gemini keys for the key pool migration (see [Upgrading](#upgrading)) |
| `npm run test` | Run tests (vitest) |
| `npm run prisma:generate` | Regenerate Prisma client |
| `npm run prisma:migrate` | Create and apply a migration (`prisma migrate dev`) |
| `npm run prisma:seed` | Seed database with sample data |

`postinstall` runs `prisma generate`. On Vercel (when `VERCEL` is set) it also runs `db:deploy`, so every deploy applies pending migrations.

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `DATABASE_URL` | Yes | — | PostgreSQL connection string (must have pgvector extension) |
| `JWT_SECRET` | Yes | — | Secret for signing JWT tokens (min 32 chars) |
| `ENCRYPTION_KEY` | Yes | — | AES-256-GCM key for encrypting Gemini keys, SMTP passwords and the Odoo API key (64 hex chars). See [Security](#security) |
| `PORT` | No | `5000` | Backend server port |
| `CORS_ORIGINS` | No | `http://localhost:5173` | Comma-separated allowed CORS origins |
| `FRONTEND_URL` | No | `http://localhost:5173` | Frontend base URL, used for checklist links in MCP responses |
| `API_KEY` | No | — | API key for external tool access to the Retrieval API |
| `ODOO_BASE_URL` | No | `https://www.odoo.com` | Odoo server the `odoo_fetch_task` tool reads from |
| `ODOO_DB` | No | — | Odoo database name, only for multi-database servers |

## API Endpoints

All endpoints are prefixed with `/api/v1`.

### Authentication

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/auth/login` | None | Log in with email and password, returns JWT |
| `POST` | `/auth/logout` | JWT | Invalidate current session |
| `GET` | `/auth/setup/validate` | None | Check an invite token |
| `POST` | `/auth/setup` | None | Set password via invite token, returns JWT |
| `POST` | `/auth/forgot-password` | None | Send a password reset email |
| `POST` | `/auth/reset-password` | None | Set a new password via reset token |
| `GET` | `/auth/me` | JWT | Get current user info |
| `PATCH` | `/auth/profile` | JWT | Update own profile |

### User Management (Admin Only)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/users` | JWT + Admin | List all users |
| `POST` | `/users` | JWT + Admin | Create user (sends invite email) |
| `PUT` | `/users/:id` | JWT + Admin | Update user role or status |
| `POST` | `/users/:id/reinvite` | JWT + Admin | Resend invitation email |
| `DELETE` | `/users/:id` | JWT + Admin | Delete user |

### SMTP Configuration (Admin Only)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/smtp-config` | JWT + Admin | Get SMTP config (password masked) |
| `PUT` | `/smtp-config` | JWT + Admin | Create or update SMTP config |
| `POST` | `/smtp-config/test` | JWT + Admin | Send test email |

### AI Keys

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/ai-keys` | JWT | `{ hasActiveKey, myKeys }`. Admins also get `allKeys` with each key's owner |
| `GET` | `/ai-keys/status` | JWT | `{ hasActiveKey, migrationNotice }` |
| `POST` | `/ai-keys` | JWT | Add a key: `{ apiKey, consent: true }`. 400 on validation or the 5-key limit, 409 on duplicate, 422 `KEY_VALIDATION_FAILED` if Gemini rejects it |
| `DELETE` | `/ai-keys/:id` | JWT (owner or Admin) | Remove a key |
| `POST` | `/ai-keys/:id/recheck` | JWT (owner or Admin) | Re-test an Invalid key and reactivate it on success |
| `POST` | `/ai-keys/migration-notice/ack` | JWT | Dismiss the one-time imported-keys notice |
| `GET` | `/ai-keys/indexer` | JWT + Admin | Indexer status (indexed count, running, last run) |
| `POST` | `/ai-keys/indexer/run` | JWT + Admin | Start a re-index. 503 `AI_NOT_CONFIGURED` with no Active key |

Responses never include the key value, ciphertext, or fingerprint; only a hint (the last 4 characters).

### Review Checklists

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/review-checklists` | JWT | List items (paginated, filterable, text search) |
| `GET` | `/review-checklists/:id` | None | Get item detail with references (public, shareable) |
| `POST` | `/review-checklists` | JWT | Create item |
| `PUT` | `/review-checklists/:id` | JWT | Update item |
| `DELETE` | `/review-checklists/:id` | JWT | Delete item and associated data |
| `POST` | `/review-checklists/:id/references` | JWT | Add reference to item |
| `DELETE` | `/review-checklists/:id/references/:refId` | JWT | Remove reference |
| `POST` | `/review-checklists/semantic-search` | JWT | Semantic search across items |
| `GET` | `/review-checklists/export` | JWT + Admin | Export all items as JSON |
| `POST` | `/review-checklists/import` | JWT + Admin | Import items from an export file |

Saving a checklist never calls Gemini. The Indexer embeds new and changed items in the background.

### Categories

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/categories` | JWT | List categories |
| `POST` | `/categories` | JWT + Admin | Create category |
| `PUT` | `/categories/:id` | JWT + Admin | Update category |
| `DELETE` | `/categories/:id` | JWT + Admin | Delete category |

### App Settings

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/app-settings` | None | Get team settings (e.g. logo, MCP init prompt) |
| `PUT` | `/app-settings` | JWT + Admin | Update team settings |
| `GET` | `/app-settings/odoo-api-key` | JWT + Admin | Odoo.com API key status: `configured` and the last 4 characters. Never the key |
| `PUT` | `/app-settings/odoo-api-key` | JWT + Admin | Check `{ "apiKey": "..." }` with one read call to Odoo (422 if rejected), then store it encrypted, replacing the previous key |
| `DELETE` | `/app-settings/odoo-api-key` | JWT + Admin | Delete the stored key |

### MCP Clients (Admin Only)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/mcp-clients` | JWT + Admin | Snapshot of MCP clients currently connected |
| `GET` | `/mcp-clients/stream` | `?token=` JWT + Admin | Server-Sent Events feed of the same snapshot |

### Retrieval API

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/retrieval` | API Key | Retrieve relevant items for PR context. 503 "No Gemini key available" when the pool has no Active key |

## AI Keys

Reviewdoo uses one shared pool of Gemini API keys for all embedding work. Any signed-in user adds a key on the **AI Keys** page (get one from [Google AI Studio](https://aistudio.google.com/app/apikey)). The key is tested with one embedding call before it is saved. Each user can add up to 5 keys. Members see and manage their own keys; Admins see and manage all of them.

Requests rotate across Active keys and fail over on rate limits or errors. Keys from the same Google Cloud project share one quota, so adding several keys from one project does not raise throughput. Use keys from separate projects for more capacity.

With no Active key, saving and listing checklists still work. Semantic search, duplicate detection, and `/retrieval` are unavailable until a key is added.

### Indexer

The Indexer embeds every checklist with a missing or stale embedding. It runs in-process on startup, after a checklist is saved or imported, and after a key is added. On Vercel it runs on cold starts and is best-effort, so Admins can press **Re-index now** on the AI Keys page to finish the job.

### Changing the embedding model

The model is fixed in code: `gemini-embedding-001` at 768 dimensions, defined in `src/config/embedding.ts`. To change it, edit `EMBEDDING_MODEL` (and the request shape in `buildEmbedRequest` if the new model needs it) in that module. The replacement model must support 768-value output. Embeddings from another model are treated as stale, so the next startup re-indexes every checklist automatically.

For example, `gemini-embedding-2` has no `taskType`; switching to it means dropping `taskType` and prefixing the text instead (`task: search result | query: …` for queries, `title: none | text: …` for documents).

## Upgrading

The `20260720000000_gemini_key_pool` migration replaces the old per-user AI config with the key pool:

- Gemini keys from the old AI config move into the pool as Active, keeping their owner. Each owner sees a one-time notice listing the imported keys and can remove any of them on the AI Keys page.
- OpenRouter keys are dropped.
- Stored embeddings that are not 768-dimension are deleted, and the Indexer rebuilds them with the current model.

Deploy order matters. `npm run keys:carry-over` must run before `npx prisma migrate deploy`, because decrypting the old keys needs Node and `ENCRYPTION_KEY`. `npm run start`, `npm run db:deploy` and the Vercel `postinstall` already do this. If you deploy by hand:

```bash
npm run keys:carry-over
npx prisma migrate deploy
```

If old Gemini keys exist and the carry-over step was skipped, the migration stops with "Run npm run keys:carry-over before prisma migrate deploy". The migration runs in one transaction, so on any failure nothing changes. Fix the cause, then mark it rolled back and redeploy:

```bash
npx prisma migrate resolve --rolled-back 20260720000000_gemini_key_pool
npm run keys:carry-over
npx prisma migrate deploy
```

## Security

- Serve Reviewdoo over HTTPS in production. Gemini keys are submitted through the authenticated API and must not cross the network in plain text.
- Keep `ENCRYPTION_KEY` out of database backups. Anyone holding both the database and `ENCRYPTION_KEY` can decrypt stored Gemini keys, SMTP passwords and the Odoo API key.
- Rotating `ENCRYPTION_KEY` invalidates every stored key and key fingerprint. Re-add Gemini keys (and re-save the SMTP password and Odoo API key) after rotating.

## MCP Server

Reviewdoo exposes a Model Context Protocol server at `POST /mcp` that AI IDEs (Antigravity, Codex, Kiro, Claude Desktop with remote support) can register as a tool source. The endpoint is **open and unauthenticated**. Operators should restrict network access to `/mcp` if the backend is exposed to the public internet (firewall, VPN, reverse proxy, etc.).

Three tools are registered. `odoo_fetch_task` uses the Odoo.com API key an admin saves in App Settings > API Keys; it is read on every call, so a rotated key applies without a restart. Until a key is saved, the tool returns an error asking for one. Anyone who can reach `/mcp` can read what the key can read:

| Tool | Purpose |
|------|---------|
| `init` | Entry point for a pre-submit self-check. Takes no arguments and returns the team's step-by-step self-check instructions (editable in App Settings). |
| `get_review_checklists` | Returns the checklist items relevant to a set of changed files, matched by language and file pattern. Accepts `{ "files": ["src/app.ts"] }`, plus optional `languages` and `limit` (default 50). |
| `odoo_fetch_task` | Read-only. Returns an Odoo task (id or URL) as Markdown: description, parent, subtasks, chatter, links and attachment list, followed by its image attachments as MCP image blocks (3 MB budget). Accepts `{ "task": "5992080" }`, plus optional `attachments: false`. Only `fields_get`, `read`, `search` and `search_read` on five models are allowed. |

The transport is the SDK's [Streamable HTTP transport](https://modelcontextprotocol.io/specification/draft/basic/transports#streamable-http) in stateless mode. Only `POST` is accepted; other methods return `405`.

### Test with curl

```bash
# List both tools
curl -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}'

# Call get_review_checklists
curl -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"get_review_checklists","arguments":{"files":["src/app.ts"]}},"id":2}'
```

The response is sent as Server-Sent Events; the JSON-RPC payload is in the `data:` line.

For more on the MCP TypeScript SDK and the protocol, see the [official MCP documentation](https://modelcontextprotocol.io/) and the [SDK repository](https://github.com/modelcontextprotocol/typescript-sdk).

## Database

The backend uses PostgreSQL with the pgvector extension (≥ 0.5.0, for the HNSW index) via Prisma ORM.

### Migrations

```bash
# Create and apply a new migration
npx prisma migrate dev --name <migration-name>

# Apply migrations in production (run keys:carry-over first, see Upgrading)
npm run keys:carry-over
npx prisma migrate deploy

# Reset database (destructive)
npx prisma migrate reset
```

### Seed Data

```bash
npm run prisma:seed
```

The seed is idempotent and makes no network calls. It creates:
- Default admin user (`admin@example.com` / `password123`)
- 2 sample member users (same password) and a guest user
- Default categories
- Default app settings

It creates no Gemini keys; add them on the AI Keys page.

## Stable checklist release scopes

Checklist bounds store numbered releases (`20.0`, `saas-20.1`), never the moving `master` alias. The UI labels only the current next release as `master (saas-X.Y)`. Once Runbot lists that numbered release, its checklist bounds remain fixed and master moves to the following release.

The backend fetches https://runbot.odoo.com/runbot/json/last_batches_infos, reads numbered top-level keys and repository names from `commits[].repo`, and caches successful responses for five minutes. The latest numbered branch determines the next release. `ODOO_MINOR_RELEASE_COUNT` defaults to 4; set it before restarting the backend if the release cadence changes. After `saas-N.4`, the default next release is `(N+1).0`.

Custom numbered releases may be outside the active list (for historical or future scopes), but must use `N.0` or `saas-N.M`, with a positive major and a minor between 1 and the configured count. Create, update, import and MCP retrieval validate these values. A failed catalog refresh does not silently reuse expired metadata: the UI offers custom input and retry; init returns a retryable error rather than guessing master's release.

### Deployment

Apply the Prisma migration `20261102000000_stable_checklist_versions` through the usual deployment (`prisma migrate deploy`; already part of backend startup). Back up the production database first using the existing operational process. This migration has not been run against production during implementation.

The migration replaces `master` in both `minVersion` and `maxVersion` with the historical release `saas-20.1`. Existing `saas-20.1` values and null bounds remain unchanged. It does not merge or delete checklist records. The database constraint then rejects new `master` bounds. The migration deliberately uses a fixed historical value, independent of deployment date or Runbot availability.

### Editable init workflow

App Settings offers insertion buttons for `{{active_versions}}`, `{{next_release}}`, `{{repositories}}`, `{{minor_release_count}}`, `{{branch_confirmation}}`, and `{{fetched_at}}`. Live preview resolves the current draft with the same renderer as MCP init, forcing a Runbot refresh. Tokens are stored as tokens, not as their preview values.

Saved custom workflows render exactly as authored: only explicit tokens are expanded, and nothing is appended. The built-in template lives in `backend/src/prompts/defaultInitPrompt.ts`. The default template includes the branch-confirmation instructions directly, with live-value tokens visible. Saved custom prompts can still use `{{branch_confirmation}}` as a compatible reusable block; its expansion includes the live values it needs. Updating the built-in template does not overwrite a saved custom prompt. Preview highlights expansions and identifies their token on hover or focus. Branch prefixes are suggestions: the agent must ask the developer to confirm each target. Different repository branches or targets pause the review until the developer rechecks updated branches, explicitly ignores the mismatch, or cancels. These are instructions for the IDE agent, not server-side access to local repositories.
