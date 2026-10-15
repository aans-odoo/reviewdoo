-- Track who last used each shared Gemini pool key.
--
-- `lastUsedById` is nullable and FK-linked to "User" with ON DELETE SET NULL.
-- NULL means the last caller was a guest/unauthenticated client (e.g. the MCP
-- retrieval endpoint) or the background Indexer, and existing rows default to
-- NULL (rendered as "Guest" in the UI). Deleting a user keeps the key row and
-- simply drops the link back to NULL.

-- AlterTable
ALTER TABLE "GeminiPoolKey" ADD COLUMN "lastUsedById" TEXT;

-- CreateIndex
CREATE INDEX "GeminiPoolKey_lastUsedById_idx" ON "GeminiPoolKey"("lastUsedById");

-- AddForeignKey
ALTER TABLE "GeminiPoolKey" ADD CONSTRAINT "GeminiPoolKey_lastUsedById_fkey" FOREIGN KEY ("lastUsedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
