/**
 * Failover AI provider.
 *
 * Wraps an ordered pool of real `AIProvider`s (each backed by a distinct
 * `AIModelConfig` / API key) and presents the same `AIProvider` interface, so
 * it drops into the ingestion pipeline, gate, and edit handler with no caller
 * changes.
 *
 * Behaviour on each call (`classifyComment` / `extractInsight` /
 * `generateEmbedding`):
 *   1. Try pool members in order, skipping any currently in cooldown.
 *   2. On `AIRateLimitError` (HTTP 429), put that member in cooldown and move
 *      to the next member. This is the core win: a quota-exhausted key is
 *      transparently bypassed in favour of another key/provider.
 *   3. On any other error (bad JSON, schema mismatch, 5xx) — fail fast. Those
 *      are real bugs, not quota problems, and retrying a different key would
 *      just mask them.
 *   4. If every member is rate limited: when the soonest cooldown is short
 *      (a per-minute quota window), sleep once and retry; otherwise (a daily
 *      cap or unknown reset) throw `AIRateLimitError` so the comment fails
 *      cleanly and is re-attempted on the next run (writes are idempotent on
 *      `(externalCommentId, commentKind)`, so nothing is lost).
 *
 * Cooldown state is module-level (keyed by config id) so it is shared across
 * the short-lived `FailoverProvider` instances the pipeline builds per comment
 * — once a key 429s, the rest of the run stops hammering it until it recovers.
 */

import type { AIProvider, ClassifyCommentResult } from './aiProvider.js';
import type { ExtractedInsight } from '../types/domain.js';
import { AIRateLimitError } from '../utils/errors.js';

/** Cooldown applied when a 429 carries no parseable retry hint. */
const DEFAULT_COOLDOWN_MS = 60_000;

/**
 * Upper bound on how long a single call will sleep-and-retry when the *whole*
 * pool is rate limited. A soonest-reset within this window is treated as a
 * transient per-minute spike worth waiting out; anything longer (or the
 * unknown-hint default above) is treated as a daily cap and fails fast.
 */
const MAX_WAIT_MS = 15_000;

/** Slack added to a computed sleep to absorb clock skew on the reset boundary. */
const WAIT_SLACK_MS = 1_000;

export interface FailoverMember {
  /** `AIModelConfig.id` — the cooldown registry key. */
  configId: string;
  /** Human-friendly label for logs, e.g. `gemini:gemini-2.5-flash`. */
  label: string;
  provider: AIProvider;
}

/** configId → epoch ms until which the member is considered rate limited. */
const cooldownUntil = new Map<string, number>();

function isCoolingDown(configId: string, now: number): boolean {
  const until = cooldownUntil.get(configId);
  return until !== undefined && until > now;
}

function setCooldown(member: FailoverMember, retryAfterMs: number | undefined): void {
  const wait = retryAfterMs && retryAfterMs > 0 ? retryAfterMs : DEFAULT_COOLDOWN_MS;
  cooldownUntil.set(member.configId, Date.now() + wait);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Exposed for tests so cooldown state doesn't leak between cases. */
export function _resetFailoverCooldownsForTesting(): void {
  cooldownUntil.clear();
}

export class FailoverProvider implements AIProvider {
  private readonly members: FailoverMember[];

  constructor(members: FailoverMember[]) {
    if (members.length === 0) {
      throw new Error('FailoverProvider requires at least one member');
    }
    this.members = members;
  }

  generateEmbedding(text: string): Promise<number[]> {
    return this.run('generateEmbedding', (p) => p.generateEmbedding(text));
  }

  extractInsight(comment: string): Promise<ExtractedInsight> {
    return this.run('extractInsight', (p) => p.extractInsight(comment));
  }

  classifyComment(prompt: string): Promise<ClassifyCommentResult> {
    return this.run('classifyComment', (p) => p.classifyComment(prompt));
  }

  /**
   * Run `call` against the pool with failover. `op` is only used for log
   * context. See the module docstring for the full decision tree.
   */
  private async run<T>(
    op: string,
    call: (provider: AIProvider) => Promise<T>,
  ): Promise<T> {
    let hasWaited = false;

    // At most two passes: the initial attempt across all live members, then —
    // if everything was rate limited and the soonest reset is near — one more
    // pass after a short sleep.
    for (;;) {
      let soonestReset: number | undefined;
      let lastRateLimit: AIRateLimitError | undefined;

      for (const member of this.members) {
        const now = Date.now();
        if (isCoolingDown(member.configId, now)) {
          const until = cooldownUntil.get(member.configId)!;
          soonestReset = soonestReset === undefined ? until : Math.min(soonestReset, until);
          continue;
        }

        try {
          return await call(member.provider);
        } catch (err) {
          if (err instanceof AIRateLimitError) {
            setCooldown(member, err.retryAfterMs);
            lastRateLimit = err;
            const until = cooldownUntil.get(member.configId)!;
            soonestReset = soonestReset === undefined ? until : Math.min(soonestReset, until);
            if (this.members.length > 1) {
              console.warn(
                `[failoverProvider] ${op}: ${member.label} rate limited, trying next provider`,
              );
            }
            continue;
          }
          // Non-rate-limit error: real failure, don't mask it behind another key.
          throw err;
        }
      }

      // Every member is rate limited. Decide between a short wait-and-retry and
      // failing fast.
      const now = Date.now();
      const waitMs = soonestReset !== undefined ? soonestReset - now : DEFAULT_COOLDOWN_MS;

      if (!hasWaited && waitMs > 0 && waitMs <= MAX_WAIT_MS) {
        console.warn(
          `[failoverProvider] ${op}: all ${this.members.length} provider(s) rate limited; ` +
            `waiting ${Math.ceil(waitMs / 1000)}s for soonest reset`,
        );
        await sleep(waitMs + WAIT_SLACK_MS);
        hasWaited = true;
        continue;
      }

      throw new AIRateLimitError(
        `All ${this.members.length} ingestion AI provider(s) are rate limited`,
        waitMs > 0 ? waitMs : undefined,
        { cause: lastRateLimit?.message },
      );
    }
  }
}
