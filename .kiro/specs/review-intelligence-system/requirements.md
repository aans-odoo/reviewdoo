# Requirements Document

## Introduction

The Review Intelligence System is a production-grade application that captures, structures, and retrieves knowledge from code review comments across pull requests. In modern development teams, valuable insights from senior reviewers are lost over time — developers repeat the same mistakes, important feedback is siloed in individual PRs, and teams rely on tribal knowledge instead of structured systems. This system solves that by automatically extracting review knowledge, converting it into structured checklist items, deduplicating similar feedback, and making it searchable and reusable via semantic retrieval. The system exposes APIs optimized for AI coding IDEs and provides a management UI for checklist items, guidelines, authors, ingestion tracking, AI model configuration, and prompt generation. The architecture is designed to support future conversational AI integration without implementing chat at this stage.

## Glossary

- **System**: The Review Intelligence System application as a whole, encompassing backend, frontend, and database layers
- **Backend**: The Node.js API server responsible for data processing, ingestion, retrieval, and business logic
- **Frontend**: The web-based user interface built with Tailwind CSS and shadcn/ui components
- **Checklist_Item**: A structured review insight extracted from one or more PR comments or manually created by a user, containing a description, tags, severity, language, category, and associated references
- **Reference**: A link to an original PR comment or a custom user-provided URL associated with a Checklist_Item, including the URL, an optional description, the contributing user, and a timestamp
- **Guideline**: A manually created coding standard or rule, organized into named sets (e.g., JavaScript, CSS, XML), used alongside Checklist_Items during review context retrieval
- **Guideline_Set**: A named collection of Guidelines grouped by language, framework, or domain (e.g., "JavaScript", "CSS", "XML")
- **Author**: A developer or reviewer whose PR comments are tracked for ingestion into the System
- **Ingestion_Log**: A record of a data ingestion operation, capturing status, timestamps, error details, and the number of comments processed
- **Processing_Pipeline**: The backend subsystem that normalizes raw PR comments, extracts review insights, deduplicates similar entries, converts them into Checklist_Items, attaches References, and assigns tags
- **Embedding**: A vector representation of a Checklist_Item or Guideline used for semantic similarity search
- **Retrieval_API**: The backend endpoint that accepts PR context (diff, file list, language) and returns ranked, relevant Checklist_Items and Guidelines
- **Prompt_Generator**: The frontend page and backend logic that produces optimized, copy-paste-friendly prompts for AI coding IDEs based on relevant Checklist_Items and Guidelines
- **AI_Model_Configuration**: A stored configuration for an AI provider, specifying the provider name, model identifier, API key, and usage type (embedding or processing). Each configuration belongs to a specific User, so users manage their own API keys and rate limits independently.
- **User**: A person with an account in the System. Users have one of two roles: "admin" (can manage users, SMTP configuration, and all system settings) or "member" (can use the system but cannot manage users or SMTP). Accounts are created exclusively by admins — there is no self-service signup.
- **SMTP_Configuration**: The system-wide email sending configuration (SMTP host, port, credentials, sender address) managed by an admin, used to send account setup invitation emails when new users are created.
- **Invite_Token**: A unique, time-limited token included in an invitation email when an admin creates a new user. The token links to a page where the invited user sets their password and activates their account.
- **Webhook_Endpoint**: The backend endpoint that receives real-time PR comment events from external source control platforms
- **PR_Diff**: The set of code changes in a pull request, used as input to the Retrieval_API for context matching
- **Token_Explosion**: The problem of sending excessive data to AI models, exceeding context window limits or degrading response quality
- **Severity**: A classification level assigned to a Checklist_Item indicating its importance (e.g., critical, major, minor, suggestion)
- **Category**: A thematic grouping for a Checklist_Item (e.g., security, performance, readability, architecture)

## Requirements

### Requirement 1: Author Management

**User Story:** As a team lead, I want to add and remove authors (developers/reviewers) so that the System can track whose PR comments to ingest.

#### Acceptance Criteria

