# Implementation Plan: Review Intelligence System

## Overview

This plan implements the Review Intelligence System as a full-stack TypeScript application with a Node.js/Express backend, React/Vite frontend, PostgreSQL + pgvector database via Prisma ORM, and AI provider integrations (Gemini, OpenRouter). Tasks are ordered to build foundational layers first (project setup, database, auth), then core domain services, then the frontend, and finally documentation and seed data. Each task builds incrementally on previous work so there is no orphaned code.

## Tasks

- [x] 1. Project scaffolding, configuration, and shared utilities
  - [x] 1.1 Initialize monorepo structure with root `package.json` workspaces, `backend/` and `frontend/` directories, and shared TypeScript configuration
    - Create root `package.json` with workspaces for `backend` and `frontend`
    - Create `backend/package.json` with Express, Prisma, bcrypt, jsonwebtoken, fast-check, vitest, and other dependencies
    - Create `frontend/package.json` with React, Vite, Tailwind CSS, shadcn/ui, and other dependencies
    - Create `tsconfig.json` files for root, backend, and frontend
    - Create `backend/.env.example` with all required and optional environment variables
    - _Requirements: 11.1, 14.5, 15.2_

  - [x] 1.2 Implement backend configuration loader and CORS setup
    - Create `backend/src/config/index.ts` loading environment variables with defaults
    - Create `backend/src/config/cors.ts` with configurable CORS origins
    - _Requirements: 13.5_

  - [x] 1.3 Implement custom error classes and global error handler middleware
    - Create `backend/src/utils/errors.ts` with `AppError`, `ValidationError`, `NotFoundError`, `ConflictError`, `ForbiddenError`, `AIProviderError`, `ServiceUnavailableError`
    - Create `backend/src/middleware/errorHandler.ts` mapping custom errors to standardized JSON responses with `error.code`, `error.message`, `error.details`, and `status`
    - _Requirements: 13.3_

  - [ ]* 1.4 Write property test for standardized error response format
    - **Property 21: Standardized error response format**
    - **Validates: Requirements 13.3**

  - [x] 1.5 Implement encryption utility for API keys and SMTP passwords
    - Create `backend/src/utils/encryption.ts` with AES-256-GCM `encrypt` and `decrypt` functions
    - _Requirements: 8.5, 20.1_

  - [ ]* 1.6 Write property test for encryption round-trip and secrecy
    - **Property 16: Encryption round-trip and secrecy**
    - **Validates: Requirements 8.1, 8.5, 20.1, 20.3**

  - [x] 1.7 Implement token counter utility for token budget enforcement
    - Create `backend/src/utils/tokenCounter.ts` with `countTokens` and `truncateToFit` functions
    - _Requirements: 9.5, 10.4_

  - [x] 1.8 Implement JWT utility and password hashing utility
    - Create `backend/src/utils/jwt.ts` with `signToken` and `verifyToken` functions
    - Create `backend/src/utils/password.ts` with `hashPassword` and `comparePassword` using bcrypt
    - _Requirements: 18.1, 19.2_

  - [x] 1.9 Define shared TypeScript types for API requests/responses and domain models
    - Create `backend/src/types/api.ts` with `ApiErrorResponse`, request/response interfaces
    - Create `backend/src/types/domain.ts` with `Severity`, `Category`, `ExtractedInsight`, `RawCommentInput`, `ProcessingResult`, etc.
    - Create `backend/src/types/express.d.ts` augmenting Express Request with `user` property
    - _Requirements: 13.1_

  - [ ]* 1.10 Write unit tests for encryption, JWT, password, and token counter utilities
    - Test edge cases: empty strings, special characters, long keys, known token counts
    - _Requirements: 8.5, 18.1, 9.5_

- [x] 2. Database schema, Prisma setup, and Express server entry point
  - [x] 2.1 Create Prisma schema with all models, enums, relations, and pgvector extension
    - Create `backend/prisma/schema.prisma` with User, SmtpConfig, Author, ChecklistItem, Reference, GuidelineSet, Guideline, IngestionLog, AIModelConfig, Embedding, GuidelineEmbedding models
    - Include all enums: UserRole, Severity, Category, ChecklistItemSource, IngestionStatus, AIUsageType
    - Include pgvector extension, vector columns, unique constraints, indexes, cascade deletes, audit trail fields (createdById/updatedById), and future-proofing fields (repositoryId, teamId, upvoteCount, downvoteCount)
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 16.3, 16.4_

  - [x] 2.2 Generate Prisma migration and verify schema against PostgreSQL
    - Run `npx prisma migrate dev` to generate initial migration files
    - _Requirements: 11.6_

  - [x] 2.3 Create Express server entry point with middleware stack and route mounting
    - Create `backend/src/server.ts` with Express app, JSON body parsing, CORS, route mounting under `/api/v1/`, global error handler, and server startup
    - Create `backend/src/routes/index.ts` as route aggregator
    - _Requirements: 13.1, 13.2_

