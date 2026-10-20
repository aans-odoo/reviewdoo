-- AlterTable
ALTER TABLE "ActivityLog" ADD COLUMN "dedupeKey" TEXT;

-- CreateIndex
CREATE INDEX "ActivityLog_dedupeKey_createdAt_idx" ON "ActivityLog"("dedupeKey", "createdAt");