1. WHEN a user submits a valid author profile (username and source platform), THE Backend SHALL create an Author record and return the created Author with a unique identifier
2. WHEN a user requests deletion of an existing Author, THE Backend SHALL remove the Author record and return a confirmation response
3. WHEN a user requests the list of all Authors, THE Backend SHALL return all Author records including their ingestion status and comment counts
4. IF a user submits an Author with a username that already exists for the same source platform, THEN THE Backend SHALL return a descriptive conflict error without creating a duplicate record
5. IF a user submits an Author with missing or invalid fields, THEN THE Backend SHALL return a validation error specifying which fields are invalid
6. THE Frontend SHALL provide an Authors management page with a form to add Authors and a list view to display and remove existing Authors

### Requirement 2: Historical PR Comment Ingestion

**User Story:** As a team lead, I want the System to automatically scrape all historical PR comments for a given Author so that past review knowledge is captured.

#### Acceptance Criteria

1. WHEN an Author is added, THE Backend SHALL enqueue a background job to fetch all historical PR comments associated with that Author from the source platform API
2. WHILE a historical ingestion job is running, THE Backend SHALL update the corresponding Ingestion_Log with progress information including the number of comments fetched so far
3. WHEN a historical ingestion job completes successfully, THE Backend SHALL update the Ingestion_Log status to "completed" and record the total number of comments processed
4. IF a historical ingestion job encounters an API rate limit, THEN THE Backend SHALL pause the job, record the pause in the Ingestion_Log, and resume after the rate limit window expires
5. IF a historical ingestion job encounters an unrecoverable error, THEN THE Backend SHALL update the Ingestion_Log status to "failed" and record the error details
6. WHEN historical comments are fetched, THE Backend SHALL pass each comment to the Processing_Pipeline for normalization and Checklist_Item extraction

### Requirement 3: Webhook-Based Real-Time Ingestion

**User Story:** As a team lead, I want the System to receive PR comments in real-time via webhooks so that new review knowledge is captured as it happens.

#### Acceptance Criteria

1. THE Webhook_Endpoint SHALL accept incoming PR comment event payloads from source control platforms via HTTP POST
2. WHEN a valid webhook payload is received, THE Backend SHALL extract the comment content, author, PR URL, and comment URL, and pass the data to the Processing_Pipeline
3. WHEN a webhook event is processed, THE Backend SHALL create an Ingestion_Log entry recording the event source, timestamp, and processing status
4. IF a webhook payload has an invalid or unrecognized format, THEN THE Backend SHALL return an HTTP 400 response with a descriptive error message and log the rejection
5. IF a webhook payload fails signature verification, THEN THE Backend SHALL return an HTTP 401 response and log the unauthorized attempt
6. THE Webhook_Endpoint SHALL respond to the source platform within 5 seconds by acknowledging receipt and processing the comment asynchronously

### Requirement 4: Comment Processing Pipeline

**User Story:** As a team lead, I want raw PR comments to be automatically processed into structured checklist items so that review knowledge is organized and reusable.

#### Acceptance Criteria

1. WHEN a raw PR comment enters the Processing_Pipeline, THE Processing_Pipeline SHALL normalize the comment text by trimming whitespace, removing bot-generated content markers, and standardizing formatting
2. WHEN a normalized comment is processed, THE Processing_Pipeline SHALL use the configured processing AI_Model_Configuration to extract a concise review insight and classify it with a Severity level, a Category, applicable programming languages, and applicable file type patterns
3. WHEN a new review insight is extracted, THE Processing_Pipeline SHALL compute a semantic Embedding for the insight using the configured embedding AI_Model_Configuration
4. WHEN a new Embedding is computed, THE Processing_Pipeline SHALL compare it against existing Checklist_Item Embeddings and identify duplicates using a configurable similarity threshold
5. WHEN a duplicate is detected (similarity above threshold), THE Processing_Pipeline SHALL add the new Reference to the existing Checklist_Item instead of creating a new Checklist_Item
6. WHEN no duplicate is detected, THE Processing_Pipeline SHALL create a new Checklist_Item with the extracted insight, tags, Severity, Category, and the originating Reference
7. IF the processing AI model returns an error or times out, THEN THE Processing_Pipeline SHALL log the failure in the Ingestion_Log and mark the comment for retry

