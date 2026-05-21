-- AlterTable
ALTER TABLE "IngestionLog" ADD COLUMN     "cursor" JSONB;

-- AlterTable
ALTER TABLE "Reference" ADD COLUMN     "commentKind" TEXT,
ADD COLUMN     "contentHash" TEXT,
ADD COLUMN     "externalCommentId" TEXT;

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "eventType" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RejectedComment" (
    "id" TEXT NOT NULL,
    "externalCommentId" TEXT NOT NULL,
    "commentKind" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "commentAuthorUsername" TEXT NOT NULL,
    "prAuthorUsername" TEXT,
    "prUrl" TEXT NOT NULL,
    "commentUrl" TEXT NOT NULL,
    "verdictReason" TEXT NOT NULL,
    "verdictConfidence" DOUBLE PRECISION NOT NULL,
    "gateVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RejectedComment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IngestionEvent" (
    "id" TEXT NOT NULL,
    "ingestionLogId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "externalCommentId" TEXT,
    "commentKind" TEXT,
    "verdict" TEXT,
    "verdictReason" TEXT,
    "verdictConfidence" DOUBLE PRECISION,
    "reviewChecklistId" TEXT,
    "referenceId" TEXT,
    "errorDetails" TEXT,
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IngestionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IngestionGitHubConfig" (
    "id" TEXT NOT NULL,
    "credentialKind" TEXT NOT NULL,
    "encryptedCredential" TEXT NOT NULL,
    "allowedScopes" TEXT[],
    "validatedAt" TIMESTAMP(3),
    "validationError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IngestionGitHubConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IngestionAIConfig" (
    "id" TEXT NOT NULL,
    "processingConfigId" TEXT,
    "embeddingConfigId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IngestionAIConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WebhookDelivery_deliveryId_key" ON "WebhookDelivery"("deliveryId");

-- CreateIndex
CREATE INDEX "WebhookDelivery_receivedAt_idx" ON "WebhookDelivery"("receivedAt");

-- CreateIndex
CREATE INDEX "RejectedComment_verdictReason_idx" ON "RejectedComment"("verdictReason");

-- CreateIndex
CREATE INDEX "RejectedComment_prAuthorUsername_idx" ON "RejectedComment"("prAuthorUsername");

-- CreateIndex
CREATE INDEX "RejectedComment_commentAuthorUsername_idx" ON "RejectedComment"("commentAuthorUsername");

-- CreateIndex
CREATE INDEX "RejectedComment_createdAt_idx" ON "RejectedComment"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RejectedComment_externalCommentId_commentKind_key" ON "RejectedComment"("externalCommentId", "commentKind");

-- CreateIndex
CREATE INDEX "IngestionEvent_ingestionLogId_createdAt_idx" ON "IngestionEvent"("ingestionLogId", "createdAt");

-- CreateIndex
CREATE INDEX "IngestionEvent_kind_idx" ON "IngestionEvent"("kind");

-- CreateIndex
CREATE INDEX "IngestionAIConfig_processingConfigId_idx" ON "IngestionAIConfig"("processingConfigId");

-- CreateIndex
CREATE INDEX "IngestionAIConfig_embeddingConfigId_idx" ON "IngestionAIConfig"("embeddingConfigId");

-- CreateIndex
CREATE INDEX "Reference_externalCommentId_commentKind_idx" ON "Reference"("externalCommentId", "commentKind");

-- AddForeignKey
ALTER TABLE "IngestionEvent" ADD CONSTRAINT "IngestionEvent_ingestionLogId_fkey" FOREIGN KEY ("ingestionLogId") REFERENCES "IngestionLog"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IngestionAIConfig" ADD CONSTRAINT "IngestionAIConfig_processingConfigId_fkey" FOREIGN KEY ("processingConfigId") REFERENCES "AIModelConfig"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IngestionAIConfig" ADD CONSTRAINT "IngestionAIConfig_embeddingConfigId_fkey" FOREIGN KEY ("embeddingConfigId") REFERENCES "AIModelConfig"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex (partial unique — Prisma cannot express partial unique indexes in the schema)
CREATE UNIQUE INDEX "reference_external_id_kind_unique" ON "Reference" ("externalCommentId", "commentKind") WHERE "externalCommentId" IS NOT NULL AND "commentKind" IS NOT NULL;
