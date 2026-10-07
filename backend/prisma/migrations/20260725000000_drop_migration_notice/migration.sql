-- Remove the one-time key-pool migration notice.
--
-- The notice told users their old per-user Gemini keys had been carried over
-- into the shared pool. The feature is retired, so the columns backing it are
-- dropped: `User.keyPoolNoticeAckAt` (acknowledged-at) and
-- `GeminiPoolKey.carriedOver` (the "Carried over" flag the notice listed).
--
-- Dropping a column deletes its data. Nothing else reads these columns.

ALTER TABLE "User" DROP COLUMN IF EXISTS "keyPoolNoticeAckAt";

ALTER TABLE "GeminiPoolKey" DROP COLUMN IF EXISTS "carriedOver";