### Requirement 5: Checklist Item Management

**User Story:** As a reviewer, I want to browse, search, manage, and manually create checklist items so that I can curate the team's review knowledge base with both auto-extracted and hand-crafted insights.

#### Acceptance Criteria

1. WHEN a user submits a new Checklist_Item with a description, Severity, Category, language tags, and optionally one or more custom References (user-provided URLs with descriptions), THE Backend SHALL create the Checklist_Item, compute an Embedding, persist the associated References, mark the Checklist_Item source as "manual", and record the creating User as the `createdBy` field
2. WHEN a user adds a custom Reference (URL and optional description) to an existing Checklist_Item, THE Backend SHALL persist the new Reference and associate it with the Checklist_Item
3. WHEN a user requests the checklist items list, THE Backend SHALL return a paginated list of Checklist_Items with their descriptions, Severity, Category, language tags, source (manual or ingested), and Reference counts
4. WHEN a user requests a specific Checklist_Item detail, THE Backend SHALL return the full Checklist_Item including all associated References (with URLs and descriptions), tags, Severity, Category, source, and metadata
5. WHEN a user updates a Checklist_Item's description, tags, Severity, or Category, THE Backend SHALL persist the changes, recompute the Embedding for the updated Checklist_Item, and record the updating User as the `updatedBy` field
6. WHEN a user deletes a Checklist_Item, THE Backend SHALL remove the Checklist_Item, its associated References, and its Embedding from storage
7. WHEN a user removes a specific Reference from a Checklist_Item, THE Backend SHALL delete only that Reference without affecting the Checklist_Item or its other References
8. WHEN a user filters checklist items by language, Category, Severity, file type, or source, THE Backend SHALL return only Checklist_Items matching all specified filter criteria
9. WHEN a user performs a text search on checklist items, THE Backend SHALL return Checklist_Items whose descriptions contain the search term, ordered by relevance
10. WHEN a user performs a semantic search on checklist items, THE Backend SHALL compute an Embedding for the search query using the authenticated User's embedding AI_Model_Configuration, perform a cosine similarity search against stored Checklist_Item Embeddings, and return results ordered by descending similarity score
11. IF a user performs a semantic search and no embedding AI_Model_Configuration is configured for the authenticated User, THEN THE Backend SHALL return a descriptive error indicating the missing configuration
12. THE Frontend SHALL provide a Checklist_Items list page with filtering (including source filter), search (with a toggle between text search and semantic search), and pagination controls, a detail page showing all References and metadata, a form to manually create new Checklist_Items with custom References, and controls to add or remove individual References on existing Checklist_Items

### Requirement 6: Guidelines Management

**User Story:** As a team lead, I want to create and organize coding guidelines into named sets so that the team has structured standards available during reviews.

#### Acceptance Criteria

1. WHEN a user creates a new Guideline_Set with a unique name, THE Backend SHALL persist the Guideline_Set, record the creating User as the `createdBy` field, and return it with a unique identifier
2. WHEN a user adds a Guideline to an existing Guideline_Set, THE Backend SHALL persist the Guideline with its title, description, and Severity, compute an Embedding for the Guideline, record the creating User as the `createdBy` field, and associate it with the specified Guideline_Set
3. WHEN a user updates a Guideline's title, description, or Severity, THE Backend SHALL persist the changes, recompute the Embedding for the updated Guideline, and record the updating User as the `updatedBy` field
4. WHEN a user updates a Guideline_Set's name or description, THE Backend SHALL persist the changes and record the updating User as the `updatedBy` field
4. WHEN a user deletes a Guideline, THE Backend SHALL remove the Guideline and its Embedding from storage
5. WHEN a user deletes a Guideline_Set, THE Backend SHALL remove the Guideline_Set and all associated Guidelines and their Embeddings
6. IF a user creates a Guideline_Set with a name that already exists, THEN THE Backend SHALL return a descriptive conflict error
7. THE Frontend SHALL provide a Guidelines management page with CRUD operations for Guideline_Sets and their contained Guidelines, including a search bar with a toggle between text search and semantic search
8. WHEN a user performs a semantic search on guidelines, THE Backend SHALL compute an Embedding for the search query using the authenticated User's embedding AI_Model_Configuration, perform a cosine similarity search against stored Guideline Embeddings, and return results ordered by descending similarity score

