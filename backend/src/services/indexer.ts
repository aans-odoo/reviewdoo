/**
 * Background Indexer (Req 9).
 *
 * Generates a Current_Embedding for every Review_Checklist whose embedding is
 * missing or stale (no row, `model` NULL, or `model !== EMBEDDING_MODEL`).
 * There is no queue table: a missing or stale row *is* the work item, so a
 * restart loses nothing and the next run picks it up.
 *
 * Single flight (9.2): at most one run is active. `requestRun` during a run
 * sets `rerunRequested`, and the loop performs exactly one follow-up run after
 * the current one ends, however many triggers arrived.
 *
 * Stop conditions:
 * - no Active key at start, or `AINotConfiguredError` mid-run → stop, leave the
 *   rest untouched (9.5), `stopReason: 'no_active_key'`.
 * - `AIKeysBusyError` → stop, schedule one `requestRun('retry')` after the
 *   soonest cooldown (clamped 5 s–5 min), `stopReason: 'keys_busy'`.
 * - any other per-item error → `failed++`, continue; the item stays missing or
 *   stale for the next run (9.4).
 *
 * Logs carry only error categories and counts: never checklist text or keys.
 */

import { PrismaClient } from '@prisma/client';
import { EMBEDDING_MODEL } from '../config/embedding.js';
import { GeminiError } from '../providers/geminiClient.js';
import { soonestCooldownMs } from '../providers/keyRotation.js';
import { embedDocument, writeChecklistEmbedding } from './embeddingService.js';
import { AIKeysBusyError, AINotConfiguredError, AppError, InvalidVectorError } from '../utils/errors.js';
import type { IndexerStatus } from '../types/api.js';

const prisma = new PrismaClient();

export type IndexerRunReason =
  | 'startup'
  | 'checklist-saved'
  | 'key-added'
  | 'key-rechecked'
  | 'admin'
  | 'retry';

type StopReason = NonNullable<IndexerStatus['lastRun']>['stopReason'];

const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;

let running = false;
let rerunRequested = false;
let lastRun: IndexerStatus['lastRun'] = null;
let retryTimer: NodeJS.Timeout | null = null;

/**
 * Ask for an Indexer run. Never throws and never blocks the caller: the run
 * starts in the background, or a single follow-up run is scheduled if one is
 * already in progress.
 */
export function requestRun(_reason: IndexerRunReason): void {
  if (running) {
    rerunRequested = true;
    return;
  }
  running = true;
  void loop();
}

/** Indexer progress for the Admin Indexing_Panel (9.7). */
export async function getStatus(): Promise<IndexerStatus> {
  const [indexed, total] = await Promise.all([
    prisma.reviewChecklistEmbedding.count({ where: { model: EMBEDDING_MODEL } }),
    prisma.reviewChecklist.count(),
  ]);
  return { indexed, total, running, lastRun };
}

async function loop(): Promise<void> {
  try {
    do {
      rerunRequested = false;
      try {
        await runOnce();
      } catch (err) {
        // Unexpected failure outside per-item handling (e.g. the candidate query).
        console.error(`[indexer] run failed: ${errorCategory(err)}`);
      }
    } while (rerunRequested);
  } finally {
    running = false;
  }
}

async function runOnce(): Promise<void> {
  let failed = 0;

  const finish = (stopReason: StopReason): void => {
    lastRun = { endedAt: new Date().toISOString(), failed, stopReason };
  };

  // 9.5: no Active key → stop before touching anything.
  const activeKeys = await prisma.geminiPoolKey.count({ where: { status: 'active' } });
  if (activeKeys === 0) {
    finish('no_active_key');
    return;
  }

  // 9.3, 9.6: missing or stale embeddings, oldest checklists first.
  const candidates = await prisma.$queryRaw<{ id: string }[]>`
    SELECT rc.id
    FROM "ReviewChecklist" rc
    LEFT JOIN "ReviewChecklistEmbedding" e ON e."reviewChecklistId" = rc.id
    WHERE e.id IS NULL OR e.model IS DISTINCT FROM ${EMBEDDING_MODEL}
    ORDER BY rc."createdAt", rc.id`;

  for (const { id } of candidates) {
    // Re-read: the item may have been deleted or indexed since the candidate query (9.3, 9.9).
    const item = await prisma.reviewChecklist.findUnique({
      where: { id },
      select: { description: true, embedding: { select: { model: true } } },
    });
    if (!item || item.embedding?.model === EMBEDDING_MODEL) continue;

    try {
      const vector = await embedDocument(item.description, 'system');
      // Guarded write: dropped (false) if the description changed meanwhile;
      // that edit has already queued its own run.
      await writeChecklistEmbedding(prisma, id, vector, EMBEDDING_MODEL, item.description);
    } catch (err) {
      if (err instanceof AINotConfiguredError) {
        finish('no_active_key');
        return;
      }
      if (err instanceof AIKeysBusyError) {
        finish('keys_busy');
        scheduleRetry();
        return;
      }
      failed++;
      console.warn(`[indexer] item failed: ${errorCategory(err)}`);
    }
  }

  finish('completed');
}

/** One pending retry at most, after the soonest cooldown ends (clamped 5 s–5 min). */
function scheduleRetry(): void {
  if (retryTimer) return;
  const wait = Math.min(RETRY_MAX_MS, Math.max(RETRY_MIN_MS, soonestCooldownMs() ?? RETRY_MIN_MS));
  retryTimer = setTimeout(() => {
    retryTimer = null;
    requestRun('retry');
  }, wait);
  retryTimer.unref();
}

/** A log-safe label for an error: category or code only, never its message. */
function errorCategory(err: unknown): string {
  if (err instanceof GeminiError) return err.category;
  if (err instanceof InvalidVectorError) return 'unexpected_response';
  if (err instanceof AppError) return err.code;
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code)) return code;
    const name = (err as { constructor?: { name?: unknown } }).constructor?.name;
    if (typeof name === 'string' && name) return name;
  }
  return 'unknown';
}
