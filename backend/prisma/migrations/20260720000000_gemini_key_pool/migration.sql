-- Gemini key pool (simplified-gemini-ai-config).
--
-- Replaces per-user "AIModelConfig" rows with a team-wide "GeminiPoolKey"
-- pool, fixes embeddings at vector(768) with a producing-model column, and
-- adds a cosine HNSW index.
--
-- Deploy order: `npm run keys:carry-over` (prisma/carryOverGeminiKeys.ts)
-- MUST run before `prisma migrate deploy`. That step decrypts old Gemini keys
-- in Node, computes hint + fingerprint, dedupes, caps 5 per user, and writes
-- "GeminiKeyCarryOverStaging" (ciphertext only, no plaintext). This migration
-- copies staging into the pool and drops "AIModelConfig" in one transaction.
--
-- Prisma does not wrap Postgres migrations in a transaction, so BEGIN/COMMIT
-- is explicit: any failure rolls back everything, leaving "AIModelConfig",
-- the staging table and all other data as they were. Recover with
-- `npx prisma migrate resolve --rolled-back 20260720000000_gemini_key_pool`.
--
-- No statement here touches ReviewChecklist, Reference, Category, User values
-- or AppSettings rows.

BEGIN;

-- 1. Guard: refuse to drop Gemini keys that were never staged.
DO $$
DECLARE
  eligible_count integer;
BEGIN
  IF to_regclass('"AIModelConfig"') IS NOT NULL
     AND to_regclass('"GeminiKeyCarryOverStaging"') IS NULL THEN
    EXECUTE '
      SELECT count(*)::integer
      FROM "AIModelConfig" c
      JOIN "User" u ON u.id = c."userId"
      WHERE c."providerName" = ''gemini'' AND u."isActive"'
    INTO eligible_count;

    IF eligible_count > 0 THEN
      RAISE EXCEPTION 'Run npm run keys:carry-over before prisma migrate deploy';
    END IF;
  END IF;
END
$$;

-- 2. Key pool storage.
-- CreateEnum
CREATE TYPE "GeminiKeyStatus" AS ENUM ('active', 'invalid');

-- CreateEnum
CREATE TYPE "GeminiKeyErrorCategory" AS ENUM ('rate_limited', 'key_rejected', 'upstream_unavailable', 'network', 'unexpected_response');

-- CreateTable
CREATE TABLE "GeminiPoolKey" (
    "id" TEXT NOT NULL,
    "encryptedKey" TEXT NOT NULL,
    "keyHint" TEXT NOT NULL,
    "keyFingerprint" TEXT NOT NULL,
    "status" "GeminiKeyStatus" NOT NULL DEFAULT 'active',
    "carriedOver" BOOLEAN NOT NULL DEFAULT false,
    "ownerId" TEXT NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "lastErrorCategory" "GeminiKeyErrorCategory",
    "lastErrorAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GeminiPoolKey_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GeminiPoolKey_keyFingerprint_key" ON "GeminiPoolKey"("keyFingerprint");

-- CreateIndex
CREATE INDEX "GeminiPoolKey_ownerId_idx" ON "GeminiPoolKey"("ownerId");

-- CreateIndex
CREATE INDEX "GeminiPoolKey_status_idx" ON "GeminiPoolKey"("status");

-- AddForeignKey
ALTER TABLE "GeminiPoolKey" ADD CONSTRAINT "GeminiPoolKey_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable (new nullable column; existing User values are unchanged)
ALTER TABLE "User" ADD COLUMN "keyPoolNoticeAckAt" TIMESTAMP(3);

-- 3. Carry over staged Gemini keys as Active Imported_Keys, then drop staging.
-- Dynamic SQL so this file parses and runs when the staging table is absent
-- (fresh databases, or no Gemini rows to carry over).
DO $$
BEGIN
  IF to_regclass('"GeminiKeyCarryOverStaging"') IS NOT NULL THEN
    EXECUTE '
      INSERT INTO "GeminiPoolKey"
        ("id", "encryptedKey", "keyHint", "keyFingerprint", "status",
         "carriedOver", "ownerId", "createdAt", "updatedAt")
      SELECT
        COALESCE(s."id", gen_random_uuid()::text),
        s."encryptedKey",
        s."keyHint",
        s."keyFingerprint",
        ''active''::"GeminiKeyStatus",
        true,
        s."ownerId",
        COALESCE(s."createdAt", CURRENT_TIMESTAMP),
        CURRENT_TIMESTAMP
      FROM "GeminiKeyCarryOverStaging" s
      JOIN "User" u ON u.id = s."ownerId" AND u."isActive"';

    EXECUTE 'DROP TABLE "GeminiKeyCarryOverStaging"';
  END IF;
END
$$;

-- 4. Retire per-user AI config (after the carry-over, same transaction).
-- DropTable (also drops its indexes and its FK to User)
DROP TABLE IF EXISTS "AIModelConfig";

-- DropEnum
DROP TYPE IF EXISTS "AIUsageType";

-- 5. Fixed 768-dimension embeddings with provenance.
-- Vectors of any other length cannot be cast; their checklists get re-indexed.
DELETE FROM "ReviewChecklistEmbedding" WHERE vector_dims("vector") <> 768;

-- AlterTable
ALTER TABLE "ReviewChecklistEmbedding" ALTER COLUMN "vector" TYPE vector(768) USING "vector"::vector(768);

-- AlterTable (surviving rows get model = NULL, i.e. stale, so they re-index)
ALTER TABLE "ReviewChecklistEmbedding" ADD COLUMN "model" TEXT;

-- CreateIndex (cosine ANN; requires pgvector >= 0.5.0; not expressible in schema.prisma)
CREATE INDEX "ReviewChecklistEmbedding_vector_hnsw_idx" ON "ReviewChecklistEmbedding" USING hnsw ("vector" vector_cosine_ops);

COMMIT;