### Requirement 7: Ingestion Log Tracking

**User Story:** As a team lead, I want to view ingestion activity logs so that I can monitor the health and progress of data ingestion.

#### Acceptance Criteria

1. WHEN a user requests the ingestion logs, THE Backend SHALL return a paginated list of Ingestion_Log entries ordered by timestamp descending, including status, source, Author, timestamps, and comment counts
2. WHEN a user filters ingestion logs by status or Author, THE Backend SHALL return only Ingestion_Log entries matching the specified criteria
3. WHEN a user requests a specific Ingestion_Log detail, THE Backend SHALL return the full log entry including error details if the status is "failed"
4. THE Frontend SHALL provide an Ingestion Logs page displaying log entries with status indicators, timestamps, and filtering controls

### Requirement 8: AI Model Configuration

**User Story:** As a user, I want to configure my own AI providers and assign models to specific usage types so that the System uses my personal API keys for embedding and processing, avoiding shared rate limits.

#### Acceptance Criteria

1. WHEN a user creates an AI_Model_Configuration, THE Backend SHALL persist the provider name, model identifier, encrypted API key, and usage type (embedding or processing) associated with the authenticated User
2. WHEN a user updates an AI_Model_Configuration, THE Backend SHALL persist the changes and apply the new configuration to subsequent operations of the specified usage type for that User
3. WHEN a user deletes an AI_Model_Configuration, THE Backend SHALL remove the configuration; if no active configuration remains for that usage type for the User, the System SHALL return a descriptive error when that usage type is needed
4. THE Backend SHALL support configuring AI providers including Gemini and OpenRouter
5. THE Backend SHALL store API keys in an encrypted format and never return plaintext API keys in API responses
6. WHEN the System requires an AI model for a specific usage type, THE Backend SHALL select the active AI_Model_Configuration for that usage type belonging to the currently authenticated User
7. IF no AI_Model_Configuration is set for a required usage type for the current User, THEN THE Backend SHALL return a descriptive error indicating the missing configuration
8. THE Frontend SHALL provide an AI Model Configuration page allowing users to add, edit, and remove their own AI_Model_Configurations, select usage types, and view which model is active for each usage type
9. A User's AI_Model_Configurations SHALL NOT be visible to or usable by other Users

### Requirement 9: Review Context Retrieval API

**User Story:** As a developer using an AI coding IDE, I want to retrieve relevant checklist items and guidelines for my PR so that I receive targeted review feedback without token explosion.

#### Acceptance Criteria

1. WHEN the Retrieval_API receives a POST request with a PR_Diff and file list, THE Retrieval_API SHALL compute an Embedding for the input context using the configured embedding AI_Model_Configuration
2. WHEN the context Embedding is computed, THE Retrieval_API SHALL perform a semantic similarity search against stored Checklist_Item and Guideline Embeddings and return the top-ranked results up to a configurable maximum count
3. WHEN optional language or repository context filters are provided, THE Retrieval_API SHALL apply the filters to narrow the candidate set before ranking
4. THE Retrieval_API SHALL return each result with the Checklist_Item or Guideline description, Severity, Category, tags, and associated References
5. THE Retrieval_API SHALL limit the total response payload size to prevent Token_Explosion, truncating lower-ranked results if the configurable token budget is exceeded
6. IF the Retrieval_API receives a request with an empty or missing PR_Diff and file list, THEN THE Retrieval_API SHALL return an HTTP 400 response with a descriptive validation error
7. IF the embedding AI_Model_Configuration is unavailable, THEN THE Retrieval_API SHALL return an HTTP 503 response indicating the service is temporarily unavailable
8. THE Retrieval_API SHALL respond within 3 seconds for typical requests containing up to 500 lines of PR_Diff

