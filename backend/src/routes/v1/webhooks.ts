/**
 * Webhook_Handler
 *
 * The full webhook handler is explicitly out of scope for v1: that is dormant
 * unless the operator has GitHub repo-admin access AND has set
 * `WEBHOOK_SECRET`. The Polling_Fetcher covers all ongoing ingestion in the v1
 * deployment.
 *
 * This stub clears the build (the previous implementation depended on the
 * now-removed `processComment` export and the legacy `RawCommentInput` shape)
 * without doing destructive work:
 *
 *   - When `WEBHOOK_SECRET` is unset → HTTP 503 `webhook_not_configured`.
 *     Matches the response which will eventually formalize and signals to
 *     GitHub that the endpoint is intentionally inactive.
 *   - When `WEBHOOK_SECRET` is set but the full handler isn't wired yet
 *     → HTTP 503 `webhook_handler_not_implemented`. The operator gets a clear,
 *     retryable error rather than a silent ack of work that will never run.
 *
 * Later this will be replaced with the full adapter-backed implementation when
 * (and only when) the operator gains repo-admin access and chooses
 * lower-latency ingestion. The route mount in `routes/index.ts` is preserved so
 * that switchover is a single-file change.
 */

import { Router } from 'express';
import type { Request, Response } from 'express';

const router = Router();

const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET ?? '';

router.post('/github', (_req: Request, res: Response) => {
  if (!WEBHOOK_SECRET) {
    res.status(503).json({
      received: false,
      reason: 'webhook_not_configured',
      detail:
        'WEBHOOK_SECRET is not set. The optional webhook handler is dormant; ongoing ingestion is handled by the Polling_Fetcher.',
    });
    return;
  }

  res.status(503).json({
    received: false,
    reason: 'webhook_handler_not_implemented',
    detail:
      'The webhook handler is part of an optional task (Task 22) and has not been wired yet. Use the Polling_Fetcher for ongoing ingestion or implement Task 22 to enable webhooks.',
  });
});

export default router;
