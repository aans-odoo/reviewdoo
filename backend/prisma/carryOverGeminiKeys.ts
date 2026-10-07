/**
 * One-time carry-over of Gemini keys from the retired per-user `AIModelConfig`
 * table into the `"GeminiKeyCarryOverStaging"` table. Runs BEFORE
 * `prisma migrate deploy`; the `20260720000000_gemini_key_pool` migration then
 * moves the staged rows into `GeminiPoolKey` and drops `AIModelConfig` in one
 * transaction.
 *
 * Why a Node step: Postgres cannot decrypt our AES-256-GCM blobs, and the key
 * hint plus the fingerprint (used for dedupe) need the plaintext. Plaintext
 * exists only in memory inside `prepare()`; it is never logged, written to a
 * file, or stored. The staging table holds the ORIGINAL ciphertext.
 *
 * Idempotent: if `AIModelConfig` no longer exists (fresh DB, or the migration
 * already ran) it logs "nothing to carry over" and exits 0. Otherwise it
 * rebuilds the staging table from scratch on every run.
 *
 * The Prisma client no longer has an `AIModelConfig` model, so only
 * `$queryRaw` / `$executeRaw` are used. No request is sent to Gemini.
 *
 * Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.10
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { getConfig } from '../src/config/index.js';
import { decrypt, keyFingerprint } from '../src/utils/encryption.js';

const MAX_KEY_LENGTH = 256;
const MAX_KEYS_PER_USER = 5;

// Instantiated first: Prisma Client loads `.env` into process.env, which
// getConfig() (ENCRYPTION_KEY, DATABASE_URL, JWT_SECRET) then reads.
const prisma = new PrismaClient();

interface SourceRow {
  userId: string;
  encryptedKey: string;
  /** Text form of the original timestamp(3), round-tripped without TZ shifts. */
  createdAt: string;
}

interface StagedRow {
  id: string;
  ownerId: string;
  encryptedKey: string;
  keyHint: string;
  keyFingerprint: string;
  createdAt: string;
}

/**
 * Decrypt, validate, fingerprint, dedupe, and cap. `rows` must be ordered
 * most recent first (`createdAt DESC, id`), so "first seen wins" keeps the
 * most recent row for both the fingerprint dedupe and the per-user cap.
 */
function prepare(rows: SourceRow[]): { staged: StagedRow[]; skipped: number } {
  const seenFingerprints = new Set<string>();
  const perUser = new Map<string, number>();
  const staged: StagedRow[] = [];
  let skipped = 0;

  for (const row of rows) {
    let keyHint: string;
    let fingerprint: string;
    try {
      const trimmed = decrypt(row.encryptedKey).trim();
      if (trimmed.length === 0 || trimmed.length > MAX_KEY_LENGTH) {
        skipped++;
        continue;
      }
      keyHint = trimmed.slice(-4);
      fingerprint = keyFingerprint(trimmed);
      // `trimmed` goes out of scope here; nothing else references the plaintext.
    } catch {
      // Undecryptable with the current ENCRYPTION_KEY (Req 5.7).
      skipped++;
      continue;
    }

    // Same key value held by several rows: keep only the most recent (Req 5.4).
    if (seenFingerprints.has(fingerprint)) continue;
    seenFingerprints.add(fingerprint);

    // At most 5 distinct keys per user, most recent first (Req 5.5).
    const count = perUser.get(row.userId) ?? 0;
    if (count >= MAX_KEYS_PER_USER) continue;
    perUser.set(row.userId, count + 1);

    staged.push({
      id: randomUUID(),
      ownerId: row.userId,
      encryptedKey: row.encryptedKey,
      keyHint,
      keyFingerprint: fingerprint,
      createdAt: row.createdAt,
    });
  }

  return { staged, skipped };
}

async function main(): Promise<void> {
  // Fail fast on missing/invalid config so it is never mistaken for
  // "undecryptable" rows and silently skipped. These messages name only the
  // env variable, never its value.
  try {
    getConfig();
  } catch (err) {
    console.error(`[carry-over] ${err instanceof Error ? err.message : 'invalid configuration'}`);
    process.exitCode = 1;
    return;
  }

  const [{ reg }] = await prisma.$queryRaw<{ reg: string | null }[]>`
    SELECT to_regclass('"AIModelConfig"')::text AS reg
  `;
  if (reg === null) {
    console.log('[carry-over] nothing to carry over');
    return;
  }

  // Any usageType, any isActive; only gemini rows of active users (Req 5.1–5.3).
  const rows = await prisma.$queryRaw<SourceRow[]>`
    SELECT c."userId", c."encryptedKey", c."createdAt"::text AS "createdAt"
    FROM "AIModelConfig" c
    JOIN "User" u ON u.id = c."userId"
    WHERE c."providerName" = 'gemini' AND u."isActive"
    ORDER BY c."createdAt" DESC, c.id
  `;

  const { staged, skipped } = prepare(rows);

  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`DROP TABLE IF EXISTS "GeminiKeyCarryOverStaging"`;
      await tx.$executeRaw`
        CREATE TABLE "GeminiKeyCarryOverStaging" (
          id               text,
          "ownerId"        text,
          "encryptedKey"   text,
          "keyHint"        text,
          "keyFingerprint" text,
          "createdAt"      timestamp(3)
        )
      `;
      for (const s of staged) {
        await tx.$executeRaw`
          INSERT INTO "GeminiKeyCarryOverStaging"
            (id, "ownerId", "encryptedKey", "keyHint", "keyFingerprint", "createdAt")
          VALUES
            (${s.id}, ${s.ownerId}, ${s.encryptedKey}, ${s.keyHint}, ${s.keyFingerprint},
             ${s.createdAt}::timestamp(3))
        `;
      }
    },
    { timeout: 60_000 },
  );

  console.log(`[carry-over] carried=${staged.length} skipped=${skipped}`);
}

main()
  .catch((err: unknown) => {
    // Log only the error type/code: raw-query errors can echo parameters,
    // which here include ciphertext and fingerprints.
    const name = err instanceof Error ? err.name : 'UnknownError';
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? ` code=${String((err as { code: unknown }).code)}`
        : '';
    console.error(`[carry-over] failed: ${name}${code}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