### Requirement 10: Prompt Generator

**User Story:** As a developer, I want to generate an optimized, copy-paste-friendly prompt containing relevant checklist items and guidelines for my PR so that I can use it directly in AI coding IDEs.

#### Acceptance Criteria

1. WHEN a user submits a PR number or branch name with optional repository context, THE Prompt_Generator SHALL invoke the Retrieval_API to fetch relevant Checklist_Items and Guidelines
2. WHEN relevant results are retrieved, THE Prompt_Generator SHALL compose a structured prompt containing: an instruction header for the AI IDE directing it to fetch the PR diff using git commands (e.g., git show, git diff), the relevant Checklist_Items with their descriptions and Severity, and the relevant Guidelines
3. THE Prompt_Generator SHALL format the output prompt for readability and copy-paste usability in AI coding IDEs (Cursor, Codex, Kiro, Antigravity)
4. THE Prompt_Generator SHALL limit the generated prompt length to stay within a configurable token budget to prevent Token_Explosion
5. WHEN the generated prompt exceeds the token budget, THE Prompt_Generator SHALL prioritize higher-Severity Checklist_Items and Guidelines and truncate lower-priority content
6. THE Frontend SHALL provide a Prompt Generator page with a form for PR number or branch name input, optional repository context, a generate button, and a formatted output area with a copy-to-clipboard action

### Requirement 11: Database Schema Design

**User Story:** As a developer, I want a clean, normalized database schema using PostgreSQL and Prisma ORM so that all system data is stored in a structured, queryable, and extensible format.

#### Acceptance Criteria

1. THE Backend SHALL use Prisma ORM to define and manage the PostgreSQL database schema
2. THE Backend SHALL define database models for: Users, Checklist_Items, References, Guidelines, Guideline_Sets, Authors, Ingestion_Logs, AI_Model_Configurations, Embeddings, and SMTP_Configuration
3. THE Backend SHALL store Embeddings as vector data in PostgreSQL using the pgvector extension for efficient similarity search
4. THE Backend SHALL define foreign key relationships between Checklist_Items and References, Guidelines and Guideline_Sets, Authors and Ingestion_Logs, Checklist_Items and Embeddings, AI_Model_Configurations and Users, and audit fields (createdBy/updatedBy) linking Checklist_Items, Guidelines, and Guideline_Sets to Users
5. THE Backend SHALL include database indexes on frequently queried fields including language tags, Category, Severity, and Author identifiers
6. THE Backend SHALL provide Prisma migration files for all schema changes and a seed script that populates the database with representative sample data

### Requirement 12: Frontend Architecture and UI Quality

**User Story:** As a user, I want a clean, consistent, and professional dashboard UI so that managing review intelligence feels like using a real SaaS product.

#### Acceptance Criteria

1. THE Frontend SHALL use Tailwind CSS for all styling with no inline styles
2. THE Frontend SHALL use shadcn/ui components as the primary component library
3. THE Frontend SHALL implement a centralized theme configuration so that visual changes propagate globally across all pages
4. THE Frontend SHALL provide a dashboard layout with a navigation sidebar linking to all management pages: Checklist Items, Guidelines, Authors, Ingestion Logs, AI Model Configuration, Prompt Generator, and (for admin users) User Management and SMTP Configuration
5. THE Frontend SHALL implement reusable UI primitives (data tables, forms, modals, status badges) shared across all pages
6. THE Frontend SHALL be responsive and usable on screen widths from 1024 pixels to 1920 pixels
7. THE Frontend SHALL provide a login page with email and password fields; there is no signup page — accounts are created by admins only
8. THE Frontend SHALL provide a User Management page (accessible only to admin users) displaying all users with their roles and account status, and a form to create new users (triggering an invitation email)
9. THE Frontend SHALL provide an SMTP Configuration page (accessible only to admin users) allowing the admin to set up and test the email sending configuration
10. THE Frontend SHALL provide an Account Setup page (accessible without authentication via invite token) where invited users set their password and activate their account

