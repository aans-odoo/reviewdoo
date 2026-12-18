import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { getMcpUrl } from "@/lib/mcpConnection";

/** Quiet pill used for secondary actions around the MCP setup. */
export const PILL =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-border bg-white/[0.03] px-3.5 text-[13px] text-theme-text-muted transition-colors hover:bg-white/[0.07] hover:text-theme-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button type="button" className={PILL} onClick={handleCopy}>
      {copied ? <Check className="h-3.5 w-3.5 text-theme-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** Inset well holding something to copy. */
export function CopyWell({ value, label, children }: { value: string; label: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-theme-body/70">
      <div className="flex items-center justify-between gap-3 py-2 pl-4 pr-2">
        <span className="text-xs text-theme-text-dim">{label}</span>
        <CopyButton value={value} />
      </div>
      {children}
    </div>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-5 py-3 sm:block sm:py-4">
      <dt className="text-xs text-theme-text-dim">{label}</dt>
      <dd className="text-sm text-theme-text sm:mt-1">{children}</dd>
    </div>
  );
}

const TARGETS = [
  { id: "claude", label: "Claude Code" },
  { id: "agent", label: "Other agents" },
] as const;

/**
 * One-step MCP setup: a `claude mcp add` command, or a prompt for any other agent.
 * `framed` draws its own card with a stats row; unframed, it sits inside a parent card.
 */
export function McpQuickSetup({ mcpUrl = getMcpUrl(), framed = true }: { mcpUrl?: string; framed?: boolean }) {
  const [target, setTarget] = useState<(typeof TARGETS)[number]["id"]>("claude");

  const claudeCommand = `claude mcp add --transport http --scope user reviewdoo ${mcpUrl}`;
  const agentPrompt = `Add the Reviewdoo MCP server to my user-level MCP configuration: name "reviewdoo", transport Streamable HTTP, URL ${mcpUrl}, no authentication. Then check that its tools (init, get_review_checklists, odoo_fetch_task) are listed.`;

  const tabs = (
    <div role="tablist" aria-label="Where to set it up" className="flex gap-1">
      {TARGETS.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={target === id}
          onClick={() => setTarget(id)}
          className={`h-8 rounded-full border px-3.5 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            target === id
              ? "border-border-light bg-white/[0.08] text-theme-text"
              : "border-transparent text-theme-text-muted hover:text-theme-text"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );

  const panel = (
    <div role="tabpanel" className={framed ? "p-5" : ""}>
      {target === "claude" ? (
        <CopyWell value={claudeCommand} label="Terminal">
          <pre className="whitespace-pre-wrap break-words px-4 pb-4 pt-1 font-mono text-sm leading-7 text-theme-text">
            <span className="select-none text-theme-text-dim">$ </span>
            claude mcp add <span className="text-theme-text-dim">--transport</span>{" "}
            <span className="text-theme-text-muted">http</span> <span className="text-theme-text-dim">--scope</span>{" "}
            <span className="text-theme-text-muted">user</span> reviewdoo{" "}
            <span className="hidden text-theme-text-dim sm:inline">{"\\\n  "}</span>
            <span className="block break-all sm:inline">{mcpUrl}</span>
          </pre>
        </CopyWell>
      ) : (
        <CopyWell value={agentPrompt} label="Paste into your agent's chat">
          <p className="px-4 pb-4 pt-1 text-sm leading-7 text-theme-text-muted">
            Add the Reviewdoo MCP server to my user-level MCP configuration: name &quot;reviewdoo&quot;, transport Streamable HTTP, URL{" "}
            <span className="break-all font-mono text-theme-text sm:whitespace-nowrap sm:break-normal">{mcpUrl}</span>, no authentication. Then
            check that its tools (init, get_review_checklists, odoo_fetch_task) are listed.
          </p>
        </CopyWell>
      )}
    </div>
  );

  if (!framed) {
    return (
      <div className="space-y-3">
        {tabs}
        {panel}
      </div>
    );
  }

  return (
    <section className="rounded-xl border border-border bg-theme-bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5">
        <h3 className="text-[15px] text-theme-text">Quick setup</h3>
        {tabs}
      </div>
      {panel}
      <dl className="divide-y divide-border border-t border-border sm:grid sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <Stat label="Transport">Streamable HTTP</Stat>
        <Stat label="Authentication">None</Stat>
        <Stat label="Before each PR">
          {/* span, not code: globals.css forces padding on every <code> */}
          <span className="font-mono text-[13px]">@reviewdoo init</span>
        </Stat>
      </dl>
    </section>
  );
}
