/*
  Warnings:

  - You are about to drop the column `checklistItemId` on the `Reference` table. All the data in the column will be lost.
  - You are about to drop the `ChecklistItem` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `Embedding` table. If the table is not empty, all the data it contains will be lost.
  - Added the required column `reviewChecklistId` to the `Reference` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "ReviewChecklistSource" AS ENUM ('ingested', 'manual');

-- DropForeignKey
ALTER TABLE "ChecklistItem" DROP CONSTRAINT "ChecklistItem_createdById_fkey";

-- DropForeignKey
ALTER TABLE "ChecklistItem" DROP CONSTRAINT "ChecklistItem_updatedById_fkey";

-- DropForeignKey
ALTER TABLE "Embedding" DROP CONSTRAINT "Embedding_checklistItemId_fkey";

-- DropForeignKey
ALTER TABLE "Reference" DROP CONSTRAINT "Reference_checklistItemId_fkey";

-- DropIndex
DROP INDEX "Reference_checklistItemId_idx";

-- AlterTable
ALTER TABLE "Reference" DROP COLUMN "checklistItemId",
ADD COLUMN     "reviewChecklistId" TEXT NOT NULL;

-- DropTable
DROP TABLE "ChecklistItem";

-- DropTable
DROP TABLE "Embedding";

-- DropEnum
DROP TYPE "ChecklistItemSource";

-- CreateTable
CREATE TABLE "ReviewChecklist" (
    "id" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "severity" "Severity" NOT NULL,
    "category" "Category" NOT NULL,
    "languages" TEXT[],
    "filePatterns" TEXT[],
    "source" "ReviewChecklistSource" NOT NULL DEFAULT 'ingested',
    "upvoteCount" INTEGER NOT NULL DEFAULT 0,
    "downvoteCount" INTEGER NOT NULL DEFAULT 0,
    "repositoryId" TEXT,
    "teamId" TEXT,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewChecklist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewChecklistEmbedding" (
    "id" TEXT NOT NULL,
    "vector" vector NOT NULL,
    "reviewChecklistId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewChecklistEmbedding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReviewChecklist_severity_idx" ON "ReviewChecklist"("severity");

-- CreateIndex
CREATE INDEX "ReviewChecklist_category_idx" ON "ReviewChecklist"("category");

-- CreateIndex
CREATE INDEX "ReviewChecklist_languages_idx" ON "ReviewChecklist"("languages");

-- CreateIndex
CREATE INDEX "ReviewChecklist_source_idx" ON "ReviewChecklist"("source");

-- CreateIndex
CREATE INDEX "ReviewChecklist_createdById_idx" ON "ReviewChecklist"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewChecklistEmbedding_reviewChecklistId_key" ON "ReviewChecklistEmbedding"("reviewChecklistId");

-- CreateIndex
CREATE INDEX "ReviewChecklistEmbedding_reviewChecklistId_idx" ON "ReviewChecklistEmbedding"("reviewChecklistId");

-- CreateIndex
CREATE INDEX "Reference_reviewChecklistId_idx" ON "Reference"("reviewChecklistId");

-- AddForeignKey
ALTER TABLE "ReviewChecklist" ADD CONSTRAINT "ReviewChecklist_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewChecklist" ADD CONSTRAINT "ReviewChecklist_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reference" ADD CONSTRAINT "Reference_reviewChecklistId_fkey" FOREIGN KEY ("reviewChecklistId") REFERENCES "ReviewChecklist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewChecklistEmbedding" ADD CONSTRAINT "ReviewChecklistEmbedding_reviewChecklistId_fkey" FOREIGN KEY ("reviewChecklistId") REFERENCES "ReviewChecklist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