### Requirement 13: IDE and External Tool Integration Design

**User Story:** As a developer, I want the System's APIs to be consumable by AI coding IDEs, CLI tools, and future MCP-compatible systems so that review intelligence integrates into existing development workflows.

#### Acceptance Criteria

1. THE Backend SHALL expose all data operations as RESTful JSON APIs with consistent request and response formats
2. THE Backend SHALL include API versioning in the URL path (e.g., /api/v1/) to support future breaking changes without disrupting existing integrations
3. THE Backend SHALL return standardized error responses with an error code, a human-readable message, and an HTTP status code
4. THE Backend SHALL support API key-based authentication for external tool access to the Retrieval_API and Prompt_Generator endpoints
5. THE Backend SHALL include CORS configuration to allow requests from configured IDE extension origins

### Requirement 14: Documentation

**User Story:** As a developer onboarding to the project, I want comprehensive documentation so that I can understand the system architecture, set it up locally, and integrate with it.

#### Acceptance Criteria

1. THE System SHALL include a root README.md containing: a title and tagline, a problem statement, a solution overview, an architecture diagram description, a data flow diagram description, a "How It Works" section, a screens overview, getting started instructions, an IDE integration guide, and a future roadmap
2. THE System SHALL include a Backend README.md documenting the API endpoints, environment variables, and backend-specific setup instructions
3. THE System SHALL include a Frontend README.md documenting the component structure, theming approach, and frontend-specific setup instructions
4. THE System SHALL include API documentation describing all endpoints with request and response schemas, authentication requirements, and example payloads
5. THE System SHALL include local setup instructions covering PostgreSQL configuration, Prisma migration execution, environment variable setup, and application startup
6. THE System SHALL include deployment instructions for production environments

### Requirement 15: Seed Data and Local Development

**User Story:** As a developer, I want seed scripts and local setup instructions so that I can quickly bootstrap a working development environment with representative data.

#### Acceptance Criteria

1. THE Backend SHALL provide a Prisma seed script that populates the database with a default admin User, sample member Users, sample Authors, Checklist_Items with References, Guideline_Sets with Guidelines, and AI_Model_Configurations
2. THE Backend SHALL provide environment variable templates (.env.example) documenting all required and optional configuration values
3. WHEN a developer runs the seed script, THE Backend SHALL create a default admin User (email: admin@example.com), at least 2 sample member Users, at least 5 sample Checklist_Items, 2 Guideline_Sets with at least 3 Guidelines each, 2 sample Authors, and sample Ingestion_Logs

### Requirement 16: Future Extensibility

**User Story:** As an architect, I want the system designed for future extensibility so that features like AI chat, multi-repo support, and feedback loops can be added without major refactoring.

#### Acceptance Criteria

1. THE Backend SHALL organize code into modular service layers (ingestion, processing, retrieval, configuration) with clear interfaces between modules
2. THE Backend SHALL abstract AI model interactions behind a provider interface so that new AI providers (e.g., OpenAI, Anthropic) can be added by implementing the interface without modifying existing code
3. THE Backend SHALL design the database schema to support future multi-repository and multi-team isolation by including repository and team identifiers on relevant models
4. THE Backend SHALL design the Checklist_Item model to support future feedback tracking (usefulness ratings) by reserving schema fields for upvote and downvote counts
5. THE Backend SHALL design the Retrieval_API response format to support future dynamic AI model routing by including model metadata in the response

### Requirement 17: User Management

**User Story:** As an admin, I want to create and manage user accounts so that I can control who has access to the System and assign appropriate roles.

#### Acceptance Criteria

