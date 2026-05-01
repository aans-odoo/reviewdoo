/*
  Warnings:

  - You are about to drop the column `description` on the `Guideline` table. All the data in the column will be lost.
  - You are about to drop the column `title` on the `Guideline` table. All the data in the column will be lost.
  - Added the required column `content` to the `Guideline` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "Guideline" DROP COLUMN "description",
DROP COLUMN "title",
ADD COLUMN     "content" TEXT NOT NULL;
