-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "vector";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('admin', 'member');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('critical', 'major', 'minor', 'suggestion');

-- CreateEnum
CREATE TYPE "Category" AS ENUM ('security', 'performance', 'readability', 'architecture', 'testing', 'error_handling', 'accessibility', 'other');

-- CreateEnum
CREATE TYPE "ChecklistItemSource" AS ENUM ('ingested', 'manual');

-- CreateEnum
CREATE TYPE "IngestionStatus" AS ENUM ('pending', 'running', 'completed', 'failed', 'paused');

-- CreateEnum
CREATE TYPE "AIUsageType" AS ENUM ('embedding', 'processing');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'member',
    "passwordHash" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "inviteToken" TEXT,
    "inviteExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SmtpConfig" (
    "id" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "username" TEXT NOT NULL,
    "encryptedPassword" TEXT NOT NULL,
    "fromEmail" TEXT NOT NULL,
    "fromName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SmtpConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Author" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "displayName" TEXT,
    "avatarUrl" TEXT,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "lastIngested" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Author_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChecklistItem" (
    "id" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "severity" "Severity" NOT NULL,
    "category" "Category" NOT NULL,
    "languages" TEXT[],
    "filePatterns" TEXT[],
    "source" "ChecklistItemSource" NOT NULL DEFAULT 'ingested',
    "upvoteCount" INTEGER NOT NULL DEFAULT 0,
    "downvoteCount" INTEGER NOT NULL DEFAULT 0,
    "repositoryId" TEXT,
    "teamId" TEXT,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChecklistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Reference" (
    "id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "description" TEXT,
    "contributorUser" TEXT,
    "checklistItemId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Reference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GuidelineSet" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GuidelineSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Guideline" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "severity" "Severity" NOT NULL,
    "guidelineSetId" TEXT NOT NULL,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Guideline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IngestionLog" (
    "id" TEXT NOT NULL,
    "status" "IngestionStatus" NOT NULL,
    "source" TEXT NOT NULL,
    "authorId" TEXT,
    "platform" TEXT,
    "commentsTotal" INTEGER NOT NULL DEFAULT 0,
    "commentsFetched" INTEGER NOT NULL DEFAULT 0,
    "errorDetails" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IngestionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AIModelConfig" (
    "id" TEXT NOT NULL,
    "providerName" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "encryptedKey" TEXT NOT NULL,
    "usageType" "AIUsageType" NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AIModelConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Embedding" (
    "id" TEXT NOT NULL,
    "vector" vector NOT NULL,
    "checklistItemId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Embedding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GuidelineEmbedding" (
    "id" TEXT NOT NULL,
    "vector" vector NOT NULL,
    "guidelineId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GuidelineEmbedding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_inviteToken_key" ON "User"("inviteToken");

-- CreateIndex
CREATE INDEX "User_email_idx" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_inviteToken_idx" ON "User"("inviteToken");

-- CreateIndex
CREATE INDEX "Author_platform_idx" ON "Author"("platform");

-- CreateIndex
CREATE UNIQUE INDEX "Author_username_platform_key" ON "Author"("username", "platform");

-- CreateIndex
CREATE INDEX "ChecklistItem_severity_idx" ON "ChecklistItem"("severity");

-- CreateIndex
CREATE INDEX "ChecklistItem_category_idx" ON "ChecklistItem"("category");

-- CreateIndex
CREATE INDEX "ChecklistItem_languages_idx" ON "ChecklistItem"("languages");

-- CreateIndex
CREATE INDEX "ChecklistItem_source_idx" ON "ChecklistItem"("source");

-- CreateIndex
CREATE INDEX "ChecklistItem_createdById_idx" ON "ChecklistItem"("createdById");

-- CreateIndex
CREATE INDEX "Reference_checklistItemId_idx" ON "Reference"("checklistItemId");

-- CreateIndex
CREATE UNIQUE INDEX "GuidelineSet_name_key" ON "GuidelineSet"("name");

-- CreateIndex
CREATE INDEX "GuidelineSet_createdById_idx" ON "GuidelineSet"("createdById");

-- CreateIndex
CREATE INDEX "Guideline_guidelineSetId_idx" ON "Guideline"("guidelineSetId");

-- CreateIndex
CREATE INDEX "Guideline_severity_idx" ON "Guideline"("severity");

-- CreateIndex
CREATE INDEX "Guideline_createdById_idx" ON "Guideline"("createdById");

-- CreateIndex
CREATE INDEX "IngestionLog_status_idx" ON "IngestionLog"("status");

-- CreateIndex
CREATE INDEX "IngestionLog_authorId_idx" ON "IngestionLog"("authorId");

-- CreateIndex
CREATE INDEX "IngestionLog_startedAt_idx" ON "IngestionLog"("startedAt");

-- CreateIndex
CREATE INDEX "AIModelConfig_userId_idx" ON "AIModelConfig"("userId");

-- CreateIndex
CREATE INDEX "AIModelConfig_usageType_idx" ON "AIModelConfig"("usageType");

-- CreateIndex
CREATE UNIQUE INDEX "AIModelConfig_userId_usageType_isActive_key" ON "AIModelConfig"("userId", "usageType", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Embedding_checklistItemId_key" ON "Embedding"("checklistItemId");

-- CreateIndex
CREATE INDEX "Embedding_checklistItemId_idx" ON "Embedding"("checklistItemId");

-- CreateIndex
CREATE UNIQUE INDEX "GuidelineEmbedding_guidelineId_key" ON "GuidelineEmbedding"("guidelineId");

-- CreateIndex
CREATE INDEX "GuidelineEmbedding_guidelineId_idx" ON "GuidelineEmbedding"("guidelineId");

-- AddForeignKey
ALTER TABLE "ChecklistItem" ADD CONSTRAINT "ChecklistItem_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistItem" ADD CONSTRAINT "ChecklistItem_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reference" ADD CONSTRAINT "Reference_checklistItemId_fkey" FOREIGN KEY ("checklistItemId") REFERENCES "ChecklistItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuidelineSet" ADD CONSTRAINT "GuidelineSet_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuidelineSet" ADD CONSTRAINT "GuidelineSet_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Guideline" ADD CONSTRAINT "Guideline_guidelineSetId_fkey" FOREIGN KEY ("guidelineSetId") REFERENCES "GuidelineSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Guideline" ADD CONSTRAINT "Guideline_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Guideline" ADD CONSTRAINT "Guideline_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IngestionLog" ADD CONSTRAINT "IngestionLog_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "Author"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIModelConfig" ADD CONSTRAINT "AIModelConfig_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Embedding" ADD CONSTRAINT "Embedding_checklistItemId_fkey" FOREIGN KEY ("checklistItemId") REFERENCES "ChecklistItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuidelineEmbedding" ADD CONSTRAINT "GuidelineEmbedding_guidelineId_fkey" FOREIGN KEY ("guidelineId") REFERENCES "Guideline"("id") ON DELETE CASCADE ON UPDATE CASCADE;
