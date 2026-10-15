import type { Prisma, PrismaClient } from '@prisma/client';
import { EMBEDDING_DIMENSION, EMBEDDING_MODEL, buildEmbedRequest, type EmbedKind } from '../config/embedding.js';
import { embedContent } from '../providers/geminiClient.js';
import { withPoolKey } from '../providers/keyRotation.js';
import { EmptyEmbeddingInputError, InvalidVectorError } from '../utils/errors.js';

/**
 * Turns text into a Valid_Vector (768 finite numbers, L2-normalised) using the
 * fixed Embedding_Model (Req 7.3–7.5, 7.9), and owns the single write path for
 * `ReviewChecklistEmbedding` (Req 7.6, 7.7).
 */

/** True when `v` is an array of exactly EMBEDDING_DIMENSION finite numbers. */
export function isValidVector(v: unknown): v is number[] {
  if (!Array.isArray(v) || v.length !== EMBEDDING_DIMENSION) return false;
  for (const x of v) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return false;
  }
  return true;
}

/** Reject empty or whitespace-only input before any request is sent (7.4). */
function assertNonEmpty(text: string): void {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new EmptyEmbeddingInputError();
  }
}

/**
 * Validate the raw Gemini output and return it L2-normalised (7.5).
 * Throws `InvalidVectorError` for anything that is not a Valid_Vector or has a
 * zero norm. This is not a `GeminiError`, so key rotation never fails over on it.
 */
function toNormalisedVector(values: unknown): number[] {
  if (!isValidVector(values)) throw new InvalidVectorError();

  let sumSquares = 0;
  for (const x of values) sumSquares += x * x;
  const norm = Math.sqrt(sumSquares);
  if (!Number.isFinite(norm) || norm === 0) throw new InvalidVectorError();

  const normalised = values.map((x) => x / norm);
  // Guard against underflow/overflow producing non-finite elements.
  if (!isValidVector(normalised)) throw new InvalidVectorError();
  return normalised;
}

async function embedWithRotation(
  text: string,
  kind: EmbedKind,
  usedById: string | null,
): Promise<number[]> {
  assertNonEmpty(text);
  const body = buildEmbedRequest(text, kind);
  const values = await withPoolKey((apiKey) => embedContent(apiKey, body), usedById);
  return toNormalisedVector(values);
}

/**
 * Document formatting (RETRIEVAL_DOCUMENT): Review_Checklist descriptions.
 * `usedById` records who triggered the embed on the key (null = guest/Indexer).
 */
export async function embedDocument(text: string, usedById: string | null = null): Promise<number[]> {
  return embedWithRotation(text, 'document', usedById);
}

/**
 * Query formatting (RETRIEVAL_QUERY): search text, duplicate checks, retrieval input.
 * `usedById` records who triggered the embed on the key (null = guest).
 */
export async function embedQuery(text: string, usedById: string | null = null): Promise<number[]> {
  return embedWithRotation(text, 'query', usedById);
}

/**
 * Embed with one specific key and no rotation, using query formatting.
 * Used for Key_Validation; `GeminiError` propagates so callers can map the reason.
 */
export async function embedWithKey(apiKey: string, text: string): Promise<number[]> {
  assertNonEmpty(text);
  const values = await embedContent(apiKey, buildEmbedRequest(text, 'query'));
  return toNormalisedVector(values);
}

/** Serialise to a pgvector literal: `[v1,v2,...]`. */
function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}

/**
 * The only code path that writes `ReviewChecklistEmbedding` (7.6, 7.7).
 *
 * Rejects (throws `InvalidVectorError`, writes nothing, previous embedding kept)
 * when the vector is not a Valid_Vector or `model !== EMBEDDING_MODEL`.
 * Otherwise runs one atomic upsert writing vector and model together. When
 * `expectedDescription` is given, the write is dropped if the checklist's
 * description changed (or the checklist was deleted) in the meantime.
 *
 * @returns `true` when a row was inserted or updated, `false` when the guard dropped it.
 */
export async function writeChecklistEmbedding(
  db: Prisma.TransactionClient | PrismaClient,
  checklistId: string,
  vector: number[],
  model: string,
  expectedDescription?: string,
): Promise<boolean> {
  if (!isValidVector(vector)) {
    throw new InvalidVectorError('Refusing to store an invalid embedding vector');
  }
  if (model !== EMBEDDING_MODEL) {
    throw new InvalidVectorError('Refusing to store an embedding from a different model');
  }

  const vectorLiteral = toVectorLiteral(vector);
  const description = expectedDescription ?? null;

  const affected = await db.$executeRaw`
    INSERT INTO "ReviewChecklistEmbedding" (id, vector, model, "reviewChecklistId", "createdAt")
    SELECT gen_random_uuid(), ${vectorLiteral}::vector(768), ${model}, rc.id, NOW()
    FROM "ReviewChecklist" rc
    WHERE rc.id = ${checklistId} AND (${description}::text IS NULL OR rc.description = ${description}::text)
    ON CONFLICT ("reviewChecklistId") DO UPDATE
      SET vector = EXCLUDED.vector, model = EXCLUDED.model, "createdAt" = NOW()`;

  return affected > 0;
}
