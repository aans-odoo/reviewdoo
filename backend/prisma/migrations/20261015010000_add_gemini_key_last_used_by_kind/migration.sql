-- Distinguish who last used a pool key when it is not a registered user.
--
-- `lastUsedByKind` records `user` | `guest` | `system`. For a signed-in user
-- `lastUsedById` is set and the kind is `user`. For the MCP retrieval endpoint
-- (unauthenticated) the kind is `guest`; for the background Indexer it is
-- `system`. Existing rows get NULL, which the serializer treats as `guest`.

-- CreateEnum
CREATE TYPE "GeminiKeyActorKind" AS ENUM ('user', 'guest', 'system');

-- AlterTable
ALTER TABLE "GeminiPoolKey" ADD COLUMN "lastUsedByKind" "GeminiKeyActorKind";
