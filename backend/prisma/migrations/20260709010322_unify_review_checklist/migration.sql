-- Prune the dead columns from the existing ReviewChecklist table. All other
-- checklist data is left intact.
-- AlterTable
ALTER TABLE "ReviewChecklist" DROP COLUMN "downvoteCount",
DROP COLUMN "repositoryId",
DROP COLUMN "teamId",
DROP COLUMN "upvoteCount";

-- Copy every Guideline into ReviewChecklist, folding tag names into languages.
-- This copy MUST run before any DROP below so no authored content is lost.
INSERT INTO "ReviewChecklist"
  (id, description, severity, "categoryId", languages, "filePatterns",
   "createdById", "updatedById", "createdAt", "updatedAt")
SELECT
  g.id, g.content, g.severity, NULL,
  COALESCE(array_agg(DISTINCT t.name) FILTER (WHERE t.name IS NOT NULL), '{}'),
  '{}',
  g."createdById", g."updatedById", g."createdAt", g."updatedAt"
FROM "Guideline" g
LEFT JOIN "_GuidelineToTag" gt ON gt."A" = g.id
LEFT JOIN "Tag" t ON t.id = gt."B"
GROUP BY g.id;

-- Drop the retired tables. These run last so the copy step above can still
-- read from Guideline / Tag / _GuidelineToTag.
-- DropForeignKey
ALTER TABLE "Guideline" DROP CONSTRAINT "Guideline_createdById_fkey";

-- DropForeignKey
ALTER TABLE "Guideline" DROP CONSTRAINT "Guideline_updatedById_fkey";

-- DropForeignKey
ALTER TABLE "GuidelineEmbedding" DROP CONSTRAINT "GuidelineEmbedding_guidelineId_fkey";

-- DropForeignKey
ALTER TABLE "_GuidelineToTag" DROP CONSTRAINT "_GuidelineToTag_A_fkey";

-- DropForeignKey
ALTER TABLE "_GuidelineToTag" DROP CONSTRAINT "_GuidelineToTag_B_fkey";

-- DropTable
DROP TABLE "Guideline";

-- DropTable
DROP TABLE "GuidelineEmbedding";

-- DropTable
DROP TABLE "Tag";

-- DropTable
DROP TABLE "_GuidelineToTag";