- [x] 3. Authentication and user management
  - [x] 3.1 Implement Auth Service with login, logout, account setup, and token verification
    - Create `backend/src/services/authService.ts` implementing login (email+password → JWT), logout (token invalidation), setupAccount (invite token → set password, activate, return JWT), and verifyToken
    - Return generic error messages on invalid credentials (no email/password leakage)
    - Reject inactive accounts with 403
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.6, 19.2, 19.3, 19.4, 19.5_

  - [x] 3.2 Implement auth middleware (JWT session), role-based access control middleware, and API key auth middleware
    - Create `backend/src/middleware/auth.ts` verifying JWT and attaching `req.user`
    - Create `backend/src/middleware/requireRole.ts` checking user role, returning 403 for unauthorized roles
    - Create `backend/src/middleware/apiKeyAuth.ts` for external tool access to Retrieval API and Prompt Generator
    - Create `backend/src/middleware/validation.ts` for request validation
    - _Requirements: 18.3, 18.5, 17.7, 13.4_

  - [ ]* 3.3 Write property tests for authentication and authorization
    - **Property 23: Session authentication enforcement**
    - **Property 24: Login credential validation**
    - **Property 25: Role-based access control enforcement**
    - **Property 22: API key authentication enforcement for external tools**
    - **Validates: Requirements 18.1, 18.2, 18.3, 18.6, 17.7, 20.5, 13.4**

  - [x] 3.4 Implement SMTP Service for email configuration and sending
    - Create `backend/src/services/smtpService.ts` with getConfig (masked password), upsertConfig (encrypted password), sendTestEmail, and sendInviteEmail
    - _Requirements: 20.1, 20.2, 20.3, 20.4, 20.6_

  - [ ]* 3.5 Write property test for SMTP configuration persistence round-trip
    - **Property 31: SMTP configuration persistence round-trip**
    - **Validates: Requirements 20.1, 20.2, 20.3**

  - [x] 3.6 Implement User Service with create (invite flow), list, update, and re-invite
    - Create `backend/src/services/userService.ts` with createUser (generate invite token, send email via SMTP), listUsers, updateUser (role/status), resendInvite (new token, invalidate old)
    - Enforce: SMTP must be configured before inviting, email uniqueness, admin-only access
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5, 17.6_

  - [ ]* 3.7 Write property tests for user management and invite flow
    - **Property 26: Invite-based account setup round-trip**
    - **Property 27: Invalid account setup rejection**
    - **Property 28: Invite token regeneration**
    - **Property 32: User update persistence**
    - **Validates: Requirements 19.2, 19.3, 19.4, 19.5, 19.6, 17.3, 17.4**

  - [x] 3.8 Create auth routes, user management routes, and SMTP config routes
    - Create `backend/src/routes/v1/auth.ts` with POST /login, POST /logout, POST /setup, GET /me
    - Create `backend/src/routes/v1/users.ts` with GET /, POST /, PUT /:id, POST /:id/reinvite (admin-only)
    - Create `backend/src/routes/v1/smtpConfig.ts` with GET /, PUT /, POST /test (admin-only)
    - Wire routes into the route aggregator
    - _Requirements: 18.1, 18.4, 17.1, 17.2, 17.3, 20.1, 20.4, 20.5_

