import { useState } from "react";
import { ChevronRight, Network } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { McpConnectionDetails } from "@/components/shared/McpConnectionDetails";
import { getMcpUrl } from "@/lib/mcpConnection";
import { McpConfigSnippet } from "@/components/shared/McpConfigSnippet";
import { CopyWell, McpQuickSetup, PILL } from "@/components/shared/McpQuickSetup";

type ConnectionStatus =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "success"; toolCount: number }
  | { kind: "error"; message: string };

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: { tools?: unknown[] };
  error?: { code?: number; message?: string };
}

/**
 * Parses the body of a Streamable HTTP MCP response. The SDK answers with
 * `Content-Type: text/event-stream`, so the JSON-RPC payload arrives as a
 * `data: ...` line inside an SSE frame. If the server happens to return plain
 * JSON (some proxies normalize it), we fall back to JSON.parse on the raw text.
 */
function parseMcpResponseBody(body: string): JsonRpcResponse {
  const trimmed = body.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as JsonRpcResponse;
  }
  for (const line of trimmed.split(/\r?\n/)) {
    if (line.startsWith("data:")) {
      const payload = line.slice("data:".length).trim();
      if (payload) {
        return JSON.parse(payload) as JsonRpcResponse;
      }
    }
  }
  throw new Error("Empty or unrecognized MCP response body");
}

export function McpConfigPage() {
  const { isAdmin } = useAuth();
  const mcpUrl = getMcpUrl();

  const stdioSnippet = JSON.stringify(
    { mcpServers: { reviewdoo: { command: "npx", args: ["-y", "mcp-remote", mcpUrl] } } },
    null,
    2,
  );

  const [connection, setConnection] = useState<ConnectionStatus>({ kind: "idle" });

  const handleTestConnection = async () => {
    setConnection({ kind: "testing" });
    try {
      const response = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
      });

      const text = await response.text();

      if (!response.ok) {
        setConnection({
          kind: "error",
          message: `HTTP ${response.status} ${response.statusText}`.trim(),
        });
        return;
      }

      const parsed = parseMcpResponseBody(text);

      if (parsed.error) {
        setConnection({
          kind: "error",
          message: parsed.error.message ?? "Unknown MCP error",
        });
        return;
      }

      const tools = parsed.result?.tools ?? [];
      setConnection({ kind: "success", toolCount: tools.length });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to reach MCP endpoint";
      setConnection({ kind: "error", message });
    }
  };

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h2 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-theme-text">
          <Network className="h-6 w-6" />
          MCP Config
        </h2>
        <p className="mt-1 text-sm text-theme-text-muted">
          Connect your AI IDE once. Your agent then fetches the checklists that match your changes.
        </p>
      </div>

      <McpQuickSetup mcpUrl={mcpUrl} />

      <details className="group rounded-xl border border-border bg-theme-bg-card">
        <summary className="flex cursor-pointer list-none items-center gap-4 rounded-xl px-5 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] text-theme-text">Manual setup</span>
            <span className="mt-0.5 block text-sm text-theme-text-dim">Server URL, per-IDE JSON, stdio fallback</span>
          </span>
          <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-theme-text-dim transition-transform group-open:rotate-90" />
        </summary>
        <div className="min-w-0 space-y-6 border-t border-border p-5">
          <McpConnectionDetails mcpUrl={mcpUrl} />
          <section className="min-w-0 space-y-3">
            <h3 className="text-sm text-theme-text">JSON configuration</h3>
            <p className="text-sm leading-relaxed text-theme-text-muted">If your client uses a JSON configuration file, choose its format below and merge the entry into your existing configuration. Reload the client if needed.</p>
            <McpConfigSnippet mcpUrl={mcpUrl} />
          </section>
          <section className="min-w-0 space-y-3">
            <h3 className="text-sm text-theme-text">Stdio fallback</h3>
            <p className="text-sm leading-relaxed text-theme-text-muted">For clients that only support local stdio servers, use mcp-remote to connect to this URL. This option requires Node.js and npx on your machine.</p>
            <CopyWell value={stdioSnippet} label="JSON · mcp-remote">
              <pre className="overflow-auto whitespace-pre px-4 pb-4 pt-1 font-mono text-sm text-theme-text-muted">{stdioSnippet}</pre>
            </CopyWell>
          </section>
        </div>
      </details>

      {isAdmin && (
        <section className="flex flex-wrap items-center gap-4 rounded-xl border border-border bg-theme-bg-card px-5 py-4" aria-live="polite">
          <div className="min-w-0 flex-1">
            <h3 className="text-[15px] text-theme-text">Server check</h3>
            <p className="mt-0.5 text-sm text-theme-text-dim">
              Sends <code className="font-mono text-xs">tools/list</code> to the MCP endpoint from your browser.
            </p>
          </div>
          {connection.kind === "success" && (
            <span className="flex items-center gap-2 text-sm text-theme-text-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-theme-success" aria-hidden="true" />
              Online · {connection.toolCount} tool{connection.toolCount === 1 ? "" : "s"}
            </span>
          )}
          {connection.kind === "error" && (
            <span className="flex items-center gap-2 text-sm text-theme-text-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-theme-danger" aria-hidden="true" />
              {connection.message}
            </span>
          )}
          <button type="button" className={PILL} onClick={handleTestConnection} disabled={connection.kind === "testing"}>
            {connection.kind === "testing" ? "Checking…" : "Check now"}
          </button>
        </section>
      )}
    </div>
  );
}
