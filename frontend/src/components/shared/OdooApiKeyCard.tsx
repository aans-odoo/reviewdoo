import { useEffect, useState, type FormEvent } from "react";
import { Eye, EyeOff, KeyRound, Loader2, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/shared/Alert";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Loading } from "@/components/shared/Loading";
import { MaskedKey } from "@/components/aiKeys/MaskedKey";
import { EncryptedBadge } from "@/components/aiKeys/EncryptedBadge";
import api from "@/lib/api";
import { getApiErrorMessage } from "@/lib/errors";

/** Mirrors `OdooApiKeyStatus` in backend/src/types/api.ts. */
interface OdooApiKeyStatus {
  configured: boolean;
  keyHint: string | null;
}

/** How the key is handled. Keep in sync with backend/src/services/odooApiKeyService.ts. */
const ODOO_KEY_HANDLING_BULLETS = [
  "Checked with one read-only call to Odoo before it is saved.",
  "Encrypted with AES-256-GCM before it is stored.",
  "Never shown again after saving; only the last 4 characters are displayed.",
] as const;

/** Admin card for the Odoo.com API key. The typed key is cleared after saving. */
export function OdooApiKeyCard() {
  const [status, setStatus] = useState<OdooApiKeyStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [reveal, setReveal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .get("/app-settings/odoo-api-key")
      .then((res) => setStatus(res.data.odooApiKey))
      .catch((err: unknown) => setError(getApiErrorMessage(err, "Failed to load the Odoo.com API key")));
  }, []);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!apiKey.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      const res = await api.put("/app-settings/odoo-api-key", { apiKey });
      setStatus(res.data.odooApiKey);
      setApiKey("");
      setReveal(false);
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, "Failed to save the Odoo.com API key"));
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setRemoving(true);
    setError("");
    try {
      const res = await api.delete("/app-settings/odoo-api-key");
      setStatus(res.data.odooApiKey);
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, "Failed to remove the Odoo.com API key"));
    } finally {
      setConfirmRemove(false);
      setRemoving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          <KeyRound className="mr-2 inline h-4 w-4 text-theme-text-muted" />
          API Keys
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <Alert variant="error" onDismiss={() => setError("")}>{error}</Alert>}

        {!status ? (
          !error && <Loading />
        ) : (
          <form onSubmit={handleSave} className="flex items-end gap-2">
            {/* The label row sits in the input's column so the badge lines up with the input's right edge. */}
            <div className="flex-1 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="odoo-api-key">Odoo.com API Key</Label>
                <EncryptedBadge label="Encrypted" title="How the key is handled" details={ODOO_KEY_HANDLING_BULLETS} />
              </div>
              {status.configured && status.keyHint && (
                <div className="flex items-center gap-2">
                  <MaskedKey hint={status.keyHint} size="sm" />
                  <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmRemove(true)}>
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove
                  </Button>
                </div>
              )}
              <div className="relative">
                <Input
                  id="odoo-api-key"
                  name="odoo-api-key"
                  type={reveal ? "text" : "password"}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={status.configured ? "Paste a new key to replace it" : "Paste the key"}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  disabled={saving}
                  className="pr-11 font-mono"
                />
                <button
                  type="button"
                  onClick={() => setReveal((r) => !r)}
                  aria-label={reveal ? "Hide key" : "Show key"}
                  aria-pressed={reveal}
                  aria-controls="odoo-api-key"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1.5 text-theme-text-muted transition-colors hover:bg-theme-bg-hover hover:text-theme-text focus:outline-none focus-visible:ring-2 focus-visible:ring-theme-primary"
                >
                  {reveal ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                </button>
              </div>
            </div>
            <Button type="submit" disabled={!apiKey.trim() || saving}>
              {saving ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking…</> : "Save key"}
            </Button>
          </form>
        )}
      </CardContent>

      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Remove the Odoo.com API key?"
        description="The saved key is deleted. Fetching Odoo tasks through MCP stops working until a new key is saved."
        confirmLabel="Remove"
        variant="destructive"
        onConfirm={handleRemove}
        isLoading={removing}
      />
    </Card>
  );
}