- [x] 4. Checkpoint — Verify foundation
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. AI provider layer
  - [x] 5.1 Implement AI provider interface and Gemini provider
    - Create `backend/src/providers/aiProvider.ts` with `AIProvider` interface (generateEmbedding, extractInsight)
    - Create `backend/src/providers/geminiProvider.ts` implementing the interface for Gemini API
    - _Requirements: 16.2, 8.4_

  - [x] 5.2 Implement OpenRouter provider
    - Create `backend/src/providers/openRouterProvider.ts` implementing the AIProvider interface for OpenRouter API
    - _Requirements: 16.2, 8.4_

  - [x] 5.3 Implement AI Config Service with per-user config management and provider factory
    - Create `backend/src/services/aiConfigService.ts` with CRUD for AI model configs, active config selection per user per usage type, and provider instantiation
    - Encrypt API keys on create/update, never return plaintext keys in responses
    - _Requirements: 8.1, 8.2, 8.3, 8.5, 8.6, 8.7, 8.9_

  - [x] 5.4 Create AI model config routes
    - Create `backend/src/routes/v1/aiModelConfigs.ts` with GET /, POST /, PUT /:id, DELETE /:id (session-authenticated, scoped to current user)
    - _Requirements: 8.1, 8.2, 8.3, 8.8_

  - [ ]* 5.5 Write property test for per-user AI model config isolation
    - **Property 29: Per-user AI model config isolation**
    - **Validates: Requirements 8.6, 8.9**

- [x] 6. Author management and ingestion infrastructure
  - [x] 6.1 Implement Author Service with CRUD operations
    - Create `backend/src/services/authorService.ts` with createAuthor (unique username+platform), deleteAuthor, listAuthors (with ingestion status and comment counts)
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

  - [ ]* 6.2 Write property tests for author management
    - **Property 1: Entity creation round-trip** (Author portion)
    - **Property 2: Uniqueness constraints prevent duplicates** (Author portion)
    - **Property 3: Invalid input rejection with field-level errors** (Author portion)
    - **Validates: Requirements 1.1, 1.4, 1.5**

  - [x] 6.3 Create author routes
    - Create `backend/src/routes/v1/authors.ts` with POST /, GET /, DELETE /:id (session-authenticated)
    - _Requirements: 1.1, 1.2, 1.3_

  - [x] 6.4 Implement Ingestion Log tracking service
    - Create ingestion log query methods in `backend/src/services/ingestionService.ts`: listLogs (paginated, filterable by status/author), getLogDetail
    - _Requirements: 7.1, 7.2, 7.3_

  - [x] 6.5 Create ingestion log routes
    - Create `backend/src/routes/v1/ingestionLogs.ts` with GET / (paginated, filterable), GET /:id (session-authenticated)
    - _Requirements: 7.1, 7.2, 7.3_

  - [ ]* 6.6 Write property test for ingestion log temporal ordering
    - **Property 15: Ingestion log temporal ordering**
    - **Validates: Requirements 7.1**

- [x] 7. Comment processing pipeline
  - [x] 7.1 Implement comment normalization function
    - Create normalization logic in `backend/src/services/processingPipeline.ts`: trim whitespace, remove bot-generated content markers, standardize formatting
    - _Requirements: 4.1_

  - [ ]* 7.2 Write property test for comment normalization idempotence
    - **Property 7: Comment normalization is idempotent and removes bot markers**
    - **Validates: Requirements 4.1**

  - [x] 7.3 Implement full processing pipeline (normalize → extract → embed → deduplicate → persist)
    - Extend `backend/src/services/processingPipeline.ts` with `processComment` method: normalize text, call AI provider to extract insight (severity, category, languages, filePatterns), compute embedding, compare against existing embeddings for deduplication (configurable similarity threshold), create new ChecklistItem or add Reference to existing
    - Implement retry logic for AI provider errors (max 3 retries with exponential backoff)
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7_

  - [ ]* 7.4 Write property test for deduplication correctness
    - **Property 8: Deduplication correctness**
    - **Validates: Requirements 4.4, 4.5, 4.6**

- [x] 8. Webhook and historical ingestion
  - [x] 8.1 Implement webhook handler with signature verification and payload extraction
    - Create `backend/src/routes/v1/webhooks.ts` with POST /:platform endpoint
    - Implement signature verification (return 401 on failure), payload validation (return 400 on invalid format), async processing (acknowledge within 5 seconds, process asynchronously)
    - Create ingestion log entries for each webhook event
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

  - [ ]* 8.2 Write property tests for webhook handling
    - **Property 4: Webhook payload extraction preserves data**
    - **Property 5: Invalid webhook payload rejection**
    - **Property 6: Webhook signature verification**
    - **Validates: Requirements 3.2, 3.4, 3.5**

  - [x] 8.3 Implement background job queue and historical ingestion job
    - Create `backend/src/jobs/jobQueue.ts` with simple in-memory job queue manager
    - Create `backend/src/jobs/historicalIngestion.ts` with job that fetches all historical PR comments for an author, updates ingestion log progress, handles rate limits (pause/resume), and passes comments to processing pipeline
    - Wire author creation to enqueue historical ingestion job
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6_

