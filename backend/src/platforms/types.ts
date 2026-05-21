/**
 * Platform Adapter contract.
 *
 * The adapter is the single boundary between platform-specific code (e.g.
 * GitHub) and the rest of the system. The pipeline operates only on
 * `RawComment`, never on platform-specific payloads.
 */

export type CommentKind =
  | 'pr_review_body'
  | 'review_comment'
  | 'issue_comment'
  | 'review_thread_reply';

export interface RawComment {
  externalCommentId: string;
  commentKind: CommentKind;
  body: string;
  /** sha256 of normalized body, populated by the pipeline if absent */
  contentHash: string;
  commentAuthorUsername: string;
  commentAuthorIsBot: boolean;
  prAuthorUsername: string;
  prUrl: string;
  commentUrl: string;
  parentExternalCommentId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CommentPage {
  comments: RawComment[];
  /** Adapter-specific opaque cursor */
  nextCursor?: string;
}

export interface PullRequestRef {
  owner: string;
  repo: string;
  number: number;
  prAuthorUsername: string;
  prUrl: string;
}

export interface PRSearchPage {
  pullRequests: PullRequestRef[];
  nextCursor?: string;
}

export interface RateLimitInfo {
  remaining: number;
  resetAt: Date;
}

export interface AdapterRequestContext {
  /** Decrypted credential for the platform call */
  credential: string;
  /**
   * Optional list of allowed `owner/repo` scopes; empty means all accessible
   * repos
   */
  allowedScopes: string[];
}

export type WebhookParseResult =
  | { kind: 'comment_created'; comment: RawComment }
  | { kind: 'comment_edited'; comment: RawComment; previousContentHash?: string }
  | { kind: 'comment_deleted'; externalCommentId: string; commentKind: CommentKind }
  | { kind: 'ignored'; reason: string };

/**
 * Optional knobs for `searchPullRequestsByAuthor`. The Historical_Fetcher
 * passes nothing (it walks every page); the Polling_Fetcher passes
 * `updatedSince` so the upstream search narrows to PRs with activity in the
 * lookback window. Adapters that don't support a given option may ignore it as
 * long as they document the limitation.
 */
export interface SearchPullRequestsOptions {
  /** Lower bound on PR `updated_at` — only return PRs updated at-or-after. */
  updatedSince?: Date;
}

export interface PlatformAdapter {
  readonly platform: string;

  validateUser(
    ctx: AdapterRequestContext,
    username: string,
  ): Promise<{ exists: boolean; isBot: boolean }>;

  validateCredential(
    ctx: AdapterRequestContext,
  ): Promise<{ ok: boolean; identity?: string; error?: string }>;

  searchPullRequestsByAuthor(
    ctx: AdapterRequestContext,
    username: string,
    cursor?: string,
    opts?: SearchPullRequestsOptions,
  ): Promise<PRSearchPage>;

  fetchCommentsForPR(
    ctx: AdapterRequestContext,
    pr: PullRequestRef,
    kind: CommentKind,
    cursor?: string,
  ): Promise<CommentPage>;

  verifyWebhookSignature(headers: Record<string, string>, rawBody: Buffer): boolean;

  parseWebhookPayload(eventType: string, body: unknown): WebhookParseResult;

  getDeliveryId(headers: Record<string, string>): string | null;
}
