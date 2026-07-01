import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { verifyToken } from '../../services/authService.js';
import { getActiveClients, subscribe } from '../../mcp/clientTracker.js';

/**
 * Admin-only endpoints exposing the live set of MCP clients currently talking
 * to the `/mcp` endpoint. Nothing is persisted — see `mcp/clientTracker.ts`.
 *
 * Two ways to consume it:
 *   - `GET /`        one-shot JSON snapshot (uses the standard Bearer header).
 *   - `GET /stream`  Server-Sent Events feed that pushes the snapshot on every
 *                    change plus a periodic heartbeat. `EventSource` can't set
 *                    an Authorization header, so this route authenticates via a
 *                    `?token=` query param instead.
 */
const router = Router();

// One-shot snapshot for initial load / SSE fallback.
router.get(
  '/',
  authMiddleware,
  requireRole('admin'),
  (_req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({ clients: getActiveClients() });
    } catch (err) {
      next(err);
    }
  },
);

// Live feed. Authenticated via query token because EventSource cannot send
// custom headers.
router.get('/stream', async (req: Request, res: Response) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  if (!token) {
    res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Missing token' },
      status: 401,
    });
    return;
  }

  try {
    const user = await verifyToken(token);
    if (user.role !== 'admin') {
      res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Insufficient permissions' },
        status: 403,
      });
      return;
    }
  } catch {
    res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token' },
      status: 401,
    });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    // Disable proxy buffering (e.g. nginx) so events flush immediately.
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  const send = (): void => {
    res.write(`event: clients\ndata: ${JSON.stringify(getActiveClients())}\n\n`);
  };

  // Push the current state immediately, then on every change.
  send();
  const unsubscribe = subscribe(send);

  // Periodic tick doubles as a keep-alive and re-evaluates the active window so
  // clients that went quiet drop out of the feed even without new traffic.
  const heartbeat = setInterval(send, 10_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  });
});

export default router;
