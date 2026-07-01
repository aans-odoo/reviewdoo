-- Promote `category` from a denormalized string to a proper foreign-key
-- relation (Category 1 --- N ReviewChecklist).

-- 1. Add the FK column.
ALTER TABLE "ReviewChecklist" ADD COLUMN "categoryId" TEXT;

-- 2. Backfill it from the existing string category by matching Category.name.
UPDATE "ReviewChecklist" rc
SET "categoryId" = c."id"
FROM "Category" c
WHERE c."name" = rc."category";

-- 3. Drop the old string column and its index.
DROP INDEX IF EXISTS "ReviewChecklist_category_idx";
ALTER TABLE "ReviewChecklist" DROP COLUMN "category";

-- 4. Index + FK constraint for the new relation. Deleting a category simply
--    nulls the reference (category is optional).
CREATE INDEX "ReviewChecklist_categoryId_idx" ON "ReviewChecklist"("categoryId");

ALTER TABLE "ReviewChecklist"
  ADD CONSTRAINT "ReviewChecklist_categoryId_fkey"
  FOREIGN KEY ("categoryId") REFERENCES "Category"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
