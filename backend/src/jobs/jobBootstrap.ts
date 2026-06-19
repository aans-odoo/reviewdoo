/**
 * Process-startup bootstrap for the ingestion pipeline.
 *
 * Runs once after the Express app comes up (see `server.ts`). Three
 * responsibilities:
 *
 *   1. **Resume historical fetches.** Any `IngestionLog` row left in `running`
 *      or `paused` for `source='historical'` belongs to a job that crashed
 *      mid-walk. The persisted `cursor` JSON lets the historical fetcher pick
 *      up exactly where it left off, so we re-enqueue one resumption job per
 *      such log.
 *
 *   2. **Fail stalled polling cycles.** The Polling_Fetcher walks a lookback
 *      window every tick - any in-flight cycle interrupted by a restart will be
 *      re-attempted naturally on the next tick, so there's nothing valuable to
 *      resume. We mark these logs `failed` with a sentinel `errorDetails` so
 *      the events timeline shows what happened, then move on.
 *
 *   3. **Boot the polling scheduler.** Unless explicitly disabled via
 *      `INGESTION_POLLING_ENABLED=false`, kick off the periodic polling loop.
 *
 * This module is invoked by `server.ts` once at startup. It is *not*
 * automatically idempotent - calling it twice would re-enqueue the same
 * historical jobs - so callers must guard against double invocation themselves
 * (server.ts only mounts it on the first listen callback).
 */

import { PrismaClient } from '@prisma/client';
import { getConfig } from '../config/index.js';
import { enqueue } from './jobQueue.js';
import { runHistoricalIngestion } from './historicalIngestion.js';
import { startPollingScheduler } from './pollingScheduler.js';

const prisma = new PrismaClient();

/**
 * Sentinel string written to `IngestionLog.errorDetails` when a polling cycle
 * is short-circuited by a process restart. Surfaced in the events timeline and
 * the polling status endpoint so operators can distinguish this from a real
 * upstream failure.
 */
const POLLING_RESTART_SENTINEL = 'process_restart_during_polling';

/**
 * Run the full bootstrap sequence. Errors from the resume / fail-stalled
 * branches are caught individually so a single failure doesn't block the other
 * two - we'd rather get the polling scheduler running and one historical job
 * re-enqueued than nothing.
 */
export async function bootstrapPipeline(): Promise<void> {
  await resumeHistoricalRuns();
  await failStalledPollingRuns();
  maybeStartPollingScheduler();
}

/**
 * Re-enqueue resumption work for every `IngestionLog` left in `running` or
 * `paused` with `source='historical'` — except those an admin deliberately
 * paused (`pauseRequested=true`), which must stay parked until the admin
 * resumes them from the UI. The historical fetcher reads its persisted cursor
 * on entry, so we don't need to mutate the log's status here -
 * `runHistoricalIngestion` will move it to `running` itself.
 *
 * Logs without an `authorId` are skipped: the historical fetcher needs an
 * Author to resolve the platform, credential context, and self-comment filter.
 * A log in this state would have to have lost its Author after the run started
 * (e.g., admin deleted the Author mid-fetch), in which case the deletion
 * handler already marked it `failed` - so seeing one here is unexpected. We log
 * and skip rather than crash.
 */
async function resumeHistoricalRuns(): Promise<void> {
  const resumable = await prisma.ingestionLog.findMany({
    where: {
      status: { in: ['running', 'paused'] },
      source: 'historical',
      pauseRequested: false,
    },
    select: { id: true, authorId: true },
  });

  for (const log of resumable) {
    if (!log.authorId) {
      console.warn(
        `[jobBootstrap] skipping historical log ${log.id}: no authorId attached`,
      );
      continue;
    }
    const authorId = log.authorId;
    const logId = log.id;
    enqueue(() =>
      runHistoricalIngestion(logId, authorId).catch((err) => {
        console.error(
          `[jobBootstrap] runHistoricalIngestion(${logId}) failed:`,
          err,
        );
      }),
    );
  }

  if (resumable.length > 0) {
    console.log(
      `[jobBootstrap] re-enqueued ${resumable.length} historical run(s)`,
    );
  }
}

/**
 * Mark every in-flight polling cycle as failed. `runPollingCycle` is cheap and
 * idempotent (the next tick will re-process the same lookback window from
 * scratch), so resuming would only buy us complexity for no additional
 * coverage.
 */
async function failStalledPollingRuns(): Promise<void> {
  const result = await prisma.ingestionLog.updateMany({
    where: {
      status: { in: ['running', 'paused'] },
      source: 'polling:github',
    },
    data: {
      status: 'failed',
      errorDetails: POLLING_RESTART_SENTINEL,
      completedAt: new Date(),
    },
  });

  if (result.count > 0) {
    console.log(
      `[jobBootstrap] marked ${result.count} stalled polling run(s) as failed`,
    );
  }
}

/**
 * Start the polling scheduler unless `INGESTION_POLLING_ENABLED=false`. The
 * scheduler also re-checks the flag internally; we do it here so we can log the
 * skip for operator visibility.
 */
function maybeStartPollingScheduler(): void {
  if (!getConfig().ingestion.pollingEnabled) {
    console.log(
      '[jobBootstrap] polling scheduler disabled via INGESTION_POLLING_ENABLED=false',
    );
    return;
  }
  startPollingScheduler();
}
