# Requirements Document

## Introduction

The Review Checklist Pipeline is the end-to-end flow that captures feedback a team has *received* on its pull requests and turns it into reusable Review_Checklists served back to AI IDEs via Reviewdoo's MCP server. The motivating use case is "stop repeating mistakes my team has already been called out on": the system tracks the team's own PR authors, watches every comment a reviewer (any reviewer) leaves on those PRs, and distills the generalizable feedback into a knowledge base. This spec covers the full pipeline: tracked PR author onboarding, historical comment fetch from GitHub, ongoing periodic polling for new comments, the Qualification_Gate that decides whether a comment is worth saving, deduplication and merge-as-reference, idempotency, edit/delete handling, observability, and the frontend surfaces required to operate and tune the pipeline.

This spec supersedes the checklist-related portions of the older `review-intelligence-system` spec. It assumes the prompt generator, guidelines management, MCP server (basic, unauthenticated), user/SMTP/admin management, and the existing CRUD/semantic-search for Review_Checklists are already implemented and out of scope here.

**Why polling, not webhooks:** This system is being deployed by a team that contributes to repositories they don't own. Configuring GitHub webhooks requires repo-admin or org-admin permissions, which the operating team does not have. The spec is therefore designed around polling the GitHub Search and Issues APIs on a schedule, using the same credentials needed for historical fetch. Webhooks are kept in the design as an *optional accelerator* for installations that do have repo-admin access — when configured, they reduce ingestion latency from minutes to seconds — but the system is fully functional without them. Polling acceptably trades a few minutes of latency for "works for any contributor on any repo they can read."

The hardest piece is the Qualification_Gate: today every comment that produces a non-empty insight becomes a Review_Checklist, which floods the database with PR-specific nits, "LGTM"s, questions, and thread replies. This spec introduces a deterministic + AI-assisted gate that produces one of three verdicts (`save`, `merge`, `discard`) with a recorded reason, plus the data model and UI to inspect rejected comments for tuning.

## Glossary

