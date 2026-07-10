-- CreateEnum
CREATE TYPE "ChecklistScope" AS ENUM ('code', 'commit_message', 'comment', 'general');

-- AlterTable
ALTER TABLE "ReviewChecklist" ADD COLUMN "scope" "ChecklistScope" NOT NULL DEFAULT 'code';

-- Data migration: derive `scope` from the review-context tokens that were
-- previously (mis)stored in `languages`. Priority: commit > comment > general.
UPDATE "ReviewChecklist" rc
SET "scope" = 'commit_message'
WHERE EXISTS (
  SELECT 1 FROM unnest(rc.languages) l
  WHERE lower(trim(l)) IN ('commit', 'commits', 'commit-message', 'commit message')
);

UPDATE "ReviewChecklist" rc
SET "scope" = 'comment'
WHERE "scope" = 'code'
  AND EXISTS (
    SELECT 1 FROM unnest(rc.languages) l
    WHERE lower(trim(l)) IN ('comment', 'comments')
  );

UPDATE "ReviewChecklist" rc
SET "scope" = 'general'
WHERE "scope" = 'code'
  AND EXISTS (
    SELECT 1 FROM unnest(rc.languages) l
    WHERE lower(trim(l)) IN ('general', 'any', 'all')
  );

-- Clean `languages`: drop the review-context tokens, lowercase + dedupe the
-- remaining real file languages so matching no longer relies on casing.
UPDATE "ReviewChecklist" rc
SET languages = COALESCE((
  SELECT array_agg(DISTINCT lower(trim(l)) ORDER BY lower(trim(l)))
  FROM unnest(rc.languages) l
  WHERE trim(l) <> ''
    AND lower(trim(l)) NOT IN (
      'commit', 'commits', 'commit-message', 'commit message',
      'comment', 'comments', 'general', 'any', 'all'
    )
), ARRAY[]::text[]);

-- CreateIndex
CREATE INDEX "ReviewChecklist_scope_idx" ON "ReviewChecklist"("scope");
