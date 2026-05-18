import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcpServer } from '../mcp/mcpServer.js';

/**
 * Express router mounted at `/mcp` (see `server.ts`). Exposes the Reviewdoo
 * MCP server over the SDK's Streamable HTTP transport in **stateless mode**.
 *
 * Stateless mode means:
 *   - No `sessionIdGenerator` is supplied to the transport.
 *   - A fresh `StreamableHTTPServerTransport` and `McpServer` pair is built
 *     for every incoming request and disposed when the response closes.
 *
 * This endpoint is intentionally unauthenticated. Access control for `/mcp`
 * is a deployment concern (network-level firewall, VPN, etc.), not an
 * application concern, so no auth middleware is attached.
 */
const router = Router();

// No auth middleware — the endpoint is open by design.

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    const server = buildMcpServer();

    // Tear down per-request transport + server when the HTTP response closes,
    // so we don't leak handles between requests in stateless mode. Errors
    // during teardown are swallowed because there's nothing actionable left
    // to report once the client has disconnected.
    res.on('close', () => {
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    // The SDK writes its own JSON-RPC error response when something goes
    // wrong mid-handling, in which case the headers are already sent and
    // calling `next(err)` would trigger Express's "headers already sent"
    // warning. Only forward to the global error handler when nothing has
    // been written yet.
    if (!res.headersSent) {
      next(err);
    }
  }
});

// Any non-POST method (GET, PUT, DELETE, PATCH, ...) falls through to here.
// The MCP Streamable HTTP transport in stateless mode only uses POST, so
// reject everything else with 405.
router.all('/', (_req: Request, res: Response) => {
  res.status(405).json({
    error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST' },
    status: 405,
  });
});

export default router;
