import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';

/**
 * In-memory registry of MCP clients talking to the `/mcp` endpoint. Purely
 * live state — nothing is persisted. If the server restarts the list is lost
 * and rebuilt from real traffic as clients make their next request. This is a
 * deliberate choice: the `/mcp` endpoint is stateless HTTP with no persistent
 * socket, so persisting the list would risk showing clients that have actually
 * disconnected. We prefer losing the list on restart over showing stale data.
 *
 * Every request is an upsert keyed on IP + User-Agent:
 *   - `initialize` supplies the IDE `clientInfo` (name/version) + protocol.
 *   - Any other request (tool call, ping, ...) refreshes an existing client or
 *     creates a minimal one, so clients reappear right after a restart on their
 *     next call.
 *
 * The endpoint is unauthenticated, so there's no user identity — we surface the
 * IDE name/version, protocol version, source IP, and User-Agent.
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

/** A client record plus a computed `connected` flag for the UI. */
export interface McpClientView extends McpClientRecord {
  connected: boolean;
}

export interface RecordMcpActivityInput {
  clientName?: string | null;
  clientVersion?: string | null;
  protocolVersion?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** Recent activity within this window ⇒ the client is shown as "connected". */
export const ACTIVE_WINDOW_MS = 10 * 60_000; // 10 minutes

/** Clients with no activity beyond this are dropped from the registry. */
export const RETENTION_MS = 60 * 60_000; // 1 hour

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
 * Records activity from a client and notifies subscribers. Called on every
 * MCP request. `clientInfo` fields (name/version/protocol) are only present on
 * `initialize`, so we apply them when supplied and otherwise leave the
 * existing values untouched. Never throws — tracking must not disrupt an MCP
 * request. Returns a snapshot of the client record (null if tracking failed).
 */
export function recordMcpActivity(input: RecordMcpActivityInput): McpClientRecord | null {
  try {
    const ipAddress = input.ipAddress ?? null;
    const userAgent = input.userAgent ?? null;
    const clientKey = computeClientKey(ipAddress, userAgent);
    const now = new Date().toISOString();

    const existing = clients.get(clientKey);
    let record: McpClientRecord;
    if (existing) {
      record = existing;
      existing.lastSeenAt = now;
      if (input.clientName) existing.clientName = input.clientName;
      if (input.clientVersion) existing.clientVersion = input.clientVersion;
      if (input.protocolVersion) existing.protocolVersion = input.protocolVersion;
      existing.ipAddress = ipAddress;
      existing.userAgent = userAgent;
    } else {
      record = {
        clientKey,
        clientName: input.clientName ?? null,
        clientVersion: input.clientVersion ?? null,
        protocolVersion: input.protocolVersion ?? null,
        ipAddress,
        userAgent,
        connectedAt: now,
        lastSeenAt: now,
      };
      clients.set(clientKey, record);
    }

    emitter.emit('change');
    return { ...record };
  } catch {
    // Observational — never disrupt the MCP request.
    return null;
  }
}

/**
 * Returns all tracked clients (connected first, then most-recently-seen), each
 * annotated with a `connected` flag. Prunes entries past {@link RETENTION_MS}.
 */
export function getClients(): McpClientView[] {
  const nowMs = Date.now();
  const retentionCutoff = nowMs - RETENTION_MS;
  const activeCutoff = nowMs - ACTIVE_WINDOW_MS;
  const views: McpClientView[] = [];

  for (const [key, record] of clients) {
    const lastSeenMs = new Date(record.lastSeenAt).getTime();
    if (lastSeenMs < retentionCutoff) {
      clients.delete(key);
      continue;
    }
    views.push({ ...record, connected: lastSeenMs >= activeCutoff });
  }

  views.sort((a, b) => {
    if (a.connected !== b.connected) return a.connected ? -1 : 1;
    return new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime();
  });
  return views;
}

/** Subscribes to registry changes. Returns an unsubscribe function. */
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
