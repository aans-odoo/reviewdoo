# Reviewdoo: agent guide

Reviewdoo is a team knowledge base of code review checklists built from real PR feedback. An AI IDE fetches the items that match a diff over MCP and self-checks the change before a PR is opened. It is a self-check, not an AI reviewer. Live: https://reviewdoo.vercel.app/ (the About page explains the product).

## Layout

- `backend/`: Express + TypeScript API (`/api/v1`) and a stateless MCP server (`/mcp`). Prisma on PostgreSQL + pgvector. Gemini embeddings for semantic search.
  - `src/routes/v1/` thin routers; logic lives in `src/services/`.
  - `src/mcp/`: MCP tools (`init`, `get_review_checklists`, `odoo_fetch_task`).
  - `prisma/schema.prisma`, `prisma/migrations/`, `prisma/seed.ts`.
  - `api/index.ts` is the Vercel entry; `src/server.ts` the local one.
- `frontend/`: React 19 + Vite + Tailwind + Radix/shadcn. Routes in `src/App.tsx`, one page per file in `src/pages/`.
- The two apps are separate npm packages with their own lockfiles (no workspaces), because each deploys as its own Vercel project.

## Commands (run from the repo root)

```bash
npm run setup                     # install both apps, create .env files
npm run dev                       # backend + frontend; flags: --migrate --backend --frontend
npm run dev -- --migrate          # apply pending migrations + seed first
npm run db:new -- --name <name>   # new migration after a schema.prisma change
npm run build                     # tsc + vite build for both
npm test                          # vitest for both
```

Single test: `cd backend && npx vitest run src/mcp/checklistMatcher.test.ts`.

## Conventions

- Backend is ESM-compatible TypeScript (`module: Node16`): relative imports end in `.js`.
- Frontend imports use the `@/` alias for `src/`.
- Tests sit next to the code as `*.test.ts(x)`; mock Prisma and services with `vi.mock`, as the existing tests do.
- Keep routers thin: validate input, call a service, map errors. Admin-only routes use `requireRole('admin')`.
- Secrets (Gemini keys, SMTP password, Odoo API key) are stored encrypted with `ENCRYPTION_KEY`. Never return them, log them, or put them in `.env.example`.
- Do not change `EMBEDDING_MODEL` or the 768-dimension vector without reading `backend/README.md` (Changing the embedding model).
- Commit messages: short imperative subject, a body that says why.

## Database changes

Use the `prisma-migration` skill (`.claude/skills/prisma-migration/`). In short: edit `schema.prisma`, run `npm run db:new -- --name <snake_case>`, commit the schema and the migration folder together, and never edit a migration that is already on `main`.

## Gotchas

- Migrations run on every Vercel deploy (backend `postinstall` when `VERCEL` is set), so a merged migration reaches production on the next deploy.
- `keys:carry-over` must run before `prisma migrate deploy`; `db:deploy` does both in order.
- The seed runs on every deploy and recreates the demo users (`*@example.com`) if missing.
- The HNSW vector index exists only in migration SQL; Prisma cannot express it, so `prisma migrate dev` may offer to drop it. Don't let it.
- `frontend/vercel.json` rewrites share-preview and OG image URLs to `reviewdoo-backend.vercel.app`; change both if the backend URL changes.
- Two backend tests fail on `main` today (`jwt.test.ts` 24h expiry, `mcp.integration.test.ts` init text). Don't treat them as caused by your change.