1. WHEN an admin submits a new user request with an email, name, and role (admin or member), THE Backend SHALL create a User record with an inactive status, generate a unique Invite_Token with an expiration time, and send an invitation email to the specified address using the configured SMTP settings
2. WHEN an admin requests the list of all Users, THE Backend SHALL return all User records including their email, name, role, account status (active/inactive), and creation timestamp
3. WHEN an admin updates a User's role or active status, THE Backend SHALL persist the changes immediately
4. WHEN an admin deactivates a User, THE Backend SHALL mark the User as inactive and invalidate any active sessions for that User
5. IF an admin attempts to create a User with an email that already exists, THEN THE Backend SHALL return a descriptive conflict error without creating a duplicate record
6. IF the SMTP_Configuration is not set up when an admin creates a user, THEN THE Backend SHALL return a descriptive error indicating that SMTP must be configured before inviting users
7. ONLY Users with the "admin" role SHALL be able to access User management endpoints; member Users SHALL receive an HTTP 403 response

### Requirement 18: Authentication

**User Story:** As a user, I want to log in with my email and password so that I can securely access the System.

#### Acceptance Criteria

1. WHEN a user submits valid email and password credentials on the login page, THE Backend SHALL authenticate the user, create a session (JWT-based), and return the session token
2. WHEN a user submits invalid credentials, THE Backend SHALL return an HTTP 401 response with a generic error message that does not reveal whether the email or password was incorrect
3. WHEN a user accesses any protected API endpoint, THE Backend SHALL verify the session token and reject requests with missing, expired, or invalid tokens with an HTTP 401 response
4. WHEN a user logs out, THE Backend SHALL invalidate the session token
5. THE Backend SHALL include the authenticated User's ID in the request context so that services can use it for audit trails and per-user configuration lookups
6. IF a User account is inactive, THEN THE Backend SHALL reject login attempts with an HTTP 403 response indicating the account is deactivated
7. THE Frontend SHALL redirect unauthenticated users to the login page and redirect authenticated users away from the login page to the dashboard

### Requirement 19: Invite-Based Account Setup

**User Story:** As an invited user, I want to set my password via an invitation link so that I can activate my account and start using the System.

#### Acceptance Criteria

1. WHEN an invited user clicks the invitation link, THE Frontend SHALL display an Account Setup page with fields for setting a password (and password confirmation)
2. WHEN the user submits a valid password on the Account Setup page, THE Backend SHALL hash and store the password, mark the User as active, invalidate the Invite_Token, create a session, and log the user in directly
3. IF the Invite_Token has expired, THEN THE Backend SHALL return a descriptive error and THE Frontend SHALL display a message indicating the invitation has expired and to contact an admin
4. IF the Invite_Token is invalid or already used, THEN THE Backend SHALL return an HTTP 400 response
5. THE Backend SHALL enforce password requirements: minimum 8 characters
6. WHEN an admin re-sends an invitation for an inactive User, THE Backend SHALL generate a new Invite_Token, invalidate the previous one, and send a new invitation email

### Requirement 20: SMTP Configuration

**User Story:** As an admin, I want to configure the system's email sending settings so that invitation emails can be sent to new users.

#### Acceptance Criteria

1. WHEN an admin submits SMTP configuration (host, port, username, password, sender email, sender name), THE Backend SHALL persist the configuration with the password stored in encrypted format
2. WHEN an admin updates the SMTP configuration, THE Backend SHALL persist the changes and use the new settings for subsequent email operations
3. WHEN an admin requests the current SMTP configuration, THE Backend SHALL return all fields except the plaintext password (return a masked indicator instead)
4. WHEN an admin triggers a test email, THE Backend SHALL attempt to send a test email using the current SMTP configuration and return success or failure with error details
5. ONLY Users with the "admin" role SHALL be able to access SMTP configuration endpoints; member Users SHALL receive an HTTP 403 response
6. THE Backend SHALL use the configured SMTP settings for all outgoing emails (invitation emails, test emails)
