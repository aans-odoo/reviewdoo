/*
  Warnings:

  - You are about to drop the column `commentKind` on the `Reference` table. All the data in the column will be lost.
  - You are about to drop the column `contentHash` on the `Reference` table. All the data in the column will be lost.
  - You are about to drop the column `externalCommentId` on the `Reference` table. All the data in the column will be lost.
  - You are about to drop the column `source` on the `ReviewChecklist` table. All the data in the column will be lost.
  - You are about to drop the `Author` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `IngestionAIConfig` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `IngestionAIPoolEntry` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `IngestionEvent` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `IngestionGitHubConfig` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `IngestionLog` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `RejectedComment` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `WebhookDelivery` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "IngestionAIConfig" DROP CONSTRAINT "IngestionAIConfig_embeddingConfigId_fkey";

-- DropForeignKey
ALTER TABLE "IngestionAIConfig" DROP CONSTRAINT "IngestionAIConfig_processingConfigId_fkey";

-- DropForeignKey
ALTER TABLE "IngestionAIPoolEntry" DROP CONSTRAINT "IngestionAIPoolEntry_aiModelConfigId_fkey";

-- DropForeignKey
ALTER TABLE "IngestionEvent" DROP CONSTRAINT "IngestionEvent_ingestionLogId_fkey";

-- DropForeignKey
ALTER TABLE "IngestionLog" DROP CONSTRAINT "IngestionLog_authorId_fkey";

-- DropIndex
DROP INDEX "Reference_externalCommentId_commentKind_idx";

-- DropIndex
DROP INDEX "ReviewChecklist_source_idx";

-- AlterTable
ALTER TABLE "Reference" DROP COLUMN "commentKind",
DROP COLUMN "contentHash",
DROP COLUMN "externalCommentId";

-- AlterTable
ALTER TABLE "ReviewChecklist" DROP COLUMN "source";

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "avatarUrl" TEXT DEFAULT 'https://mir-s3-cdn-cf.behance.net/project_modules/1400/026607138645739.622119b67e5e8.png';

-- DropTable
DROP TABLE "Author";

-- DropTable
DROP TABLE "IngestionAIConfig";

-- DropTable
DROP TABLE "IngestionAIPoolEntry";

-- DropTable
DROP TABLE "IngestionEvent";

-- DropTable
DROP TABLE "IngestionGitHubConfig";

-- DropTable
DROP TABLE "IngestionLog";

-- DropTable
DROP TABLE "RejectedComment";

-- DropTable
DROP TABLE "WebhookDelivery";

-- DropEnum
DROP TYPE "IngestionStatus";

-- DropEnum
DROP TYPE "ReviewChecklistSource";
