/**
 * Background polling scheduler for the GitHub ingestion pipeline.
 *
 * Periodically walks every tracked Author whose polling is not paused and
 * enqueues a `runPollingCycle(authorId)` job for each one. Jobs are staggered
 * ~200ms apart per author so we don't burst the upstream API at the start of
 * every tick, and each cycle is dispatched through the shared in-process
 * `jobQueue` which serializes work behind a single worker.
 *
 * The first tick fires shortly after `startPollingScheduler()` is called (so
 * freshly-deployed environments don't sit idle for a full interval), after
 * which the scheduler settles into a steady cadence driven by
 * `INGESTION_POLLING_INTERVAL_MIN`. The scheduler is a process-wide singleton:
 * calling `startPollingScheduler` more than once is a no-op, and
 * `stopPollingScheduler` is safe even if the scheduler never started.
 */

import { PrismaClient } from '@prisma/client';
import { getConfig } from '../config/index.js';
import { enqueue } from './jobQueue.js';
import { runPollingCycle } from '../services/pollingService.js';

const prisma = new PrismaClient();

/** Delay before the first tick fires after `startPollingScheduler()`. */
const INITIAL_TICK_DELAY_MS = 5_000;

/** Per-author stagger inside a single tick so we don't burst the API. */
const PER_AUTHOR_STAGGER_MS = 200;

let initialTimeout: NodeJS.Timeout | null = null;
let recurringInterval: NodeJS.Timeout | null = null;
const pendingAuthorTimeouts = new Set<NodeJS.Timeout>();

/**
 * Start the background polling loop. Idempotent - calling this when the
 * scheduler is already running is a no-op. When
 * `INGESTION_POLLING_ENABLED=false`, logs a clear "disabled" message and
 * returns without scheduling anything.
 */
export function startPollingScheduler(): void {
  if (initialTimeout || recurringInterval) {
    return;
  }

  const { pollingEnabled, pollingIntervalMin } = getConfig().ingestion;
  if (!pollingEnabled) {
    console.log(
      '[pollingScheduler] disabled (INGESTION_POLLING_ENABLED=false); not starting',
    );
    return;
  }

  const intervalMs = pollingIntervalMin * 60 * 1000;
  console.log(
    `[pollingScheduler] starting; first tick in ${INITIAL_TICK_DELAY_MS}ms, then every ${pollingIntervalMin}m`,
  );

  initialTimeout = setTimeout(() => {
    initialTimeout = null;
    void tick();
    recurringInterval = setInterval(() => {
      void tick();
    }, intervalMs);
  }, INITIAL_TICK_DELAY_MS);
}

/**
 * Stop the background polling loop. Clears both the initial-delay timeout (if
 * pending) and the recurring interval (if running), as well as any per-author
 * stagger timeouts. Safe to call when the scheduler was never started.
 */
export function stopPollingScheduler(): void {
  if (initialTimeout) {
    clearTimeout(initialTimeout);
    initialTimeout = null;
  }
  if (recurringInterval) {
    clearInterval(recurringInterval);
    recurringInterval = null;
  }
  for (const t of pendingAuthorTimeouts) {
    clearTimeout(t);
  }
  pendingAuthorTimeouts.clear();
}

/**
 * One scheduler tick: enumerate eligible authors and schedule a polling job for
 * each, staggered to avoid bursting the upstream API. Wrapped in try/catch so a
 * transient DB error never crashes the interval loop.
 *
 * Authors are ordered by `lastIngested ASC NULLS FIRST`, which puts
 * never-polled authors at the head of the queue (NULL sorts before any value
 * under ASC) followed by the staleest ones. This gives newly onboarded authors
 * a fast first poll while still catching up on stale ones promptly.
 */
async function tick(): Promise<void> {
  try {
    const authors = await prisma.author.findMany({
      where: { platform: 'github', pollingPaused: false },
      orderBy: { lastIngested: 'asc' },
      select: { id: true, username: true },
    });

    if (authors.length === 0) {
      return;
    }

    console.log(
      `[pollingScheduler] tick: scheduling ${authors.length} author(s)`,
    );

    authors.forEach((author, index) => {
      const delay = index * PER_AUTHOR_STAGGER_MS;
      const handle: NodeJS.Timeout = setTimeout(() => {
        pendingAuthorTimeouts.delete(handle);
        enqueue(async () => {
          try {
            await runPollingCycle(author.id);
          } catch (err) {
            console.error(
              `[pollingScheduler] runPollingCycle(${author.username}) failed:`,
              err,
            );
          }
        });
      }, delay);
      pendingAuthorTimeouts.add(handle);
    });
  } catch (err) {
    console.error('[pollingScheduler] tick failed:', err);
  }
}
