import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';

/**
 * In-memory registry of MCP clients that have connected to the `/mcp`
 * endpoint. A "connection" is defined as an `initialize` JSON-RPC request —
 * the MCP handshake. Since the endpoint is stateless HTTP (no persistent
 * socket), a client is considered "connected" if it sent an `initialize`
 * within the last {@link ACTIVE_WINDOW_MS}.
 *
 * The endpoint is unauthenticated, so there is no user identity. We show:
 *   - IDE name & version (from `clientInfo` in the `initialize` params)
 *   - Protocol version
 *   - Source IP
 *   - User-Agent header
 *   - When they connected (first seen) and last activity
 */

export interface McpClientRecord {
  clientKey: string;
  clientName: string | null;
  clientVersion: string | null;
  protocolVersion: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  connectedAt: string;
  lastSeenAt: string;
}

export interface RecordMcpConnectionInput {
  clientName?: string | null;
  clientVersion?: string | null;
  protocolVersion?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** How long since the last activity before a client drops off the feed. */
export const ACTIVE_WINDOW_MS = 5 * 60_000; // 5 minutes

const clients = new Map<string, McpClientRecord>();
const emitter = new EventEmitter();
emitter.setMaxListeners(0);

function computeClientKey(
  ipAddress: string | null,
  userAgent: string | null,
): string {
  return crypto
    .createHash('sha256')
    .update(`${ipAddress ?? ''}|${userAgent ?? ''}`)
    .digest('hex');
}

/**
 * Records a client connection (called only when we see an `initialize`
 * request). If the same client reconnects, we update `lastSeenAt` but
 * preserve the original `connectedAt`.
 */
export function recordMcpConnection(input: RecordMcpConnectionInput): void {
  try {
    const ipAddress = input.ipAddress ?? null;
    const userAgent = input.userAgent ?? null;
    const clientKey = computeClientKey(ipAddress, userAgent);
    const now = new Date().toISOString();

    const existing = clients.get(clientKey);
    if (existing) {
      existing.lastSeenAt = now;
      // Update identity in case it changed (unlikely but defensive)
      if (input.clientName) existing.clientName = input.clientName;
      if (input.clientVersion) existing.clientVersion = input.clientVersion;
      if (input.protocolVersion) existing.protocolVersion = input.protocolVersion;
      existing.ipAddress = ipAddress;
      existing.userAgent = userAgent;
    } else {
      clients.set(clientKey, {
        clientKey,
        clientName: input.clientName ?? null,
        clientVersion: input.clientVersion ?? null,
        protocolVersion: input.protocolVersion ?? null,
        ipAddress,
        userAgent,
        connectedAt: now,
        lastSeenAt: now,
      });
    }

    emitter.emit('change');
  } catch {
    // Tracking is observational — never disrupt the MCP request.
  }
}

/**
 * Called on any MCP request other than `initialize` (tool calls, pings, tool
 * listing, ...) to keep a connected client's `lastSeenAt` fresh. Keyed on
 * IP + User-Agent — the same identity used for `initialize` — so follow-up
 * requests, which don't carry `clientInfo`, still match the original record.
 *
 * If we've never seen an `initialize` from this client, it's a no-op: we only
 * surface clients that properly handshake.
 */
export function touchClient(
  ipAddress: string | null,
  userAgent: string | null,
): void {
  try {
    const clientKey = computeClientKey(ipAddress, userAgent);
    const existing = clients.get(clientKey);
    if (existing) {
      existing.lastSeenAt = new Date().toISOString();
      emitter.emit('change');
    }
  } catch {
    // no-op
  }
}

/**
 * Returns currently connected clients (seen within {@link ACTIVE_WINDOW_MS}),
 * most recently connected first. Prunes stale entries.
 */
export function getActiveClients(): McpClientRecord[] {
  const cutoff = Date.now() - ACTIVE_WINDOW_MS;
  const active: McpClientRecord[] = [];

  for (const [key, record] of clients) {
    if (new Date(record.lastSeenAt).getTime() >= cutoff) {
      active.push(record);
    } else {
      clients.delete(key);
    }
  }

  active.sort(
    (a, b) =>
      new Date(b.connectedAt).getTime() - new Date(a.connectedAt).getTime(),
  );
  return active;
}

/**
 * Subscribes to registry changes. Returns an unsubscribe function.
 */
export function subscribe(listener: () => void): () => void {
  emitter.on('change', listener);
  return () => {
    emitter.off('change', listener);
  };
}

/** Test-only helper to reset in-memory state. */
export function __resetClientTracker(): void {
  clients.clear();
  emitter.removeAllListeners('change');
}
