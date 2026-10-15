/**
 * Key rotation over the shared Gemini key pool (Req 6, 5.11, 5.12, 11.2).
 *
 * `withPoolKey(call)` picks an Active pool key in round-robin order, hands the
 * decrypted value to `call`, and fails over between keys based on the
 * `GeminiError` category the call raises:
 *
 *   - success               → fire-and-forget `lastUsedAt` update (6.7)
 *   - `rate_limited`        → cool the key down (server hint or 60 s), record
 *                             the error, try the next key (6.2)
 *   - `key_rejected`        → set the key `invalid`, record the error, try the
 *                             next key (6.3, 5.12)
 *   - `upstream_unavailable` / `network`
 *                           → record the error, retry once per call with the
 *                             next key, then rethrow (6.4)
 *   - `unexpected_response` → rethrow (a different key won't fix it)
 *
 * Rotation cursor and cooldowns are module state, shared by every request in
 * this backend process (6.1). Neither is persisted: cooldowns last seconds to
 * minutes, and a restart simply clears them.
 *
 * Invalid keys are never loaded as candidates and cooling keys are skipped, so
 * no call is ever served by either (6.8). Imported (carried-over) keys are
 * ordinary Active rows and rotate like any other (5.11).
 *
 * Security: the plaintext key exists only inside `tryKey`'s stack frame and is
 * registered with the log redactor for the duration of the call (11.2, 11.4).
 * Logs carry only error categories, never key material.
 */

import { PrismaClient } from '@prisma/client';
import { GeminiError, type GeminiErrorCategory } from './geminiClient.js';
import { AIKeysBusyError, AINotConfiguredError } from '../utils/errors.js';
import { decrypt } from '../utils/encryption.js';
import { registerSecret } from '../utils/redact.js';

const prisma = new PrismaClient();

/** Cooldown applied to a 429 that carries no usable retry hint (6.2). */
const DEFAULT_COOLDOWN_MS = 60_000;

interface CandidateKey {
  id: string;
  encryptedKey: string;
  createdAt: Date;
}

/**
 * Who a pool-key call runs on behalf of, recorded as the key's last user:
 *   - `{ id }`  — a signed-in user (stored as `lastUsedById`, kind `user`).
 *   - `'guest'` — an unauthenticated caller (e.g. the MCP retrieval endpoint).
 *   - `'system'`— a background job with no user (e.g. the Indexer).
 */
export type KeyUser = { id: string } | 'guest' | 'system';

/** Map a `KeyUser` to the `lastUsedBy*` columns persisted on success. */
function lastUsedColumns(usedBy: KeyUser): {
  lastUsedById: string | null;
  lastUsedByKind: 'user' | 'guest' | 'system';
} {
  if (typeof usedBy === 'object') {
    return { lastUsedById: usedBy.id, lastUsedByKind: 'user' };
  }
  return { lastUsedById: null, lastUsedByKind: usedBy };
}

/** keyId → epoch ms until which the key is Cooling_Down. */
const cooldownUntil = new Map<string, number>();

/**
 * Round-robin cursor: the last key handed out. The `createdAt` is kept as well,
 * so "next after the cursor" stays well defined when that key is removed.
 */
let lastSelectedKeyId: string | null = null;
let lastSelectedCreatedAtMs: number | null = null;

function isCoolingDown(keyId: string, now: number): boolean {
  const until = cooldownUntil.get(keyId);
  if (until === undefined) return false;
  if (until > now) return true;
  cooldownUntil.delete(keyId);
  return false;
}

/** When the key stops Cooling_Down, or `null` if it is selectable now. For list views. */
export function coolingDownUntil(keyId: string): Date | null {
  return isCoolingDown(keyId, Date.now()) ? new Date(cooldownUntil.get(keyId)!) : null;
}

/**
 * Milliseconds until the soonest in-memory cooldown ends, or `null` when no key
 * is Cooling_Down. Used by the Indexer to schedule a retry after `AIKeysBusyError`.
 */
export function soonestCooldownMs(): number | null {
  const now = Date.now();
  let soonest: number | null = null;
  for (const [keyId, until] of cooldownUntil) {
    if (until <= now) {
      cooldownUntil.delete(keyId);
      continue;
    }
    const wait = until - now;
    if (soonest === null || wait < soonest) soonest = wait;
  }
  return soonest;
}

/** Drop any in-memory cooldown for the key (e.g. after a successful re-check). */
export function clearCooldown(keyId: string): void {
  cooldownUntil.delete(keyId);
}

