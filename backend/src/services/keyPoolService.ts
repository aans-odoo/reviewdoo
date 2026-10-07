/**
 * Shared Gemini key pool: list, add, remove, re-check, and the one-time
 * Migration_Notice (Req 2, 4, 5.11, 5.14–5.19, 11.2, 11.3).
 *
 * Security:
 * - `toView()` is the only serializer. Views carry the Key_Hint and metadata,
 *   never `encryptedKey` or `keyFingerprint` (11.3).
 * - Plaintext keys exist only inside `addKey` / `recheckKey` while the key is
 *   validated and encrypted, and are registered with the log redactor for that
 *   time (11.2, 11.4).
 */

import { Prisma, PrismaClient } from '@prisma/client';
import type { GeminiPoolKey } from '@prisma/client';
import { KEY_VALIDATION_TEXT } from '../config/embedding.js';
import { GeminiError, type GeminiErrorCategory } from '../providers/geminiClient.js';
import { clearCooldown, coolingDownUntil } from '../providers/keyRotation.js';
import { embedWithKey } from './embeddingService.js';
import { requestRun as requestIndexerRun } from './indexer.js';
import { decrypt, encrypt, keyFingerprint } from '../utils/encryption.js';
import {
  ConflictError,
  ForbiddenError,
  InvalidVectorError,
  KeyValidationError,
  NotFoundError,
  ValidationError,
} from '../utils/errors.js';
import { registerSecret } from '../utils/redact.js';
import type { KeyFailureReason, PoolKeyAdminView, PoolKeyView, UserInfo } from '../types/api.js';

const prisma = new PrismaClient();

/** Maximum Pool_Keys one user may own (2.5). */
const MAX_KEYS_PER_USER = 5;
/** Maximum accepted key length after trimming (2.3). */
const MAX_KEY_LENGTH = 256;

const DUPLICATE_KEY_MESSAGE = 'This key is already in the pool';

/** The caller as set on `req.user` by the auth middleware. */
type Actor = Pick<UserInfo, 'id' | 'role'>;

type OwnerFields = { id: string; name: string; email: string; avatarUrl: string };

const ownerSelect = { id: true, name: true, email: true, avatarUrl: true } as const;

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

/** The only Pool_Key serializer. Excludes `encryptedKey` and `keyFingerprint` (11.3). */
function toView(key: GeminiPoolKey): PoolKeyView {
  const cooling = coolingDownUntil(key.id);
  return {
    id: key.id,
    keyHint: key.keyHint,
    status: key.status,
    carriedOver: key.carriedOver,
    createdAt: key.createdAt.toISOString(),
    lastUsedAt: key.lastUsedAt ? key.lastUsedAt.toISOString() : null,
    lastErrorCategory: key.lastErrorCategory,
    lastErrorAt: key.lastErrorAt ? key.lastErrorAt.toISOString() : null,
    coolingDownUntil: cooling ? cooling.toISOString() : null,
  };
}