- [x] 9. Checkpoint — Verify ingestion pipeline
  - Ensure all tests pass, ask the user if questions arise.

- [x] 10. Checklist item management
  - [x] 10.1 Implement Checklist Item Service with full CRUD, reference management, and search
    - Create `backend/src/services/checklistItemService.ts` with: create (manual source, compute embedding, record createdBy), update (recompute embedding, record updatedBy), delete (cascade references + embedding), getById (full detail with references), list (paginated, filterable by language/category/severity/fileType/source), addReference, removeReference
    - Implement text search (description contains search term)
    - Implement semantic search (compute query embedding using user's embedding config, cosine similarity against stored embeddings, return error if no embedding config)
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11_

  - [x] 10.2 Create checklist item routes
    - Create `backend/src/routes/v1/checklistItems.ts` with GET / (paginated, filterable, text search), GET /:id, POST / (manual create), PUT /:id, DELETE /:id, POST /:id/references, DELETE /:id/references/:refId, POST /semantic-search
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10_

  - [ ]* 10.3 Write property tests for checklist item management
    - **Property 1: Entity creation round-trip** (ChecklistItem portion)
    - **Property 9: Reference management preserves sibling references**
    - **Property 10: Pagination completeness and consistency**
    - **Property 11: Update persistence and re-embedding**
    - **Property 12: Filter correctness** (ChecklistItem portion)
    - **Property 13: Text search inclusion**
    - **Property 13a: Semantic search ranking**
    - **Property 30: Audit trail correctness** (ChecklistItem portion)
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.5, 5.7, 5.8, 5.9, 5.10, 5.11**

- [x] 11. Guidelines management
  - [x] 11.1 Implement Guideline Service with GuidelineSet and Guideline CRUD, embeddings, and search
    - Create `backend/src/services/guidelineService.ts` with: createSet (unique name, record createdBy), updateSet (record updatedBy), deleteSet (cascade guidelines + embeddings), addGuideline (compute embedding, record createdBy), updateGuideline (recompute embedding, record updatedBy), deleteGuideline
    - Implement semantic search on guidelines (compute query embedding, cosine similarity)
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.8_

  - [x] 11.2 Create guideline set and guideline routes
    - Create `backend/src/routes/v1/guidelineSets.ts` with GET /, POST /, PUT /:id, DELETE /:id, POST /:id/guidelines
    - Create `backend/src/routes/v1/guidelines.ts` with PUT /:id, DELETE /:id, POST /semantic-search
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.7, 6.8_

  - [ ]* 11.3 Write property tests for guidelines management
    - **Property 1: Entity creation round-trip** (GuidelineSet portion)
    - **Property 2: Uniqueness constraints prevent duplicates** (GuidelineSet portion)
    - **Property 14: Guideline creation with embedding association**
    - **Property 30: Audit trail correctness** (Guideline/GuidelineSet portion)
    - **Validates: Requirements 6.1, 6.2, 6.6**

- [x] 12. Retrieval API and Prompt Generator
  - [x] 12.1 Implement Retrieval Service with semantic search, filtering, ranking, and token budget enforcement
    - Create `backend/src/services/retrievalService.ts` with `retrieve` method: compute context embedding from diff+files, semantic similarity search against ChecklistItem and Guideline embeddings, apply language/repository filters, rank by similarity, enforce token budget (truncate lower-ranked results), return results with descriptions, severity, category, tags, references
    - Return 400 for empty/missing diff+files, 503 if embedding config unavailable
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8_

  - [x] 12.2 Create retrieval route
    - Create `backend/src/routes/v1/retrieval.ts` with POST / (API key authenticated)
    - _Requirements: 9.1, 13.4_

  - [ ]* 12.3 Write property tests for retrieval
    - **Property 17: Retrieval ranking and response completeness**
    - **Property 18: Retrieval token budget enforcement**
    - **Property 12: Filter correctness** (Retrieval portion)
    - **Validates: Requirements 9.2, 9.4, 9.5, 9.3**

  - [x] 12.4 Implement Prompt Service with prompt composition and token budget enforcement
    - Create `backend/src/services/promptService.ts` with `generatePrompt` method: invoke retrieval service, compose structured prompt with instruction header (directing AI IDE to fetch diff via git commands), checklist items with descriptions and severity, guidelines, enforce token budget (prioritize higher severity on truncation)
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5_

  - [x] 12.5 Create prompt generator route
    - Create `backend/src/routes/v1/promptGenerator.ts` with POST / (session-authenticated)
    - _Requirements: 10.1_

  - [ ]* 12.6 Write property tests for prompt generation
    - **Property 19: Prompt composition completeness**
    - **Property 20: Prompt priority-based token budget enforcement**
    - **Validates: Requirements 10.2, 10.4, 10.5**

- [x] 13. Checkpoint — Verify complete backend API
  - Ensure all tests pass, ask the user if questions arise.

- [x] 14. Frontend foundation and authentication pages
  - [x] 14.1 Set up Vite + React project with Tailwind CSS, shadcn/ui, and centralized theme
    - Configure `frontend/tailwind.config.ts` with theme tokens
    - Create `frontend/src/styles/globals.css` with Tailwind directives and theme variables
    - Install and configure shadcn/ui components
    - _Requirements: 12.1, 12.2, 12.3_

  - [x] 14.2 Implement API client and auth context
    - Create `frontend/src/lib/api.ts` with Axios/fetch client that attaches JWT to requests
    - Create `frontend/src/hooks/useAuth.ts` with auth context (login, logout, current user, role checks)
    - Create `frontend/src/hooks/useApi.ts` with data fetching hook
    - Create `frontend/src/lib/utils.ts` with shared utility functions
    - _Requirements: 18.1, 18.7_

  - [x] 14.3 Implement reusable UI primitives
    - Create `frontend/src/components/shared/DataTable.tsx` (sortable, paginated data table)
    - Create `frontend/src/components/shared/StatusBadge.tsx` (color-coded status indicators)
    - Create `frontend/src/components/shared/ConfirmDialog.tsx` (confirmation modal)
    - Create `frontend/src/components/shared/Pagination.tsx` (page navigation controls)
    - _Requirements: 12.5_

  - [x] 14.4 Implement dashboard layout with sidebar navigation
    - Create `frontend/src/components/layout/DashboardLayout.tsx` with sidebar and content area
    - Create `frontend/src/components/layout/Sidebar.tsx` with navigation links to all pages (Checklist Items, Guidelines, Authors, Ingestion Logs, AI Model Config, Prompt Generator, and admin-only User Management and SMTP Config)
    - Create `frontend/src/components/layout/Header.tsx` with user info and logout
    - _Requirements: 12.4, 12.6_

  - [x] 14.5 Implement protected route and admin route wrappers
    - Create `frontend/src/components/auth/ProtectedRoute.tsx` redirecting unauthenticated users to login
    - Create `frontend/src/components/auth/AdminRoute.tsx` redirecting non-admin users
    - _Requirements: 18.7, 17.7_

  - [x] 14.6 Implement Login page and Account Setup page
    - Create `frontend/src/pages/LoginPage.tsx` with email and password fields (no signup link)
    - Create `frontend/src/pages/AccountSetupPage.tsx` with password and confirmation fields, accessible via invite token URL
    - _Requirements: 12.7, 12.10, 19.1_

  - [x] 14.7 Set up React Router with all routes in App.tsx
    - Create `frontend/src/App.tsx` with routes for login, account setup, and all dashboard pages wrapped in ProtectedRoute/AdminRoute as appropriate
    - Create `frontend/src/main.tsx` as entry point
    - _Requirements: 12.4, 18.7_

  - [ ]* 14.8 Write frontend component tests for auth and shared primitives
    - Test DataTable, StatusBadge, Pagination, ProtectedRoute, AdminRoute rendering
    - Test LoginPage and AccountSetupPage form behavior
    - _Requirements: 12.5, 12.7, 12.10_

- [x] 15. Frontend management pages
  - [x] 15.1 Implement Authors management page
    - Create `frontend/src/pages/AuthorsPage.tsx` with add author form (username, platform) and list view with delete action
    - _Requirements: 1.6_

  - [x] 15.2 Implement Checklist Items list page with filtering, search, and pagination
    - Create `frontend/src/pages/ChecklistItemsPage.tsx` with data table, filters (language, category, severity, file type, source), text/semantic search toggle, pagination, and create form with custom references
    - _Requirements: 5.12_

  - [x] 15.3 Implement Checklist Item detail page
    - Create `frontend/src/pages/ChecklistItemDetailPage.tsx` showing full item with all references, metadata, edit controls, and add/remove reference actions
    - _Requirements: 5.12_

  - [x] 15.4 Implement Guidelines management page
    - Create `frontend/src/pages/GuidelinesPage.tsx` with GuidelineSet CRUD, Guideline CRUD within sets, and text/semantic search toggle
    - _Requirements: 6.7_

  - [x] 15.5 Implement Ingestion Logs page
    - Create `frontend/src/pages/IngestionLogsPage.tsx` with data table, status indicators, timestamp display, and filtering by status/author
    - _Requirements: 7.4_

  - [x] 15.6 Implement AI Model Configuration page
    - Create `frontend/src/pages/AIModelConfigPage.tsx` with add/edit/remove AI model configs, provider selection (Gemini, OpenRouter), usage type selection (embedding, processing), and active model display per usage type
    - _Requirements: 8.8_

  - [x] 15.7 Implement Prompt Generator page
    - Create `frontend/src/pages/PromptGeneratorPage.tsx` with PR number/branch name input, optional repository context, generate button, formatted output area, and copy-to-clipboard action
    - _Requirements: 10.6_

  - [x] 15.8 Implement User Management page (admin only)
    - Create `frontend/src/pages/UserManagementPage.tsx` with user list (email, name, role, status), create user form (triggers invitation email), and role/status update controls
    - _Requirements: 12.8_

  - [x] 15.9 Implement SMTP Configuration page (admin only)
    - Create `frontend/src/pages/SmtpConfigPage.tsx` with SMTP settings form (host, port, username, password, sender email, sender name) and test email button
    - _Requirements: 12.9_

  - [ ]* 15.10 Write frontend page tests
    - Test rendering and API interaction for all management pages
    - _Requirements: 12.4, 12.5_

- [x] 16. Checkpoint — Verify full-stack integration
  - Ensure all tests pass, ask the user if questions arise.

- [x] 17. Seed data script
  - [x] 17.1 Create Prisma seed script with representative sample data
    - Create `backend/prisma/seed.ts` populating: default admin user (admin@example.com), at least 2 sample member users, at least 5 sample ChecklistItems with References, 2 GuidelineSets with at least 3 Guidelines each, 2 sample Authors, sample IngestionLogs, and sample AIModelConfigs
    - Wire seed script in `backend/package.json` prisma config
    - _Requirements: 11.6, 15.1, 15.3_

- [x] 18. Documentation
  - [x] 18.1 Create root README.md
    - Write title, tagline, problem statement, solution overview, architecture diagram description, data flow description, "How It Works" section, screens overview, getting started instructions, IDE integration guide, and future roadmap
    - _Requirements: 14.1_

  - [x] 18.2 Create backend README.md
    - Document API endpoints, environment variables, backend-specific setup instructions, Prisma migration execution, and seed script usage
    - _Requirements: 14.2_

  - [x] 18.3 Create frontend README.md
    - Document component structure, theming approach, and frontend-specific setup instructions
    - _Requirements: 14.3_

  - [x] 18.4 Create API documentation
    - Create `docs/api.md` describing all endpoints with request/response schemas, authentication requirements, and example payloads
    - Create `docs/architecture.md` with architecture overview
    - Create `docs/deployment.md` with production deployment instructions
    - _Requirements: 14.4, 14.5, 14.6_

- [x] 19. Final checkpoint — Verify complete system
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- **Code style: Write clean code with minimal comments. Only add comments for complex logic that isn't self-explanatory, non-obvious implementation decisions (explain "why" not "what"), or tricky code blocks where intent isn't clear from the code itself. No trivial comments like `// Create user` or `// Return response`.**
- Tasks marked with `*` are optional and can be skipped for faster MVP — come back to tests later
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation at key milestones
- Property tests validate universal correctness properties from the design document
- Unit and integration tests validate specific examples and edge cases
- The backend uses TypeScript throughout with Node.js/Express
- The frontend uses TypeScript with React/Vite, Tailwind CSS, and shadcn/ui
- AI providers: Gemini and OpenRouter (no local provider)
- AI usage types: embedding and processing (no retrieval type)
- User roles: admin and member with JWT auth and invite-based account setup
