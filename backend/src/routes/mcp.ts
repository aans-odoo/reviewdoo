import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcpServer } from '../mcp/mcpServer.js';
import { recordMcpActivity } from '../mcp/clientTracker.js';

/**
 * Best-effort source IP for a request. Prefers the first hop in
 * `X-Forwarded-For` (set by proxies / load balancers) and falls back to the
 * raw socket address. Returns null when nothing is available.
 */
function extractIp(req: Request): string | null {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0]!.trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return forwarded[0]!.trim();
  }
  return req.socket.remoteAddress ?? null;
}

/**
 * Extracts the client identity from a JSON-RPC MCP request body. `clientInfo`
 * and `protocolVersion` are only present on `initialize` requests; everything
 * is left null when absent.
 */
function extractRequestInfo(body: unknown): {
  clientName: string | null;
  clientVersion: string | null;
  protocolVersion: string | null;
} {
  const result = {
    clientName: null as string | null,
    clientVersion: null as string | null,
    protocolVersion: null as string | null,
  };

  const msg = (Array.isArray(body) ? body[0] : body) as
    | Record<string, unknown>
    | undefined;
  if (!msg || typeof msg !== 'object') return result;

  const params = msg.params as Record<string, unknown> | undefined;
  if (params && typeof params === 'object') {
    if (typeof params.protocolVersion === 'string') {
      result.protocolVersion = params.protocolVersion;
    }
    const clientInfo = params.clientInfo as
      | Record<string, unknown>
      | undefined;
    if (clientInfo && typeof clientInfo === 'object') {
      if (typeof clientInfo.name === 'string') result.clientName = clientInfo.name;
      if (typeof clientInfo.version === 'string') {
        result.clientVersion = clientInfo.version;
      }
    }
  }

  return result;
}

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
    // Track the client behind this request so the admin feed can show who's
    // connected. Every request is an upsert: `initialize` carries the IDE's
    // clientInfo, other requests just refresh (or minimally recreate) the
    // client. Fire-and-forget — never blocks or fails the MCP request.
    const info = extractRequestInfo(req.body);
    const ipAddress = extractIp(req);
    const userAgent =
      typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;
    const client = recordMcpActivity({
      clientName: info.clientName,
      clientVersion: info.clientVersion,
      protocolVersion: info.protocolVersion,
      ipAddress,
      userAgent,
    });

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    const server = buildMcpServer({
      // Stateless: only `initialize` carries clientInfo, so fall back to the
      // name the tracker remembered for this ip/user-agent.
      clientName: info.clientName ?? client?.clientName ?? null,
      clientVersion: info.clientVersion ?? client?.clientVersion ?? null,
      ipAddress,
      userAgent,
    });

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
