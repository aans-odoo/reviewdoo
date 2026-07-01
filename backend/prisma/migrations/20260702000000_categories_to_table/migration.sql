-- Convert ReviewChecklist.category from the `Category` enum to a plain string.
ALTER TABLE "ReviewChecklist" ALTER COLUMN "category" TYPE TEXT USING "category"::text;

-- Normalize the legacy underscore value to the hyphenated form used by the app.
UPDATE "ReviewChecklist" SET "category" = 'error-handling' WHERE "category" = 'error_handling';

-- Drop the old enum type (no longer referenced).
DROP TYPE "Category";

-- Admin-managed category lookup table.
CREATE TABLE "Category" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Category_name_key" ON "Category"("name");

-- Seed the built-in categories so existing data stays selectable.
INSERT INTO "Category" ("id", "name", "createdAt", "updatedAt") VALUES
    (gen_random_uuid(), 'security', NOW(), NOW()),
    (gen_random_uuid(), 'performance', NOW(), NOW()),
    (gen_random_uuid(), 'readability', NOW(), NOW()),
    (gen_random_uuid(), 'architecture', NOW(), NOW()),
    (gen_random_uuid(), 'testing', NOW(), NOW()),
    (gen_random_uuid(), 'error-handling', NOW(), NOW()),
    (gen_random_uuid(), 'accessibility', NOW(), NOW()),
    (gen_random_uuid(), 'other', NOW(), NOW());