function loadActiveKeys(): Promise<CandidateKey[]> {
  return prisma.geminiPoolKey.findMany({
    where: { status: 'active' },
    select: { id: true, encryptedKey: true, createdAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

/** True when at least one Active key exists and is not Cooling_Down. */
export async function hasSelectableKey(): Promise<boolean> {
  const keys = await prisma.geminiPoolKey.findMany({
    where: { status: 'active' },
    select: { id: true },
  });
  const now = Date.now();
  return keys.some((k) => !isCoolingDown(k.id, now));
}

/** Index of the first key strictly after the cursor in `(createdAt, id)` order. */
function startIndex(keys: CandidateKey[]): number {
  if (lastSelectedKeyId === null || lastSelectedCreatedAtMs === null) return 0;
  const cursorId = lastSelectedKeyId;
  const cursorMs = lastSelectedCreatedAtMs;

  const exact = keys.findIndex((k) => k.id === cursorId);
  if (exact !== -1) return (exact + 1) % keys.length;

  // Cursor key is gone: resume at the first key that sorts after it.
  const after = keys.findIndex((k) => {
    const ms = k.createdAt.getTime();
    return ms > cursorMs || (ms === cursorMs && k.id > cursorId);
  });
  return after === -1 ? 0 : after;
}

/**
 * Pick the next key after the cursor, cyclically, that is neither already
 * tried in this call nor Cooling_Down. Moves the cursor synchronously, so
 * concurrent calls advance it independently (6.1, 6.9).
 */
function pickKey(keys: CandidateKey[], tried: Set<string>): CandidateKey | null {
  const now = Date.now();
  const start = startIndex(keys);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[(start + i) % keys.length];
    if (tried.has(key.id) || isCoolingDown(key.id, now)) continue;
    lastSelectedKeyId = key.id;
    lastSelectedCreatedAtMs = key.createdAt.getTime();
    return key;
  }
  return null;
}

/** Fire-and-forget DB write; failures are logged by category only. */
function backgroundWrite(write: Promise<unknown>, what: string): void {
  write.catch(() => {
    console.warn(`[keyRotation] failed to record ${what} for a pool key`);
  });
}

function recordError(keyId: string, category: GeminiErrorCategory): void {
  backgroundWrite(
    prisma.geminiPoolKey.updateMany({
      where: { id: keyId },
      data: { lastErrorCategory: category, lastErrorAt: new Date() },
    }),
    category,
  );
}

async function markInvalid(keyId: string): Promise<void> {
  // Awaited so the next call's candidate load already excludes this key.
  try {
    await prisma.geminiPoolKey.updateMany({
      where: { id: keyId, status: 'active' },
      data: { status: 'invalid', lastErrorCategory: 'key_rejected', lastErrorAt: new Date() },
    });
  } catch {
    console.warn('[keyRotation] failed to record key_rejected for a pool key');
  }
}

/** Marker for a stored key that cannot be decrypted (e.g. ENCRYPTION_KEY rotated). */
class UndecryptableKeyError extends Error {}

/** Decrypt the key and run `call` with it. The plaintext never leaves this frame. */
async function tryKey<T>(key: CandidateKey, call: (apiKey: string) => Promise<T>): Promise<T> {
  let apiKey: string;
  try {
    apiKey = decrypt(key.encryptedKey);
  } catch {
    throw new UndecryptableKeyError();
  }
  const unregister = registerSecret(apiKey);
  try {
    return await call(apiKey);
  } finally {
    unregister();
  }
}

/**
 * Run `call` with a pool key, failing over between keys per the module doc.
 *
 * Throws:
 * - `AINotConfiguredError` when the pool has no Active key (no request is
 *   sent, 6.6), or when every loaded key turned out rejected or undecryptable during
 *   this call.
 * - `AIKeysBusyError` when every remaining Active key is Cooling_Down (6.5).
 * - the last `GeminiError` when failover is exhausted, or immediately for
 *   `unexpected_response` and any non-Gemini error.
 *
 * `usedBy` is who the call runs on behalf of, recorded on the key on success:
 * a `{ id }` user, a `'guest'` (unauthenticated caller), or `'system'` (a
 * background job such as the Indexer). Defaults to `'guest'`.
 */
export async function withPoolKey<T>(
  call: (apiKey: string) => Promise<T>,
  usedBy: KeyUser = 'guest',
): Promise<T> {
  const keys = await loadActiveKeys();
  if (keys.length === 0) {
    throw new AINotConfiguredError();
  }

  const tried = new Set<string>();
  const unusable = new Set<string>();
  let transientRetryUsed = false;
  let lastError: unknown;

  for (;;) {
    const key = pickKey(keys, tried);
    if (!key) {
      const now = Date.now();
      const remaining = keys.filter((k) => !unusable.has(k.id));
      if (remaining.length === 0) {
        throw new AINotConfiguredError();
      }
      if (remaining.every((k) => isCoolingDown(k.id, now))) {
        throw new AIKeysBusyError();
      }
      throw lastError;
    }
    tried.add(key.id);

    try {
      const result = await tryKey(key, call);
      backgroundWrite(
        prisma.geminiPoolKey.updateMany({
          where: { id: key.id },
          data: { lastUsedAt: new Date(), ...lastUsedColumns(usedBy) },
        }),
        'lastUsedAt',
      );
      return result;
    } catch (err) {
      if (err instanceof UndecryptableKeyError) {
        // Affects only this key: skip it without sending a request.
        console.warn('[keyRotation] a pool key could not be decrypted; skipping it');
        unusable.add(key.id);
        continue;
      }
      if (!(err instanceof GeminiError)) {
        // Not a Gemini outcome (e.g. a bug in `call`): don't mask it.
        throw err;
      }

      lastError = err;
      switch (err.category) {
        case 'rate_limited': {
          const wait =
            err.retryAfterMs !== undefined && err.retryAfterMs > 0
              ? err.retryAfterMs
              : DEFAULT_COOLDOWN_MS;
          cooldownUntil.set(key.id, Date.now() + wait);
          recordError(key.id, 'rate_limited');
          continue;
        }
        case 'key_rejected':
          unusable.add(key.id);
          cooldownUntil.delete(key.id);
          await markInvalid(key.id);
          continue;
        case 'upstream_unavailable':
        case 'network':
          recordError(key.id, err.category);
          if (!transientRetryUsed) {
            transientRetryUsed = true;
            continue;
          }
          throw err;
        case 'unexpected_response':
        default:
          throw err;
      }
    }
  }
}
