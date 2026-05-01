-- DropIndex
DROP INDEX IF EXISTS "AIModelConfig_userId_usageType_isActive_key";

-- CreateIndex (non-unique composite index for lookups)
CREATE INDEX "AIModelConfig_userId_usageType_isActive_idx" ON "AIModelConfig"("userId", "usageType", "isActive");

-- Create a partial unique index: only one active config per user per usage type
CREATE UNIQUE INDEX "AIModelConfig_userId_usageType_active_unique" ON "AIModelConfig"("userId", "usageType") WHERE "isActive" = true;
