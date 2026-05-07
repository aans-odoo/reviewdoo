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

export interface CreateAuthorInput {
  username: string;
  platform: string;
}

export interface PromptRequest {
  prNumber?: string;
  branchName?: string;
  repository?: string;
  files?: string[];
  tokenBudget?: number;
}

export interface PromptResponse {
  prompt: string;
  metadata: {
    reviewChecklistCount: number;
    guidelineCount: number;
    tokenCount: number;
    truncated: boolean;
  };
}
