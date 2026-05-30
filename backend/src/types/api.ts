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
  role: "admin" | "member";
}

export interface CreateUserInput {
  email: string;
  name: string;
  role: "admin" | "member";
}

export interface UpdateUserInput {
  email?: string;
  name?: string;
  role?: "admin" | "member";
  isActive?: boolean;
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
  guidelines: RankedGuideline[];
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
  category: string;
  languages: string[];
  filePatterns: string[];
  source: string;
  referenceCount: number;
  similarityScore: number;
}

export interface RankedGuideline {
  id: string;
  content: string;
  severity: string;
  tags: string[];
  similarityScore: number;
}

export interface CreateAIModelConfigInput {
  providerName: string;
  modelId: string;
  apiKey: string;
  usageType: "embedding" | "processing";
}

export interface UpdateAIModelConfigInput {
  providerName?: string;
  modelId?: string;
  apiKey?: string;
  usageType?: "embedding" | "processing";
  isActive?: boolean;
}

export interface AIModelConfigResponse {
  id: string;
  providerName: string;
  modelId: string;
  keySet: boolean;
  usageType: "embedding" | "processing";
  isActive: boolean;
  userId: string;
  createdAt: string;
  updatedAt: string;
}

export interface TestAIModelConfigResult {
  ok: boolean;
  usageType: "embedding" | "processing";
  latencyMs: number;
  message: string;
  details?: Record<string, unknown>;
}

export interface CreateAuthorInput {
  username: string;
}

export interface PromptRequest {
  /** Id of the registered prompt type (e.g. `single-commit-review`). */
  typeId: string;
  /**
   * Raw input dictionary validated against the prompt type's Zod schema.
   * Shape varies per prompt type; the frontend obtains the field list from
   * `GET /api/v1/prompt-generator/types`.
   */
  input?: Record<string, unknown>;
}

export interface PromptResponse {
  prompt: string;
  metadata: {
    /** Id of the prompt type that produced this prompt. */
    promptTypeId: string;
    /** Human-readable name of the prompt type. */
    promptTypeName: string;
    /** MCP tool names this prompt instructs the IDE to call. */
    mcpToolNames: ['list_guideline_tags', 'get_guidelines_by_tags'];
    /** Approximate token count of the produced prompt. */
    tokenCount: number;
    /** Legacy field, always 0 in the registry-driven flow. */
    reviewChecklistCount: 0;
    /** Legacy field, always 0 in the registry-driven flow. */
    guidelineCount: 0;
    /** Legacy field, always false in the registry-driven flow. */
    truncated: false;
  };
}

/** Form-field hint the frontend uses to render a prompt type's dynamic form. */
export interface PromptFieldDescriptor {
  /** Input key — must match a key in the prompt type's input schema. */
  name: string;
  label: string;
  placeholder?: string;
  required: boolean;
  helpText?: string;
}

/** Descriptor returned by `GET /api/v1/prompt-generator/types`. */
export interface PromptTypeDescriptor {
  id: string;
  name: string;
  description: string;
  fields: PromptFieldDescriptor[];
}