- **Backend**: The Node.js/Express API server in `backend/`.
- **Frontend**: The React/Vite dashboard in `frontend/`.
- **MCP_Server**: The Model Context Protocol server exposed by Reviewdoo. Out of scope for this spec except where retrieval of Review_Checklists by AI IDEs is concerned.
- **Tracked_PR_Author**: A GitHub user (a team member) whose own pull requests Reviewdoo monitors for incoming review feedback. Stored as the existing `Author` row (`username`, `platform="github"`). Note: in the codebase this is still the `Author` model — the term "Tracked_PR_Author" is used in this spec for clarity about *whose PRs we watch*, not *who wrote the comment*.
- **Review_Checklist**: A reusable, generalizable review insight (existing `ReviewChecklist` model). The unit of knowledge served back to AI IDEs.
- **Reference**: A pointer back to a source PR comment URL (or user-provided URL) attached to a Review_Checklist (existing `Reference` model).
- **Rejected_Comment**: A persisted record of a raw comment that the Qualification_Gate decided to discard, kept for tuning. New model introduced by this spec.
- **Ingestion_Pipeline**: The orchestration layer that takes a Raw_Comment and runs Qualification_Gate → Insight_Extraction → Deduplication → persistence.
- **Raw_Comment**: A normalized representation of a single GitHub PR review comment left **on a Tracked_PR_Author's pull request** with body, comment author username (the reviewer), PR author username (the Tracked_PR_Author), PR URL, comment URL, comment kind, parent comment id (if any), upstream timestamps, and a content hash.
- **Comment_Kind**: One of `pr_review_body`, `review_comment` (file-anchored line comment from a review), `issue_comment` (top-level PR conversation comment), or `review_thread_reply`.
- **Qualification_Gate**: The new pipeline stage that decides whether a Raw_Comment becomes a saved Review_Checklist, is merged into an existing one as a Reference, or is discarded.
- **Qualification_Verdict**: The output of the Qualification_Gate: `save`, `merge`, or `discard`, accompanied by a Verdict_Reason and a Verdict_Confidence in [0, 1].
- **Verdict_Reason**: A short machine-readable code explaining the verdict (e.g., `lgtm`, `question`, `pr_specific_nit`, `thread_reply_lacks_insight`, `bot_author`, `too_short`, `generalizable_insight`).
- **Deduplication_Module**: The existing pgvector-based similarity check that compares an extracted insight's embedding against stored Review_Checklist embeddings using cosine distance.
- **Similarity_Threshold**: The configurable cosine similarity above which a new insight is treated as a duplicate of an existing Review_Checklist. Default `0.92`.
- **Historical_Fetcher**: The background job that pages through the GitHub API to backfill all relevant historical review comments left on a Tracked_PR_Author's pull requests. Runs once per author when the author is added (or on admin-triggered re-fetch).
- **Polling_Fetcher**: The recurring background job that periodically scans a Tracked_PR_Author's recent PR activity for new or updated comments and feeds them into the Ingestion_Pipeline. This is the primary ongoing ingestion mechanism in the absence of webhooks.
- **Polling_Interval**: The configurable cadence at which the Polling_Fetcher runs per author. Default 10 minutes.
- **Polling_Lookback_Window**: The time window (relative to the author's `lastIngested` timestamp, with a safety buffer) used to filter the GitHub API search to "recently updated PRs". Default: `lastIngested - 1 hour`. The overlap is intentional and free thanks to comment-level idempotency.
- **Ingestion_GitHub_Config**: A single, system-wide GitHub credential (Personal Access Token or GitHub App installation token) used by the Backend to call the GitHub REST/GraphQL API for historical fetch and polling.
- **Ingestion_AI_Config**: A single, system-wide AIModelConfig pair (one `processing` and one `embedding`) used by the Ingestion_Pipeline for inbound work that has no logged-in user (polling, historical jobs, optional webhook).
- **Webhook_Handler** *(optional)*: The HTTP handler at `POST /api/v1/webhooks/github` that receives GitHub webhook deliveries when the operator has repo-admin access and chooses to configure webhooks for lower-latency ingestion.
- **Webhook_Secret** *(optional)*: The shared HMAC secret used to verify GitHub webhook deliveries when the optional Webhook_Handler is in use.
- **Ingestion_Log**: The existing `IngestionLog` row tracking the state of a fetch or webhook delivery batch.
- **Ingestion_Event**: A structured progress entry within or attached to an Ingestion_Log (e.g., `page_fetched`, `comment_qualified`, `comment_rejected`, `rate_limited`, `resumed`).
- **Comment_External_Id**: The stable GitHub-assigned numeric id of a comment (from the API response). Used together with Comment_Kind as the idempotency key.
- **Content_Hash**: A SHA-256 of the normalized comment body. Used to detect upstream edits.

## Requirements

### Requirement 1: Ingestion GitHub Credential Configuration

**User Story:** As an admin, I want to configure a single system-wide GitHub credential for ingestion, so that the Backend can fetch historical PR comments and the per-user setup burden stays at zero.

#### Acceptance Criteria

1. THE Backend SHALL persist exactly one Ingestion_GitHub_Config record containing an encrypted GitHub credential, a credential kind (`pat` or `app_installation`), and an optional list of allowed `owner/repo` scopes.
2. WHEN an admin submits a new Ingestion_GitHub_Config via the Frontend, THE Backend SHALL encrypt the credential using AES-256-GCM with the existing `ENCRYPTION_KEY` before persistence.
3. WHEN an admin requests the current Ingestion_GitHub_Config, THE Backend SHALL return the credential kind, allowed scopes, and a boolean `credentialSet` flag without returning the plaintext credential.
4. WHEN the Historical_Fetcher needs to call the GitHub API, THE Backend SHALL load the active Ingestion_GitHub_Config, decrypt the credential, and attach it to the outbound request as a Bearer token.
5. IF no Ingestion_GitHub_Config exists when a fetch is requested, THEN THE Backend SHALL fail the fetch and write an Ingestion_Log entry with status `failed` and `errorDetails="missing_ingestion_github_config"`.
6. WHEN an admin submits an Ingestion_GitHub_Config, THE Backend SHALL call `GET /user` (PAT) or `GET /app/installations/{id}` (App) and SHALL reject the submission with a descriptive validation error if the call returns an HTTP status ≥ 400.
7. ONLY users with the `admin` role SHALL be able to read or write the Ingestion_GitHub_Config; non-admin requests SHALL receive HTTP 403.
8. THE Frontend SHALL provide an "Ingestion → GitHub" admin page with fields for credential kind, credential value, and allowed scopes, plus a "Test connection" action that surfaces the result of the validation call from criterion 6.

### Requirement 2: Ingestion AI Configuration

**User Story:** As an admin, I want to designate a single system-wide AI configuration used for all polling and historical processing, so that inbound comments arriving without a logged-in user still have a deterministic AI to call.

#### Acceptance Criteria

1. THE Backend SHALL persist exactly one Ingestion_AI_Config record referencing one `processing` AIModelConfig and one `embedding` AIModelConfig, both belonging to existing `User` records with `role="admin"` and `isActive=true`.
2. WHEN an admin submits an Ingestion_AI_Config selecting two AIModelConfigs by id, THE Backend SHALL persist the pair atomically.
3. WHEN the Ingestion_Pipeline needs to extract an insight or compute an embedding for a polling, historical, or webhook-sourced comment, THE Backend SHALL load the Ingestion_AI_Config and use those two AIModelConfigs (not the admin user's "active" config and not a fallback to the first admin found).
4. IF either of the referenced AIModelConfigs is deleted or marked `isActive=false`, THEN THE Backend SHALL treat the Ingestion_AI_Config as missing and SHALL fail any inbound processing with `errorDetails="missing_ingestion_ai_config"` and an Ingestion_Log status `failed`.
5. IF no Ingestion_AI_Config exists when a polling cycle starts or a webhook delivery is received, THEN THE Backend SHALL persist an Ingestion_Log with status `failed` and `errorDetails="missing_ingestion_ai_config"` and SHALL skip the Ingestion_Pipeline for that cycle/delivery.
6. THE Backend SHALL surface a `/api/v1/ingestion/ai-config/health` endpoint that returns `{ ok: boolean, missing: ["processing"|"embedding"|"all"|null] }` for use by the Frontend admin dashboard.
7. ONLY users with the `admin` role SHALL be able to read or write the Ingestion_AI_Config; non-admin requests SHALL receive HTTP 403.
8. THE Frontend SHALL provide an "Ingestion → AI Config" admin page that lists existing AIModelConfigs across all admin users and lets the admin pick the processing + embedding pair to use for ingestion.

### Requirement 3: Tracked PR Author Lifecycle

**User Story:** As an admin, I want to add and remove Tracked_PR_Authors (team members), so that I control whose pull requests Reviewdoo watches for incoming review feedback.

#### Acceptance Criteria

1. WHEN an admin submits a GitHub username to track, THE Backend SHALL create an `Author` row with `platform="github"` and SHALL enqueue exactly one Historical_Fetcher job for that Tracked_PR_Author.
2. IF the submitted GitHub username does not resolve via `GET /users/{username}` using the Ingestion_GitHub_Config, THEN THE Backend SHALL return HTTP 404 with `errorCode="github_user_not_found"` and SHALL NOT create the Author row.
3. WHEN an admin removes a Tracked_PR_Author, THE Backend SHALL delete the `Author` row, SHALL NOT delete existing Review_Checklists or References that originated from review comments on that author's PRs, and SHALL set any in-flight Historical_Fetcher job for that Tracked_PR_Author to status `failed` with `errorDetails="author_removed"`.
4. WHEN a polling cycle or webhook delivery references a PR whose author username does not match any Tracked_PR_Author, THE Backend SHALL discard the comment, SHALL persist a Rejected_Comment with `verdictReason="untracked_pr_author"`, and (for webhooks) SHALL respond HTTP 200.
5. THE Frontend SHALL provide an Authors page listing each Tracked_PR_Author with username, last ingested timestamp, total saved Review_Checklist count attributable to comments left on their PRs (via References), and a "Re-run historical fetch" action.
6. WHEN an admin triggers "Re-run historical fetch" on an existing Tracked_PR_Author, THE Backend SHALL enqueue a new Historical_Fetcher job and SHALL NOT delete previously saved Review_Checklists or References.

### Requirement 4: Historical PR Comment Fetch Scope

**User Story:** As an admin, I want the Historical_Fetcher to pull every relevant past review comment that anyone left on a Tracked_PR_Author's pull requests, so that Reviewdoo learns from years of historical feedback the team has received on day one.

#### Acceptance Criteria

1. WHEN a Historical_Fetcher job runs for a Tracked_PR_Author, THE Backend SHALL fetch comments left on pull requests **opened by** the Tracked_PR_Author across any repository accessible to the Ingestion_GitHub_Config and listed in the config's `allowed scopes` (or all accessible repos if `allowed scopes` is empty).
2. THE Historical_Fetcher SHALL fetch the following comment kinds left on each Tracked_PR_Author's pull requests, regardless of who authored the comment: `pr_review_body` (from `GET /repos/{owner}/{repo}/pulls/{number}/reviews`), `review_comment` (from `GET /repos/{owner}/{repo}/pulls/{number}/comments`), and `issue_comment` on those PRs (from `GET /repos/{owner}/{repo}/issues/{number}/comments`).
3. THE Historical_Fetcher SHALL NOT fetch comments authored by the Tracked_PR_Author themselves (self-comments on their own PRs are excluded — only feedback from other reviewers is captured).
4. THE Historical_Fetcher SHALL use the GitHub Search API endpoint `GET /search/issues?q=author:{username}+type:pr` as the primary index of pull requests opened by the Tracked_PR_Author, then SHALL paginate per-PR comments from criterion 2.
5. WHILE the Historical_Fetcher is running, THE Backend SHALL update the corresponding Ingestion_Log with `commentsFetched` after each completed page.
6. WHEN the Historical_Fetcher completes the last page, THE Backend SHALL update the Ingestion_Log to `status="completed"`, set `completedAt` to the current time, and update the Tracked_PR_Author's `lastIngested` to the current time.

### Requirement 5: Historical Fetch Pagination, Rate Limits, and Resume

**User Story:** As an admin, I want the Historical_Fetcher to handle GitHub pagination, rate limits, and transient failures, so that one big author backfill completes correctly without manual intervention.

#### Acceptance Criteria

1. THE Historical_Fetcher SHALL paginate GitHub API responses using the `Link` header `rel="next"` URL until no `next` link is returned.
2. WHEN a GitHub API response returns HTTP 403 with `X-RateLimit-Remaining: 0`, THE Historical_Fetcher SHALL update the Ingestion_Log to `status="paused"`, SHALL persist the page cursor and the current `owner/repo`/`pr_number`, and SHALL sleep until the timestamp in `X-RateLimit-Reset` plus a 5-second buffer.
3. WHEN the rate-limit sleep ends, THE Historical_Fetcher SHALL update the Ingestion_Log to `status="running"` and SHALL resume from the persisted page cursor.
4. WHEN a GitHub API call returns HTTP 5xx or a network error, THE Historical_Fetcher SHALL retry the same request up to 3 times with exponential backoff starting at 1 second, doubling each retry.
5. IF retries from criterion 4 are exhausted, THEN THE Historical_Fetcher SHALL update the Ingestion_Log to `status="failed"`, SHALL set `errorDetails` to a string containing the HTTP status (or error name) and the last attempted URL, and SHALL stop the job.
6. IF the Backend process restarts while a Historical_Fetcher job has `status="running"` or `status="paused"`, THEN on startup THE Backend SHALL re-enqueue exactly one resumption job per such Ingestion_Log using the persisted page cursor.
7. WHEN the Historical_Fetcher receives a comment whose `Comment_External_Id` matches an existing Reference's `externalCommentId`, THE Backend SHALL skip that comment (no Qualification_Gate, no AI calls) and SHALL increment `commentsFetched` without incrementing `commentsTotal` of new items.

### Requirement 6: Periodic Polling Ingestion

**User Story:** As an admin, I want Reviewdoo to periodically poll GitHub for new review comments on tracked authors' pull requests, so that ongoing ingestion works without needing repo-admin permissions or webhook configuration.

#### Acceptance Criteria

1. THE Backend SHALL run a Polling_Fetcher job per Tracked_PR_Author at the cadence defined by `INGESTION_POLLING_INTERVAL_MIN` (default 10 minutes); the scheduler SHALL stagger per-author runs to avoid bursting the GitHub API.
2. WHEN a Polling_Fetcher run starts for a Tracked_PR_Author, THE Backend SHALL compute a Polling_Lookback_Window of `[lastIngested - INGESTION_POLLING_LOOKBACK_BUFFER_MIN, now]` (default buffer 60 minutes), with the lower bound clamped to the author's `createdAt` if `lastIngested` is null.
3. THE Polling_Fetcher SHALL query the GitHub Search API endpoint `GET /search/issues?q=author:{username}+type:pr+updated:>={lookbackStart}` to identify pull requests opened by the Tracked_PR_Author with recent activity, then SHALL paginate per-PR comments for each Comment_Kind in `['pr_review_body', 'review_comment', 'issue_comment']` exactly as the Historical_Fetcher does (Requirement 4.2).
4. THE Polling_Fetcher SHALL apply the same self-comment exclusion as the Historical_Fetcher (Requirement 4.3) — comments authored by the Tracked_PR_Author themselves SHALL be skipped before reaching the Qualification_Gate.
5. WHEN the Polling_Fetcher encounters a comment whose `(externalCommentId, commentKind)` matches an existing Reference or RejectedComment with the same `contentHash`, THE Backend SHALL skip the Ingestion_Pipeline entirely for that comment (no Qualification_Gate call, no AI calls) and SHALL emit an Ingestion_Event with `kind="reference_already_exists"` or `kind="rejected_already_exists"`. This guarantees zero AI cost on the per-cycle overlap window.
6. WHEN a Polling_Fetcher run completes successfully, THE Backend SHALL update the Tracked_PR_Author's `lastIngested` to the timestamp the run started (not the timestamp it ended), so the next cycle's lookback window is correctly anchored even if the run took longer than one polling interval.
7. WHEN a Polling_Fetcher run fails partway through (network error, rate limit exhausted after retries, AI provider unavailable), THE Backend SHALL NOT advance `lastIngested`; the next cycle SHALL re-attempt the same window. THE Polling_Fetcher SHALL apply the same rate-limit handling and retry policy as the Historical_Fetcher (Requirement 5.2 through 5.5).
8. WHEN the Polling_Fetcher encounters a comment whose `(externalCommentId, commentKind)` matches an existing Reference but whose `contentHash` differs, THE Polling_Fetcher SHALL handle it as an upstream edit per Requirement 11.1 through 11.3.
9. WHEN the Polling_Fetcher cannot detect a previously-seen comment (the comment is no longer present in the GitHub Search results within a given lookback window), THE Backend SHALL NOT infer a deletion from the polling alone; deletion handling SHALL only fire when an explicit upstream signal (e.g., the GitHub API returns 404 for a known comment ID during a targeted fetch, or a `*.deleted` event arrives via the optional Webhook_Handler) is received. This is intentional — false-positive deletes from a polling gap would be destructive.
10. THE Backend SHALL persist one Ingestion_Log row per Polling_Fetcher run with `source="polling:github"`, `authorId`, `platform="github"`, `commentsTotal` (count of comments seen in the cycle), `commentsFetched` (count that resulted in a non-skip pipeline action), `startedAt`, `completedAt`, and any `errorDetails`.
11. WHEN an admin pauses polling for a specific Tracked_PR_Author via a Frontend control, THE Backend SHALL persist `Author.pollingPaused=true` and SHALL skip that author in future scheduler ticks until unpaused.
12. THE Backend SHALL expose `GET /api/v1/ingestion/polling/status` returning per-author `{ authorId, username, lastIngested, pollingPaused, lastRunAt, lastRunStatus }` for the Frontend to display.

### Requirement 7: Ingestion Pipeline Orchestration

**User Story:** As a developer, I want every Raw_Comment from any ingestion source — Historical_Fetcher, Polling_Fetcher, or the optional Webhook_Handler — to flow through the same pipeline, so that ingestion behaviour is uniform regardless of source.

#### Acceptance Criteria

1. WHEN the Historical_Fetcher, the Polling_Fetcher, or the optional Webhook_Handler produces a Raw_Comment, THE Ingestion_Pipeline SHALL execute these stages in order: (a) normalize body, (b) Qualification_Gate, (c) if verdict is `save` or `merge`, extract insight via the Ingestion_AI_Config processing model, (d) compute embedding via the Ingestion_AI_Config embedding model, (e) Deduplication_Module, (f) persist outcome.
2. WHEN the Qualification_Gate verdict is `discard`, THE Ingestion_Pipeline SHALL skip stages (c) through (e) and SHALL persist a Rejected_Comment row.
3. WHEN any stage from (c) through (e) throws, THE Ingestion_Pipeline SHALL retry the failing stage up to 3 times with exponential backoff starting at 1 second; if retries are exhausted THE Ingestion_Pipeline SHALL persist an Ingestion_Event with `kind="processing_failed"` and `errorDetails` containing the stage name and error message, and SHALL NOT mark the Raw_Comment as processed.
4. WHEN the Ingestion_Pipeline persists a new Review_Checklist or a new Reference, THE Backend SHALL set `Reference.externalCommentId` to the GitHub `Comment_External_Id`, `Reference.commentKind` to the Comment_Kind, and `Reference.contentHash` to the Content_Hash.
5. THE Ingestion_Pipeline SHALL NOT call the processing AI model for a comment whose normalized body is empty after stripping whitespace and bot markers; in that case THE Ingestion_Pipeline SHALL emit a `discard` verdict with `verdictReason="empty_after_normalization"`.

### Requirement 8: Qualification Gate Behaviour

**User Story:** As an admin, I want a deterministic gate that filters out non-generalizable comments before they become Review_Checklists, so that the knowledge base contains only reusable learnings.

#### Acceptance Criteria

1. THE Qualification_Gate SHALL produce exactly one Qualification_Verdict per Raw_Comment with the fields `verdict ∈ {"save","merge","discard"}`, `verdictReason: string`, `verdictConfidence: number ∈ [0,1]`, and `gateVersion: string`.
2. THE Qualification_Gate SHALL apply deterministic rules first; if any rule matches, the Qualification_Gate SHALL emit `verdict="discard"` without calling the AI model. The deterministic discard rules SHALL include:
   - Comment author is a GitHub bot account (`user.type == "Bot"` or username ends in `[bot]`) → `verdictReason="bot_author"`.
   - Comment author username equals the pull request author username (the Tracked_PR_Author replying on their own PR — clarifications, not feedback) → `verdictReason="self_comment_by_pr_author"`.
   - Normalized body length is < 12 non-whitespace characters → `verdictReason="too_short"`.
   - Normalized body matches one of the approval phrases case-insensitively (`"lgtm"`, `"looks good"`, `"approved"`, `"ship it"`, `"+1"`, `":+1:"`, `"👍"`, `"thanks"`, `"thank you"`) as the entire content → `verdictReason="approval_only"`.
   - Comment is a `review_thread_reply` AND its body starts with one of (`"thanks"`, `"done"`, `"fixed"`, `"updated"`, `"good catch"`, `"will do"`, `"agreed"`) → `verdictReason="acknowledgement_reply"`.
   - Body is exactly a question (ends in `?` and contains no imperative verb pattern from a configurable list defaulting to `["use","prefer","avoid","extract","rename","move","add","remove","handle","validate","check"]`) → `verdictReason="question_only"`.
3. WHEN no deterministic discard rule matches, THE Qualification_Gate SHALL call the Ingestion_AI_Config processing model with a fixed prompt that instructs it to classify the comment as `generalizable_insight`, `pr_specific_nit`, `question`, `acknowledgement`, or `other`, and to return a JSON object `{ classification, confidence: number ∈ [0,1], reason: string }`.
4. WHEN the AI model returns `classification="generalizable_insight"` with `confidence ≥ 0.6`, THE Qualification_Gate SHALL emit `verdict="save"` (subject to Deduplication_Module overriding to `"merge"`) with `verdictReason="generalizable_insight"`.
5. WHEN the AI model returns any classification other than `generalizable_insight`, OR `generalizable_insight` with `confidence < 0.6`, THE Qualification_Gate SHALL emit `verdict="discard"` with `verdictReason` equal to the AI classification value.
6. THE Qualification_Gate SHALL produce the same Qualification_Verdict for the same `(normalized body, Comment_Kind, gateVersion, Ingestion_AI_Config processing model id)` tuple across repeat invocations, given that the AI provider is configured with `temperature=0` for the Qualification_Gate call.
7. THE Qualification_Gate SHALL persist its verdict for every comment it sees in either a Reference (when verdict is `save` or `merge`) or a Rejected_Comment (when verdict is `discard`).
8. THE `gateVersion` string SHALL be a constant defined in code and SHALL be incremented manually whenever the rule list or prompt changes; the value at the time of evaluation SHALL be persisted with the verdict.

### Requirement 9: Deduplication and Merge-as-Reference

**User Story:** As an admin, I want similar review insights to merge into a single Review_Checklist with growing evidence, so that the knowledge base is dense and not duplicative.

#### Acceptance Criteria

1. WHEN the Ingestion_Pipeline reaches the Deduplication_Module with an embedding `v` for a Raw_Comment whose Qualification_Verdict is `save`, THE Deduplication_Module SHALL run `SELECT 1 - (vector <=> v) AS similarity FROM ReviewChecklistEmbedding ORDER BY vector <=> v ASC LIMIT 1`.
2. IF the top similarity from criterion 1 is `≥ Similarity_Threshold`, THEN THE Deduplication_Module SHALL change the verdict to `merge`, SHALL attach a new Reference to the matched Review_Checklist, and SHALL NOT create a new Review_Checklist.
3. WHEN a Reference is attached via merge, THE Backend SHALL set `Reference.url` to the comment URL, `Reference.description` to the extracted insight description, `Reference.contributorUser` to the comment author's username, `Reference.externalCommentId`, `Reference.commentKind`, and `Reference.contentHash` as in Requirement 7.4.
4. WHEN a Reference is added to an existing Review_Checklist via merge, THE Backend SHALL update that Review_Checklist's `updatedAt` to the current time and SHALL NOT modify its `description`, `severity`, `category`, `languages`, or `filePatterns`.
5. THE Similarity_Threshold SHALL be loaded from the `INGESTION_DEDUP_SIMILARITY_THRESHOLD` environment variable, defaulting to `0.92`, and SHALL be a number in `(0, 1)` validated at startup.
6. WHEN the Qualification_Verdict is `merge` from the Deduplication_Module, THE Backend SHALL persist a Rejected_Comment row only if the source already had `discard` (it will not in this flow); for verdict `merge` no Rejected_Comment SHALL be persisted.

### Requirement 10: Idempotency

**User Story:** As an admin, I want the same comment delivered twice (webhook retry, historical re-fetch) to produce the same end state, so that retries are safe and re-runs do not pollute the knowledge base.

#### Acceptance Criteria

1. THE Backend SHALL add a unique constraint on `Reference (externalCommentId, commentKind)` in the database schema.
2. WHEN the Ingestion_Pipeline attempts to insert a Reference whose `(externalCommentId, commentKind)` matches an existing Reference, THE Backend SHALL catch the unique-constraint violation, SHALL skip insertion, and SHALL emit an Ingestion_Event with `kind="reference_already_exists"`.
3. THE Backend SHALL add a unique constraint on `Rejected_Comment (externalCommentId, commentKind)`.
4. WHEN the Qualification_Gate produces a `discard` verdict for a `(externalCommentId, commentKind)` that already has a Rejected_Comment row, THE Backend SHALL update the existing Rejected_Comment's `verdictReason`, `verdictConfidence`, `gateVersion`, and `contentHash` instead of inserting a duplicate row.
5. FOR ANY Raw_Comment processed N times (N ≥ 1) without changes to its content, the resulting database state SHALL contain at most one Reference and at most one Rejected_Comment for that comment, and the count of Review_Checklists SHALL increase by at most 1 across all N runs combined.
6. THE Backend SHALL treat the GitHub `X-GitHub-Delivery` header as the webhook-level idempotency key per Requirement 6.5, separately from the Reference/Rejected_Comment idempotency on `(externalCommentId, commentKind)`.

### Requirement 11: Edit and Delete Handling

**User Story:** As an admin, I want upstream comment edits and deletions on GitHub to be reflected in Reviewdoo, so that we don't keep stale or removed feedback as evidence.

#### Acceptance Criteria

1. WHEN the Polling_Fetcher detects an upstream edit (a comment whose `(externalCommentId, commentKind)` matches an existing Reference but whose `contentHash` differs) or the optional Webhook_Handler receives a `*.edited` event for a comment whose `Comment_External_Id` matches an existing Reference, THE Ingestion_Pipeline SHALL re-run normalization, the Qualification_Gate, insight extraction, and embedding on the new body, and SHALL update the existing Reference's `description`, `contentHash`, and `gateVersion` in place.
2. IF the re-run in criterion 1 produces a new Qualification_Verdict of `discard`, THEN THE Backend SHALL delete the Reference, SHALL persist a Rejected_Comment row for that comment, and IF the parent Review_Checklist now has zero References, THE Backend SHALL delete the parent Review_Checklist and its embedding.
3. IF the re-run in criterion 1 produces an embedding whose top similarity (per Requirement 9) against Review_Checklists *other than the parent* is `≥ Similarity_Threshold`, THEN THE Backend SHALL move the Reference to the new parent Review_Checklist and SHALL apply the orphan cleanup from criterion 2 to the old parent.
4. WHEN the optional Webhook_Handler receives a `*.deleted` event for a comment whose `Comment_External_Id` matches an existing Reference, THE Backend SHALL delete that Reference and SHALL apply the orphan cleanup from criterion 2. THE Polling_Fetcher SHALL NOT infer deletion from the absence of a previously-seen comment per Requirement 6.9.
5. WHEN the optional Webhook_Handler receives a `*.edited` or `*.deleted` event, or the Polling_Fetcher detects an edit, for a comment whose `Comment_External_Id` matches an existing Rejected_Comment but no Reference, THE Backend SHALL update or delete the Rejected_Comment accordingly.
6. WHEN the optional Webhook_Handler receives a `*.edited` or `*.deleted` event whose `Comment_External_Id` is unknown to the Backend, THE Backend SHALL respond HTTP 200 and SHALL emit an Ingestion_Event with `kind="edit_for_unknown_comment"` without raising an error.

### Requirement 12: Observability and Ingestion Events

**User Story:** As an admin, I want every meaningful pipeline transition to be visible in the Ingestion Logs UI, so that I can diagnose why a particular comment did or didn't become a Review_Checklist.

#### Acceptance Criteria

1. THE Backend SHALL persist Ingestion_Event rows linked to an Ingestion_Log with at least these fields: `id`, `ingestionLogId`, `kind`, `commentExternalId?`, `commentKind?`, `verdict?`, `verdictReason?`, `verdictConfidence?`, `reviewChecklistId?`, `referenceId?`, `errorDetails?`, `createdAt`.
2. THE Ingestion_Pipeline SHALL emit Ingestion_Events for at least these `kind` values: `page_fetched`, `comment_seen`, `comment_qualified` (with verdict), `comment_rejected`, `dedup_matched`, `checklist_created`, `reference_added`, `reference_already_exists`, `rejected_already_exists`, `processing_failed`, `rate_limited`, `paused`, `resumed`, `edit_applied`, `delete_applied`, `polling_run_started`, `polling_run_completed`, `polling_skipped` (when `INGESTION_POLLING_ENABLED=false` or the author is paused).
3. WHEN an Ingestion_Log transitions to a terminal state (`completed`, `failed`), THE Backend SHALL set `completedAt` and SHALL update its `commentsTotal` to the count of `comment_seen` events and `commentsFetched` to the count of `comment_qualified` events under that log.
4. THE Backend SHALL expose `GET /api/v1/ingestion-logs/{id}/events` returning a paginated list of Ingestion_Events for the log, ordered by `createdAt ascending`.
5. THE Frontend SHALL render a per-Ingestion_Log detail view with a tab or section that shows the event timeline including verdict and reason, with filtering by event `kind`.

### Requirement 13: Rejected Comments Inspection

**User Story:** As an admin, I want to see comments the Qualification_Gate rejected, so that I can tune the gate when it discards something useful or keeps something noisy.

#### Acceptance Criteria

1. THE Backend SHALL define a `RejectedComment` model with fields: `id`, `externalCommentId`, `commentKind`, `body`, `contentHash`, `commentAuthorUsername` (the reviewer who left the comment), `prAuthorUsername` (the Tracked_PR_Author whose PR received the comment, nullable when the verdict reason is `untracked_pr_author`), `prUrl`, `commentUrl`, `verdictReason`, `verdictConfidence`, `gateVersion`, `createdAt`, `updatedAt`, with a unique constraint on `(externalCommentId, commentKind)`.
2. THE Backend SHALL expose `GET /api/v1/rejected-comments` returning a paginated list filterable by `verdictReason`, `commentAuthorUsername`, `prAuthorUsername`, and `commentKind`, ordered by `createdAt descending`.
3. THE Backend SHALL expose `POST /api/v1/rejected-comments/{id}/promote` that, when called by an admin, SHALL run insight extraction → embedding → Deduplication_Module on the rejected comment and SHALL produce a new Review_Checklist or merge-as-Reference exactly as if the verdict had been `save`. THE rejected comment row SHALL be deleted on success.
4. THE Backend SHALL expose `DELETE /api/v1/rejected-comments/{id}` that hard-deletes the row.
5. THE Frontend SHALL provide a "Rejected Comments" admin page listing rejected comments with body preview, reason badge, author, PR link, comment URL link, and "Promote to Checklist" / "Delete" actions.
6. ONLY users with the `admin` role SHALL be able to call the endpoints in criteria 2, 3, and 4.

### Requirement 14: MCP Retrieval Forward Compatibility

**User Story:** As a developer using an AI IDE, I want the existing MCP retrieval path to keep returning data without breakage, and I want this spec to leave room for a future "retrieve relevant Review_Checklists for a diff" tool without requiring a redesign.

#### Acceptance Criteria

1. THE Backend SHALL NOT change the request or response shape of any MCP_Server tool that exists today.
2. THE Backend SHALL ensure that Review_Checklists created or merged by the Ingestion_Pipeline are retrievable via the existing semantic-search HTTP endpoint immediately after their embedding row is committed, so that a future MCP retrieval tool can be wired to the same path without schema changes.
3. THE Ingestion_Pipeline SHALL persist Review_Checklist embeddings in the same `ReviewChecklistEmbedding` table the existing semantic-search endpoint already queries, with no separate "ingested-only" table or denormalized copy. A future MCP tool SHALL be able to retrieve relevant checklists by issuing the same cosine-distance query against this table.
4. THE Backend SHALL NOT introduce per-user authentication on the MCP_Server in this spec. The Ingestion_Pipeline SHALL NOT depend on the caller's identity for any MCP retrieval flow that may be added later, since a future MCP retrieval tool is expected to require its own user-scoped API key (so the IDE caller's embedding AIModelConfig can be used to embed the diff). That work is explicitly out of scope here, but the data shape produced by this pipeline (Review_Checklist + embedding stored in `ReviewChecklistEmbedding`) SHALL be sufficient input for it.
5. THE Frontend SHALL continue to support text and semantic search on Review_Checklists using the logged-in user's own embedding AIModelConfig as it does today; this path SHALL remain independent of the Ingestion_AI_Config from Requirement 2.

### Requirement 15: Frontend Pipeline Surfaces

**User Story:** As an admin, I want a single area in the dashboard for managing the checklist pipeline, so that all related controls live together.

#### Acceptance Criteria

1. THE Frontend SHALL keep the existing Review Checklists list page, the Review Checklist detail page, and the manual create/edit form, and SHALL display each item's `source` (`ingested`/`manual`), Reference count, last-updated time, and a "Why this exists" link to the originating Ingestion_Events when `source="ingested"`.
2. THE Frontend SHALL surface a sidebar group "Pipeline" containing: Authors, Rejected Comments, Ingestion Logs, Ingestion → GitHub config, Ingestion → AI Config.
3. THE Frontend SHALL preserve the existing Authors page and Ingestion Logs page; new behaviours from Requirements 3, 5, and 12 SHALL be surfaced in those pages without introducing new top-level pages.
4. THE Frontend SHALL show a banner across all Pipeline pages when either Ingestion_GitHub_Config or Ingestion_AI_Config is missing or invalid, linking to the relevant config page.
5. ONLY users with the `admin` role SHALL see the "Pipeline" sidebar group; non-admin users SHALL NOT see Authors, Rejected Comments, Ingestion Logs, or the two ingestion config pages in their navigation.

### Requirement 16: Data Migration from Existing Implementation

**User Story:** As an admin running an existing Reviewdoo install, I want the new pipeline to coexist with the data I already have, so that the upgrade does not nuke previously ingested Review_Checklists.

#### Acceptance Criteria

1. THE Backend SHALL ship a Prisma migration that adds the new fields `Reference.externalCommentId`, `Reference.commentKind`, `Reference.contentHash` (all nullable to allow backfill), the unique index on `Reference (externalCommentId, commentKind)` enforced as a partial index excluding NULL, and the new `RejectedComment`, `IngestionEvent`, `WebhookDelivery`, `IngestionGitHubConfig`, and `IngestionAIConfig` tables.
2. WHEN the migration runs, THE Backend SHALL leave existing `Reference` rows with NULL `externalCommentId`/`commentKind`/`contentHash` and SHALL NOT delete or modify existing Review_Checklists.
3. THE Backend SHALL provide an admin-only `POST /api/v1/ingestion/backfill-reference-keys` endpoint that, for References whose `url` matches a recognizable GitHub comment URL pattern, SHALL parse the URL to populate `externalCommentId` and `commentKind` without re-running ingestion.
4. WHEN a webhook or historical comment matches an existing Reference by URL but the Reference's `externalCommentId` is NULL, THE Ingestion_Pipeline SHALL populate the missing keys on that Reference instead of creating a new one.
5. THE Backend SHALL document in the migration notes that the legacy "first active admin user" webhook hack is removed and that the optional Webhook_Handler now requires the Ingestion_AI_Config (Requirement 2). For installations without webhook configuration, the Polling_Fetcher (Requirement 6) is the only ongoing ingestion path.

### Requirement 17: Configuration Defaults and Environment

**User Story:** As an operator, I want a single place that documents every environment knob this pipeline uses, so that production setup is reproducible.

#### Acceptance Criteria

1. THE Backend SHALL read these environment variables on startup: `INGESTION_DEDUP_SIMILARITY_THRESHOLD` (optional, default `0.92`), `INGESTION_HISTORICAL_PAGE_SIZE` (optional, default `100`), `INGESTION_HISTORICAL_MAX_RETRIES` (optional, default `3`), `INGESTION_PIPELINE_RETRIES` (optional, default `3`), `INGESTION_POLLING_INTERVAL_MIN` (optional, default `10`), `INGESTION_POLLING_LOOKBACK_BUFFER_MIN` (optional, default `60`), `INGESTION_POLLING_ENABLED` (optional, default `true`), `WEBHOOK_SECRET` (optional; absence disables the optional Webhook_Handler).
2. IF `WEBHOOK_SECRET` is not set, THEN THE Backend SHALL still start, the Polling_Fetcher SHALL operate normally, and incoming webhook deliveries (if any) SHALL be rejected per the optional webhook handling described in the design document.
3. IF `INGESTION_POLLING_ENABLED` is set to `false`, THEN THE Backend SHALL NOT schedule any Polling_Fetcher runs; this is intended only for test environments and one-off operational scenarios. The default in production deployments SHALL be `true`.
4. THE Backend SHALL NOT read any GitHub credential from the environment; the GitHub credential SHALL only come from Ingestion_GitHub_Config (Requirement 1).
5. THE Backend SHALL NOT read any AI provider credential from the environment for ingestion use; AI credentials for ingestion SHALL only come from the AIModelConfigs referenced by Ingestion_AI_Config (Requirement 2).
6. THE `.env.example` and the backend README SHALL list every variable from criterion 1, its default, and whether it is required.

### Requirement 18: Pipeline Correctness Properties

**User Story:** As a developer maintaining the pipeline, I want the spec to call out properties suitable for property-based testing, so that the test plan in the design phase has a clear target list.

#### Acceptance Criteria

1. FOR ALL sequences of N comment-arrivals from any source (polling, historical, or optional webhook) of the same `(externalCommentId, commentKind, contentHash)` payload (N ≥ 1) processed end-to-end, the post-state SHALL satisfy: `count(Reference where externalCommentId, commentKind = X) ≤ 1` AND `count(RejectedComment where externalCommentId, commentKind = X) ≤ 1` AND `(count(Reference) + count(RejectedComment)) for X ≤ 1` (idempotency property).
2. FOR ALL Raw_Comments processed twice in a row without intervening configuration changes (same `gateVersion`, same Ingestion_AI_Config), the Qualification_Gate SHALL produce the same `verdict` and `verdictReason` (determinism property; relies on `temperature=0` per Requirement 8.6).
3. FOR ALL Raw_Comments whose Qualification_Verdict is `discard`, the post-state SHALL satisfy: no new Review_Checklist is created AND no Reference is created AND exactly one Rejected_Comment exists for `(externalCommentId, commentKind)` (gate-side-effect property).
4. FOR ALL pairs of Raw_Comments A and B where A is processed first and produces Review_Checklist X, and B's extracted insight has cosine similarity to X's embedding `≥ Similarity_Threshold`, the post-state SHALL satisfy: B produces no new Review_Checklist AND B's Reference is attached to X (merge property).
5. FOR ALL Raw_Comments whose normalized body is identical to a previously processed Raw_Comment from the same author with the same `Comment_Kind`, the count of new Review_Checklists added by the second processing SHALL be 0 (content-equivalence idempotency).
6. FOR ALL `*.deleted` webhook events targeting an existing Reference R on Review_Checklist C, the post-state SHALL satisfy: R does not exist AND IF C had no other References THEN C does not exist AND C's embedding does not exist (cleanup property). Note: this property applies only when the optional Webhook_Handler is in use; the Polling_Fetcher does not trigger deletions per Requirement 6.9.

### Requirement 19: Platform Adapter Isolation

**User Story:** As a developer maintaining the pipeline, I want all GitHub-specific code isolated behind a clear contract, so that a future migration to a self-hosted git platform (GitLab, Gitea, Forgejo, etc.) only requires writing a new adapter, not rewriting the pipeline.

#### Acceptance Criteria

1. THE Backend SHALL place all GitHub-specific code (REST/GraphQL calls, webhook signature verification, webhook payload parsing, comment kind mapping, pagination via `Link` header, rate-limit handling via `X-RateLimit-*` headers) under a single directory `backend/src/platforms/github/` and SHALL NOT import from that directory anywhere outside the Webhook_Handler route, the Historical_Fetcher job, and the Ingestion_GitHub_Config service.
2. THE Backend SHALL define a `PlatformAdapter` TypeScript interface in `backend/src/platforms/types.ts` exposing at minimum: `validateUser(username: string)`, `searchPullRequestsByAuthor(username: string, page: number)`, `fetchCommentsForPR(owner: string, repo: string, prNumber: number, kind: CommentKind, page: number)`, `verifyWebhookSignature(headers, rawBody)`, and `parseWebhookPayload(eventType: string, body: unknown): RawComment | null`.
3. THE Ingestion_Pipeline (Requirement 7), Qualification_Gate (Requirement 8), Deduplication_Module (Requirement 9), idempotency layer (Requirement 10), and edit/delete handling (Requirement 11) SHALL operate exclusively on the `RawComment` shape and SHALL NOT contain `if (platform === "github")` branches or import from `backend/src/platforms/github/`.
4. THE Backend SHALL select the active platform adapter using the `Author.platform` field, defaulting to the GitHub adapter when only one adapter is registered.
5. WHERE the spec mentions GitHub-specific endpoints, headers, or event types, those references SHALL be implementation guidance for the GitHub adapter and SHALL NOT be interpreted as requirements binding on other platform adapters added in the future.
6. THE backend README SHALL include a short "Adding a new platform adapter" section listing the `PlatformAdapter` interface, the `RawComment` shape, the comment-kind enum the pipeline understands, and the integration points (Webhook_Handler route, Historical_Fetcher job, Ingestion config UI).

## Out of Scope

- Any changes to the prompt generator UI or backend.
- Guideline ingestion, guideline embedding, or guideline retrieval changes.
- Adding a new MCP tool that retrieves relevant Review_Checklists for an IDE-supplied diff. The Ingestion_Pipeline produces the data this future tool will need (Review_Checklists + embeddings + references), but the tool itself is a separate, follow-up effort.
- Adding authentication or per-user API keys to the MCP_Server. The future MCP retrieval tool will likely need a user-scoped API key (so the IDE caller's embedding AIModelConfig can be used to embed the supplied diff before the cosine-distance lookup), but designing and implementing that auth model is explicitly out of scope here.
- User invitation, SMTP, or password reset flows.
- Multi-platform support (GitLab, Bitbucket, self-hosted Gitea/Forgejo); this spec ships GitHub only. Note: per Requirement 19, the codebase is structured so that adding a new platform later is a contained "write a new adapter" task rather than a pipeline rewrite. The schema is platform-aware (`Author.platform`, `IngestionLog.platform`) but no non-GitHub adapter is built or tested in this spec.
- Per-user GitHub credentials and per-user AI credentials for inbound ingestion (rejected as unnecessary at this scale; see Requirement 1 and Requirement 2). Note: this restriction applies to inbound ingestion only; the future MCP retrieval flow described above is expected to use the *caller's* AIModelConfig, not the Ingestion_AI_Config.
- Real-time UI updates (websockets / SSE) for ingestion progress; the existing polling approach in Ingestion Logs is sufficient.
- Webhook-based ingestion as a v1 launch requirement. The Webhook_Handler route, signature verification, and `WebhookDelivery` deduplication table are kept in the codebase as optional infrastructure for installations with repo-admin access, but the v1 launch target operates entirely via the Polling_Fetcher (Requirement 6). Webhook tasks are non-blocking and can be implemented later or by other deployments without changing the pipeline contract.