function toAdminView(key: GeminiPoolKey & { owner: OwnerFields }): PoolKeyAdminView {
  const { id, name, email, avatarUrl } = key.owner;
  return { ...toView(key), owner: { id, name, email, avatarUrl } };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export async function hasActiveKey(): Promise<boolean> {
  // Imported (carried-over) keys are ordinary Active rows and count here (5.11).
  const count = await prisma.geminiPoolKey.count({ where: { status: 'active' } });
  return count > 0;
}

function canManage(actor: Actor, key: { ownerId: string }): boolean {
  return key.ownerId === actor.id || actor.role === 'admin';
}

async function findManageableKey(actor: Actor, keyId: string): Promise<GeminiPoolKey> {
  const key = await prisma.geminiPoolKey.findUnique({ where: { id: keyId } });
  if (!key) {
    throw new NotFoundError('Key not found');
  }
  if (!canManage(actor, key)) {
    throw new ForbiddenError('You can only manage your own keys');
  }
  return key;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/** Outcome of one Key_Validation call. */
type ValidationOutcome =
  | { ok: true }
  | { ok: false; reason: KeyFailureReason; category: GeminiErrorCategory };

const REASON_BY_CATEGORY: Record<GeminiErrorCategory, KeyFailureReason> = {
  key_rejected: 'Key rejected by Gemini',
  rate_limited: 'Quota exceeded',
  upstream_unavailable: 'Gemini unreachable',
  network: 'Gemini unreachable',
  unexpected_response: 'Unexpected response from Gemini',
};

/**
 * Key_Validation: one embedding request with this exact key and the fixed
 * test text, no rotation (2.6, 4.5). Succeeds only on a Valid_Vector.
 * Gemini failures and invalid vectors map to one of the four reasons (2.8);
 * any other error is a bug and propagates.
 */
async function validateKey(plaintext: string): Promise<ValidationOutcome> {
  try {
    await embedWithKey(plaintext, KEY_VALIDATION_TEXT);
    return { ok: true };
  } catch (err) {
    if (err instanceof GeminiError) {
      return { ok: false, reason: REASON_BY_CATEGORY[err.category], category: err.category };
    }
    if (err instanceof InvalidVectorError) {
      return { ok: false, reason: REASON_BY_CATEGORY.unexpected_response, category: 'unexpected_response' };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Members get their own keys and whether the pool has an Active key (4.2).
 * Admins additionally get every key with its Owner (4.3).
 */
export async function listKeys(actor: Actor): Promise<{
  hasActiveKey: boolean;
  myKeys: PoolKeyView[];
  allKeys?: PoolKeyAdminView[];
}> {
  const orderBy = [{ createdAt: 'desc' as const }, { id: 'asc' as const }];

  const [active, mine] = await Promise.all([
    hasActiveKey(),
    prisma.geminiPoolKey.findMany({ where: { ownerId: actor.id }, orderBy }),
  ]);

  const result: { hasActiveKey: boolean; myKeys: PoolKeyView[]; allKeys?: PoolKeyAdminView[] } = {
    hasActiveKey: active,
    myKeys: mine.map(toView),
  };

  if (actor.role === 'admin') {
    const all = await prisma.geminiPoolKey.findMany({
      include: { owner: { select: ownerSelect } },
      orderBy,
    });
    result.allKeys = all.map(toAdminView);
  }

  return result;
}

/**
 * Pool status for the caller. The Migration_Notice is pending while the caller
 * owns at least one carried-over key and has not acknowledged it (5.14, 5.18, 5.19).
 */
export async function getStatus(actor: Actor): Promise<{
  hasActiveKey: boolean;
  migrationNotice: { pending: boolean; keys: { id: string; keyHint: string }[] };
}> {
  const [active, user, carried] = await Promise.all([
    hasActiveKey(),
    prisma.user.findUnique({ where: { id: actor.id }, select: { keyPoolNoticeAckAt: true } }),
    prisma.geminiPoolKey.findMany({
      where: { ownerId: actor.id, carriedOver: true },
      select: { id: true, keyHint: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    }),
  ]);

  const acknowledged = !user || user.keyPoolNoticeAckAt !== null;
  return {
    hasActiveKey: active,
    migrationNotice: { pending: carried.length > 0 && !acknowledged, keys: carried },
  };
}

/**
 * Add a key to the pool. Checks run in this order and each rejection leaves
 * the pool unchanged: consent (2.2) → length (2.3) → duplicate (2.4) →
 * 5-key limit (2.5) → Key_Validation (2.6, 2.8). Only then is the key stored,
 * encrypted, as Active (2.7).
 */
export async function addKey(
  actor: Actor,
  input: { apiKey: unknown; consent: unknown },
): Promise<PoolKeyView> {
  if (input.consent !== true) {
    throw new ValidationError('Consent is required');
  }

  if (typeof input.apiKey !== 'string') {
    throw new ValidationError('apiKey is required');
  }
  const trimmed = input.apiKey.trim();
  if (trimmed.length === 0) {
    throw new ValidationError('apiKey is required');
  }
  if (trimmed.length > MAX_KEY_LENGTH) {
    throw new ValidationError(`apiKey must be at most ${MAX_KEY_LENGTH} characters`);
  }

  // Keep the submitted value out of any error that gets logged (11.4).
  const unregister = registerSecret(trimmed);
  try {
    const fingerprint = keyFingerprint(trimmed);

    const duplicate = await prisma.geminiPoolKey.findUnique({
      where: { keyFingerprint: fingerprint },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictError(DUPLICATE_KEY_MESSAGE);
    }

    const owned = await prisma.geminiPoolKey.count({ where: { ownerId: actor.id } });
    if (owned >= MAX_KEYS_PER_USER) {
      throw new ValidationError(`You can add up to ${MAX_KEYS_PER_USER} keys`);
    }

    const outcome = await validateKey(trimmed);
    if (!outcome.ok) {
      throw new KeyValidationError(outcome.reason);
    }

    const encryptedKey = encrypt(trimmed);
    const keyHint = trimmed.slice(-4);

    let created: GeminiPoolKey;
    try {
      created = await prisma.$transaction(async (tx) => {
        // Serialise concurrent adds by the same owner, then recount under the lock.
        await tx.$queryRaw`SELECT 1 FROM "User" WHERE id = ${actor.id} FOR UPDATE`;
        const count = await tx.geminiPoolKey.count({ where: { ownerId: actor.id } });
        if (count >= MAX_KEYS_PER_USER) {
          throw new ValidationError(`You can add up to ${MAX_KEYS_PER_USER} keys`);
        }
        return tx.geminiPoolKey.create({
          data: {
            encryptedKey,
            keyHint,
            keyFingerprint: fingerprint,
            status: 'active',
            ownerId: actor.id,
          },
        });
      });
    } catch (err) {
      // A concurrent add of the same key lost the race on the unique fingerprint.
      if (isUniqueViolation(err)) {
        throw new ConflictError(DUPLICATE_KEY_MESSAGE);
      }
      throw err;
    }

    // A new Active key may unblock pending embeddings (Req 9.1).
    requestIndexerRun('key-added');

    return toView(created);
  } finally {
    unregister();
  }
}

/** Delete a key and its encrypted value. Owner or Admin only (4.4, 4.7). */
export async function removeKey(actor: Actor, keyId: string): Promise<void> {
  await findManageableKey(actor, keyId);
  // deleteMany: a concurrent removal is not an error.
  await prisma.geminiPoolKey.deleteMany({ where: { id: keyId } });
  clearCooldown(keyId);
}

/**
 * Re-run Key_Validation on an Invalid key. Owner or Admin only (4.5, 4.7).
 * Success sets the key Active and clears its error fields and cooldown.
 * Failure keeps it Invalid and records the failure category and time.
 */
export async function recheckKey(
  actor: Actor,
  keyId: string,
): Promise<{ key: PoolKeyView; ok: boolean; reason?: KeyFailureReason }> {
  const key = await findManageableKey(actor, keyId);
  if (key.status !== 'invalid') {
    throw new ValidationError('Only invalid keys can be re-checked');
  }

  // Plaintext lives only in this frame and is redacted from logs (11.2, 11.4).
  const plaintext = decrypt(key.encryptedKey);
  const unregister = registerSecret(plaintext);
  let outcome: ValidationOutcome;
  try {
    outcome = await validateKey(plaintext);
  } finally {
    unregister();
  }

  if (outcome.ok) {
    await prisma.geminiPoolKey.updateMany({
      where: { id: keyId },
      data: { status: 'active', lastErrorCategory: null, lastErrorAt: null },
    });
    clearCooldown(keyId);
    // The key is Active again and may unblock pending embeddings (Req 9.1).
    requestIndexerRun('key-rechecked');
  } else {
    await prisma.geminiPoolKey.updateMany({
      where: { id: keyId },
      data: { lastErrorCategory: outcome.category, lastErrorAt: new Date() },
    });
  }

  // Re-read: the key may have been removed while Gemini was answering.
  const updated = await prisma.geminiPoolKey.findUnique({ where: { id: keyId } });
  if (!updated) {
    throw new NotFoundError('Key not found');
  }

  return outcome.ok
    ? { key: toView(updated), ok: true }
    : { key: toView(updated), ok: false, reason: outcome.reason };
}

/** Record the Migration_Notice acknowledgment once, server-side (5.17, 5.18). */
export async function acknowledgeMigrationNotice(actor: Actor): Promise<void> {
  await prisma.user.updateMany({
    where: { id: actor.id, keyPoolNoticeAckAt: null },
    data: { keyPoolNoticeAckAt: new Date() },
  });
}

/** Delete every key owned by a user, inside the caller's transaction (4.8). */
export async function deleteKeysOwnedBy(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  const keys = await tx.geminiPoolKey.findMany({ where: { ownerId: userId }, select: { id: true } });
  if (keys.length === 0) return;
  await tx.geminiPoolKey.deleteMany({ where: { ownerId: userId } });
  for (const { id } of keys) clearCooldown(id);
}
