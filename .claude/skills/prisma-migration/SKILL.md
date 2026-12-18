---
name: prisma-migration
description: Add or change Reviewdoo's database schema safely. Use when editing backend/prisma/schema.prisma, creating or reviewing a migration in backend/prisma/migrations, or when a migration fails locally or on deploy.
---

# Prisma migrations in Reviewdoo

Every migration on `main` runs against production on the next Vercel deploy (backend `postinstall` runs `db:deploy` when `VERCEL` is set). Treat each one as a production change.

## Create a migration

1. Edit `backend/prisma/schema.prisma`.
2. From the repo root: `npm run db:new -- --name <snake_case_change>`. This runs `prisma migrate dev`, writes `backend/prisma/migrations/<timestamp>_<name>/migration.sql`, applies it locally and regenerates the client.
3. Read the generated SQL before committing. Check for:
   - `DROP INDEX "ReviewChecklistEmbedding_vector_hnsw_idx"`. Prisma cannot express the pgvector HNSW index, so it tries to drop it. Delete that statement.
   - Dropped columns or tables: is the data really unneeded? Copy it first in the same migration if not.
   - `NOT NULL` added to an existing column: add a default or backfill (`UPDATE ...`) before the constraint.
4. Commit `schema.prisma` and the new migration folder together.

Data-only or hand-written changes: `cd backend && npx prisma migrate dev --create-only --name <name>`, edit the SQL, then `npm run db:deploy` from the root.

## Rules

- Never edit or delete a migration already on `main`; add a new one.
- Never run `prisma migrate reset` or `prisma db push` against a shared or production database.
- Keep a migration in one transaction where possible, so a failure changes nothing.
- If the change needs Node code before the SQL (as `prisma/carryOverGeminiKeys.ts` does), run it from `db:deploy` before `prisma migrate deploy`, and make the SQL refuse to run without it.
- Update `prisma/seed.ts` if new required data must exist. The seed runs on every deploy, so keep it idempotent (`upsert`, or check before create).

## Apply after pulling

`npm run dev -- --migrate` (or `npm run db:deploy`): carry-over, `prisma migrate deploy`, seed.

## A deploy failed on a migration

`prisma migrate deploy` marks the migration failed and later deploys stop. Fix the cause, then from `backend/`:

```bash
npx prisma migrate resolve --rolled-back <migration_folder_name>
npm run db:deploy
```
