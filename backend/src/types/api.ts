import type { GeminiErrorCategory } from "../providers/geminiClient";

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  status: number;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  user: UserInfo;
}

export interface AccountSetupRequest {
  inviteToken: string;
  password: string;
}

export interface AccountSetupResponse {
  token: string;
  user: UserInfo;
}

export interface PasswordResetRequest {
  resetToken: string;
  password: string;
}

export interface PasswordResetResponse {
  token: string;
  user: UserInfo;
}

export interface UserInfo {
  id: string;
  email: string;
  name: string;
  role: "admin" | "member" | "guest";
  avatarUrl: string;
}

export interface CreateUserInput {
  email: string;
  name: string;
  role: "admin" | "member" | "guest";
  avatarUrl?: string;
}

export interface UpdateUserInput {
  email?: string;
  name?: string;
  role?: "admin" | "member" | "guest";
  isActive?: boolean;
  avatarUrl?: string;
}

export interface SmtpConfigInput {
  host: string;
  port: number;
  username: string;
  password: string;
  fromEmail: string;
  fromName: string;
}

export interface SmtpConfigResponse {
  id: string;
  host: string;
  port: number;
  username: string;
  passwordSet: boolean;
  fromEmail: string;
  fromName: string;
}

export interface AppSettingsInput {
  teamName?: string;
  teamLogoUrl?: string;
  initPrompt?: string;
}

export interface AppSettingsResponse {
  id: string;
  teamName: string;
  teamLogoUrl: string;
  initPrompt: string;
  updatedAt: string;
}

/** Admin-only view of the Odoo API key. The key itself is never sent. */
export interface OdooApiKeyStatus {
  configured: boolean;
  /** Last 4 characters of the saved key. */
  keyHint: string | null;
}

export interface RetrievalRequest {
  diff: string;
  files: string[];
  language?: string;
  repository?: string;
  maxResults?: number;
  tokenBudget?: number;
}

export interface RetrievalResponse {
  reviewChecklists: RankedChecklistItem[];
  metadata: {
    totalCandidates: number;
    returnedCount: number;
    tokenCount: number;
    modelUsed: string;
  };
}

export interface RankedChecklistItem {
  id: string;
  description: string;
  severity: string;
  category: string | null;
  languages: string[];
  filePatterns: string[];
  minVersion?: string | null;
  maxVersion?: string | null;
  referenceCount: number;
  similarityScore: number;
}

/** Plain-language reason returned when Key_Validation fails (Req 2.8, 4.5). */
export type KeyFailureReason =
  | "Key rejected by Gemini"
  | "Quota exceeded"
  | "Gemini unreachable"
  | "Unexpected response from Gemini";

/**
 * Pool_Key as exposed by the API. Only the Key_Hint ever leaves the Backend;
 * the key value (plaintext or encrypted) and its fingerprint are never included (Req 4.1, 11.3).
 */
export interface PoolKeyView {
  id: string;
  keyHint: string;
  status: "active" | "invalid";
  createdAt: string;
  lastUsedAt: string | null;
  /**
   * The user who last used this key. `null` when the last use was a guest or
   * the system (see `lastUsedByKind`), or when the key has never been used.
   */
  lastUsedBy: { id: string; name: string; email: string; avatarUrl: string } | null;
  /**
   * What kind of actor last used the key: a signed-in `user`, a `guest`
   * (unauthenticated caller), or the `system` (background Indexer). `null` when
   * the key has never been used.
   */
  lastUsedByKind: "user" | "guest" | "system" | null;
  lastErrorCategory: GeminiErrorCategory | null;
  lastErrorAt: string | null;
  coolingDownUntil: string | null;
}

/** Pool_Key with its Owner, sent to Admins only in the "All keys" list (Req 4.3). */
export interface PoolKeyAdminView extends PoolKeyView {
  owner: { id: string; name: string; email: string; avatarUrl: string };
}

/** Indexer progress shown in the Admin Indexing_Panel (Req 9.7). */
export interface IndexerStatus {
  indexed: number;
  total: number;
  running: boolean;
  lastRun: {
    endedAt: string;
    failed: number;
    stopReason: "completed" | "no_active_key" | "keys_busy";
  } | null;
}
