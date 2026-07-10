-- CreateEnum
CREATE TYPE "ReviewScope" AS ENUM ('commit', 'comment', 'general');

-- AlterTable
ALTER TABLE "ReviewChecklist" ADD COLUMN     "scopes" "ReviewScope"[];
