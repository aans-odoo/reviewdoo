-- CreateTable
CREATE TABLE "IngestionAIPoolEntry" (
    "id" TEXT NOT NULL,
    "usageType" "AIUsageType" NOT NULL,
    "aiModelConfigId" TEXT NOT NULL,
    "priority" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IngestionAIPoolEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IngestionAIPoolEntry_usageType_aiModelConfigId_key" ON "IngestionAIPoolEntry"("usageType", "aiModelConfigId");

-- CreateIndex
CREATE INDEX "IngestionAIPoolEntry_usageType_priority_idx" ON "IngestionAIPoolEntry"("usageType", "priority");

-- AddForeignKey
ALTER TABLE "IngestionAIPoolEntry" ADD CONSTRAINT "IngestionAIPoolEntry_aiModelConfigId_fkey" FOREIGN KEY ("aiModelConfigId") REFERENCES "AIModelConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Data migration: seed the pool from the existing singleton IngestionAIConfig
-- so upgrades keep working without re-selection. Each existing pointer becomes
-- a priority-0 (primary) pool entry for its usage type.
INSERT INTO "IngestionAIPoolEntry" ("id", "usageType", "aiModelConfigId", "priority", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'processing'::"AIUsageType", c."processingConfigId", 0, NOW(), NOW()
FROM "IngestionAIConfig" c
WHERE c."processingConfigId" IS NOT NULL
ON CONFLICT ("usageType", "aiModelConfigId") DO NOTHING;

INSERT INTO "IngestionAIPoolEntry" ("id", "usageType", "aiModelConfigId", "priority", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'embedding'::"AIUsageType", c."embeddingConfigId", 0, NOW(), NOW()
FROM "IngestionAIConfig" c
WHERE c."embeddingConfigId" IS NOT NULL
ON CONFLICT ("usageType", "aiModelConfigId") DO NOTHING;
