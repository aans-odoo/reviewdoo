/*
  Warnings:

  - You are about to drop the column `guidelineSetId` on the `Guideline` table. All the data in the column will be lost.
  - You are about to drop the `GuidelineSet` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "Guideline" DROP CONSTRAINT "Guideline_guidelineSetId_fkey";

-- DropForeignKey
ALTER TABLE "GuidelineSet" DROP CONSTRAINT "GuidelineSet_createdById_fkey";

-- DropForeignKey
ALTER TABLE "GuidelineSet" DROP CONSTRAINT "GuidelineSet_updatedById_fkey";

-- DropIndex
DROP INDEX "Guideline_guidelineSetId_idx";

-- AlterTable
ALTER TABLE "Guideline" DROP COLUMN "guidelineSetId";

-- DropTable
DROP TABLE "GuidelineSet";

-- CreateTable
CREATE TABLE "Tag" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Tag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_GuidelineToTag" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_GuidelineToTag_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE UNIQUE INDEX "Tag_name_key" ON "Tag"("name");

-- CreateIndex
CREATE INDEX "_GuidelineToTag_B_index" ON "_GuidelineToTag"("B");

-- AddForeignKey
ALTER TABLE "_GuidelineToTag" ADD CONSTRAINT "_GuidelineToTag_A_fkey" FOREIGN KEY ("A") REFERENCES "Guideline"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_GuidelineToTag" ADD CONSTRAINT "_GuidelineToTag_B_fkey" FOREIGN KEY ("B") REFERENCES "Tag"("id") ON DELETE CASCADE ON UPDATE CASCADE;
