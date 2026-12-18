# Design Document: Review Intelligence System

## Overview

The Review Intelligence System is a full-stack application that captures, structures, and retrieves knowledge from code review comments. It transforms scattered PR feedback into a searchable, reusable knowledge base of checklist items and coding guidelines, optimized for consumption by AI coding IDEs.

The system follows a three-stage data flow:

1. **Ingestion** — Historical scraping and real-time webhooks collect raw PR comments from source control platforms.
2. **Processing** — An AI-powered pipeline normalizes comments, extracts structured review insights, computes semantic embeddings, deduplicates against existing items, and persists checklist items with references.
3. **Retrieval** — A semantic search API accepts PR diffs and returns ranked, token-budget-aware checklist items and guidelines for use in AI coding IDEs and a prompt generator UI.

The system includes user authentication with role-based access control (admin/member), invite-based account setup, per-user AI model configurations, and audit trails on key entities. The frontend provides a management dashboard for curating checklist items, guidelines, authors, ingestion logs, AI model configuration, prompt generation, user management (admin only), and SMTP configuration (admin only).

### Key Design Decisions

- **Monorepo structure**: Backend (Node.js/Express) and frontend (React/Vite) live in a single repository with shared types.
- **PostgreSQL + pgvector**: Single database handles both relational data and vector similarity search, avoiding a separate vector database.
- **Prisma ORM**: Type-safe database access with migration management and seed scripts.
- **Provider abstraction**: AI model interactions are behind a provider interface, supporting Gemini and OpenRouter without code changes. The provider interface is designed so that additional providers (e.g., OpenAI, Anthropic, local models) can be added in the future by implementing the same interface.
- **Per-user AI model configs**: Each user manages their own API keys and model configurations. This avoids shared rate limits — when the system calls an AI model, it uses the current authenticated user's configured model for that usage type.
- **Invite-only accounts**: No self-service signup. Admins create users, and the system sends an invitation email with a link to set a password. This keeps access controlled.
- **Session/JWT authentication**: Simple JWT-based auth with role checks. Admin-only routes are protected by role middleware.
- **Async ingestion**: Historical scraping runs as background jobs with progress tracking; webhooks acknowledge immediately and process asynchronously.
- **Token budget enforcement**: Both the Retrieval API and Prompt Generator enforce configurable token limits to prevent token explosion.

## Architecture

### High-Level Architecture

```mermaid
graph TB
    subgraph External
        SCP[Source Control Platform<br/>GitHub/GitLab]
        IDE[AI Coding IDEs<br/>Cursor/Codex/Kiro]
        SMTP[SMTP Server<br/>Email Delivery]
    end

    subgraph Frontend["Frontend (React + Vite)"]
        LoginPage[Login Page]
        AccountSetup[Account Setup Page]
        Dashboard[Dashboard Layout]
        Pages[Management Pages]
        AdminPages[Admin Pages<br/>User Mgmt / SMTP Config]
        PromptGen[Prompt Generator Page]
    end

    subgraph Backend["Backend (Node.js + Express)"]
        API[REST API Layer<br/>/api/v1/]
        AuthMW[Auth Middleware<br/>JWT + Role Check]
        APIKeyAuth[API Key Auth Middleware]
        
        subgraph Services
            UserSvc[User Service]
            AuthSvc[Auth Service]
            SmtpSvc[SMTP Service]
            AuthorSvc[Author Service]
            IngestionSvc[Ingestion Service]
            ProcessingSvc[Processing Pipeline]
            ChecklistSvc[Checklist Service]
            GuidelineSvc[Guideline Service]
            RetrievalSvc[Retrieval Service]
            PromptSvc[Prompt Service]
            ConfigSvc[AI Config Service]
        end

        subgraph Providers["AI Provider Layer"]
            ProviderInterface[AI Provider Interface]
            Gemini[Gemini Provider]
            OpenRouter[OpenRouter Provider]
        end

        WebhookHandler[Webhook Handler]
        JobQueue[Background Job Queue]
    end

    subgraph Database["PostgreSQL + pgvector"]
        Tables[(Relational Tables)]
        Vectors[(Vector Embeddings)]
    end

    SCP -->|Webhooks| WebhookHandler
    SCP -->|API Scraping| IngestionSvc
    IDE -->|Retrieval API| APIKeyAuth
    LoginPage -->|POST /auth/login| API
    AccountSetup -->|POST /auth/setup| API
    Frontend -->|HTTP| AuthMW
    AuthMW --> API
    API --> Services
    UserSvc -->|Send Invite| SmtpSvc
    SmtpSvc -->|SMTP| SMTP
    Services --> ProviderInterface
    ProviderInterface --> Gemini
    ProviderInterface --> OpenRouter
    Services --> Tables
    Services --> Vectors
    WebhookHandler --> ProcessingSvc
    JobQueue --> IngestionSvc
```

### Data Flow: Ingestion to Retrieval

```mermaid
sequenceDiagram
    participant SCP as Source Control
    participant WH as Webhook Handler
    participant ING as Ingestion Service
    participant PP as Processing Pipeline
    participant AI as AI Provider
    participant DB as PostgreSQL
    participant VEC as pgvector

    Note over SCP,VEC: Ingestion Flow
    SCP->>WH: PR Comment Event (POST)
    WH->>WH: Validate signature & payload
    WH-->>SCP: 200 OK (acknowledge)
    WH->>PP: Enqueue comment for processing

    PP->>PP: Normalize text
    PP->>AI: Extract insight (processing model)
    AI-->>PP: Structured insight + tags
    PP->>AI: Compute embedding (embedding model)
    AI-->>PP: Vector embedding
    PP->>VEC: Similarity search (threshold check)
    VEC-->>PP: Similar items (if any)
    
    alt Duplicate found
        PP->>DB: Add Reference to existing ChecklistItem
    else No duplicate
        PP->>DB: Create new ChecklistItem + Reference
        PP->>VEC: Store embedding
    end

    Note over SCP,VEC: Retrieval Flow
    participant IDE as AI IDE
    IDE->>DB: POST /api/v1/retrieval (diff + files)
    DB->>AI: Compute context embedding
    AI-->>DB: Vector
    DB->>VEC: Semantic similarity search
    VEC-->>DB: Ranked results
    DB-->>IDE: Token-budget-limited response
```

### Project Structure

```
review-intelligence-system/
├── backend/
│   ├── src/
│   │   ├── server.ts                  # Express app entry point
│   │   ├── config/                    # App configuration
│   │   │   ├── index.ts               # Config loader
│   │   │   └── cors.ts                # CORS configuration
│   │   ├── middleware/
│   │   │   ├── auth.ts                # JWT session authentication
│   │   │   ├── requireRole.ts         # Role-based access control (admin/member)
│   │   │   ├── apiKeyAuth.ts          # API key authentication for external tools
│   │   │   ├── errorHandler.ts        # Global error handler
│   │   │   └── validation.ts          # Request validation
│   │   ├── routes/
│   │   │   ├── v1/
│   │   │   │   ├── auth.ts            # Login, logout, account setup
│   │   │   │   ├── users.ts           # User management (admin only)
│   │   │   │   ├── smtpConfig.ts      # SMTP configuration (admin only)
│   │   │   │   ├── authors.ts
│   │   │   │   ├── checklistItems.ts
│   │   │   │   ├── guidelines.ts
│   │   │   │   ├── guidelineSets.ts
│   │   │   │   ├── ingestionLogs.ts
│   │   │   │   ├── aiModelConfigs.ts
│   │   │   │   ├── retrieval.ts
│   │   │   │   ├── promptGenerator.ts
│   │   │   │   └── webhooks.ts
│   │   │   └── index.ts               # Route aggregator
│   │   ├── services/
│   │   │   ├── userService.ts         # User CRUD, invite token generation
│   │   │   ├── authService.ts         # Login, session management, password hashing
│   │   │   ├── smtpService.ts         # SMTP config CRUD, email sending
│   │   │   ├── authorService.ts
│   │   │   ├── ingestionService.ts
│   │   │   ├── processingPipeline.ts
│   │   │   ├── checklistItemService.ts
│   │   │   ├── guidelineService.ts
│   │   │   ├── retrievalService.ts
│   │   │   ├── promptService.ts
│   │   │   └── aiConfigService.ts
│   │   ├── providers/
│   │   │   ├── aiProvider.ts          # Provider interface
│   │   │   ├── geminiProvider.ts
│   │   │   └── openRouterProvider.ts
│   │   ├── jobs/
│   │   │   ├── jobQueue.ts            # Job queue manager
│   │   │   └── historicalIngestion.ts  # Historical scraping job
│   │   ├── utils/
│   │   │   ├── encryption.ts          # API key / SMTP password encryption
│   │   │   ├── tokenCounter.ts        # Token budget utilities
│   │   │   ├── jwt.ts                 # JWT sign/verify utilities
│   │   │   ├── password.ts            # Password hashing (bcrypt)
│   │   │   └── errors.ts              # Custom error classes
│   │   └── types/
│   │       ├── api.ts                 # API request/response types
│   │       ├── domain.ts              # Domain model types
│   │       └── express.d.ts           # Express request augmentation (req.user)
│   ├── prisma/
│   │   ├── schema.prisma
│   │   ├── migrations/
│   │   └── seed.ts
│   ├── .env.example
│   ├── package.json
│   └── tsconfig.json
├── frontend/
│   ├── src/
│   │   ├── App.tsx
│   │   ├── main.tsx
│   │   ├── components/
│   │   │   ├── layout/
│   │   │   │   ├── DashboardLayout.tsx
│   │   │   │   ├── Sidebar.tsx
│   │   │   │   └── Header.tsx
│   │   │   ├── auth/
│   │   │   │   ├── ProtectedRoute.tsx     # Redirects to login if unauthenticated
│   │   │   │   └── AdminRoute.tsx         # Redirects if not admin role
│   │   │   ├── ui/                    # shadcn/ui components
│   │   │   └── shared/
│   │   │       ├── DataTable.tsx
│   │   │       ├── StatusBadge.tsx
│   │   │       ├── ConfirmDialog.tsx
│   │   │       └── Pagination.tsx
│   │   ├── pages/
│   │   │   ├── LoginPage.tsx
│   │   │   ├── AccountSetupPage.tsx
│   │   │   ├── ChecklistItemsPage.tsx
│   │   │   ├── ChecklistItemDetailPage.tsx
│   │   │   ├── GuidelinesPage.tsx
│   │   │   ├── AuthorsPage.tsx
│   │   │   ├── IngestionLogsPage.tsx
│   │   │   ├── AIModelConfigPage.tsx
│   │   │   ├── PromptGeneratorPage.tsx
│   │   │   ├── UserManagementPage.tsx     # Admin only
│   │   │   └── SmtpConfigPage.tsx         # Admin only
│   │   ├── hooks/
│   │   │   ├── useApi.ts
│   │   │   └── useAuth.ts            # Auth context, login/logout, role checks
│   │   ├── lib/
│   │   │   ├── api.ts                 # API client (attaches JWT to requests)
│   │   │   └── utils.ts
│   │   └── styles/
│   │       └── globals.css            # Tailwind + theme config
│   ├── package.json
│   ├── tailwind.config.ts
│   ├── vite.config.ts
│   └── tsconfig.json
├── docs/
│   ├── api.md
│   ├── architecture.md
│   └── deployment.md
├── README.md
└── package.json                       # Workspace root
```

## Components and Interfaces

### 1. REST API Layer

The API layer exposes all operations under `/api/v1/` with consistent JSON request/response formats.

**Route Structure:**

| Method | Endpoint | Description | Auth |
|--------|----------|-------------|------|
| POST | /api/v1/auth/login | Authenticate user, return JWT | None |
| POST | /api/v1/auth/logout | Invalidate session | Session |
| POST | /api/v1/auth/setup | Set password via invite token | None (token) |
| GET | /api/v1/auth/me | Get current authenticated user | Session |
| GET | /api/v1/users | List all users | Session (Admin) |
| POST | /api/v1/users | Create user + send invite | Session (Admin) |
| PUT | /api/v1/users/:id | Update user role/status | Session (Admin) |
| POST | /api/v1/users/:id/reinvite | Re-send invitation email | Session (Admin) |
| GET | /api/v1/smtp-config | Get SMTP configuration (masked password) | Session (Admin) |
| PUT | /api/v1/smtp-config | Create or update SMTP configuration | Session (Admin) |
| POST | /api/v1/smtp-config/test | Send test email | Session (Admin) |
| POST | /api/v1/authors | Create author | Session |
| GET | /api/v1/authors | List authors | Session |
| DELETE | /api/v1/authors/:id | Delete author | Session |
| GET | /api/v1/checklist-items | List checklist items (paginated, filterable, text search) | Session |
| GET | /api/v1/checklist-items/:id | Get checklist item detail | Session |
| POST | /api/v1/checklist-items/semantic-search | Semantic search checklist items | Session |
| POST | /api/v1/checklist-items | Create checklist item (manual) | Session |
| PUT | /api/v1/checklist-items/:id | Update checklist item | Session |
| DELETE | /api/v1/checklist-items/:id | Delete checklist item | Session |
| POST | /api/v1/checklist-items/:id/references | Add reference to item | Session |
| DELETE | /api/v1/checklist-items/:id/references/:refId | Remove reference | Session |
| GET | /api/v1/guideline-sets | List guideline sets | Session |
| POST | /api/v1/guideline-sets | Create guideline set | Session |
| PUT | /api/v1/guideline-sets/:id | Update guideline set | Session |
| DELETE | /api/v1/guideline-sets/:id | Delete guideline set (cascades) | Session |
| POST | /api/v1/guideline-sets/:id/guidelines | Add guideline | Session |
| PUT | /api/v1/guidelines/:id | Update guideline | Session |
| DELETE | /api/v1/guidelines/:id | Delete guideline | Session |
| POST | /api/v1/guidelines/semantic-search | Semantic search guidelines | Session |
| GET | /api/v1/ingestion-logs | List ingestion logs (paginated, filterable) | Session |
| GET | /api/v1/ingestion-logs/:id | Get ingestion log detail | Session |
| GET | /api/v1/ai-model-configs | List AI model configs | Session |
| POST | /api/v1/ai-model-configs | Create AI model config | Session |
| PUT | /api/v1/ai-model-configs/:id | Update AI model config | Session |
| DELETE | /api/v1/ai-model-configs/:id | Delete AI model config | Session |
| POST | /api/v1/retrieval | Retrieve relevant items for PR | API Key |
| POST | /api/v1/prompt-generator | Generate prompt for PR | Session |
| POST | /api/v1/webhooks/:platform | Receive webhook events | Signature |

**Standardized Error Response:**

```typescript
interface ApiErrorResponse {
  error: {
    code: string;          // Machine-readable error code, e.g., "VALIDATION_ERROR"
    message: string;       // Human-readable description
    details?: unknown;     // Optional field-level validation errors
  };
  status: number;          // HTTP status code
}
```

### 2. AI Provider Interface

```typescript
interface AIProvider {
  /** Generate an embedding vector for the given text */
  generateEmbedding(text: string): Promise<number[]>;

  /** Extract a structured review insight from a raw comment */
  extractInsight(comment: string): Promise<ExtractedInsight>;
}

interface ExtractedInsight {
  description: string;
  severity: Severity;
  category: Category;
  languages: string[];
  filePatterns: string[];
}

type Severity = "critical" | "major" | "minor" | "suggestion";
type Category = "security" | "performance" | "readability" | "architecture" 
              | "testing" | "error-handling" | "accessibility" | "other";
```

### 3. Processing Pipeline Service

```typescript
interface ProcessingPipelineService {
  /** Process a single raw PR comment through the full pipeline */
  processComment(input: RawCommentInput): Promise<ProcessingResult>;
  
  /** Retry a previously failed comment */
  retryComment(ingestionLogId: string, commentId: string): Promise<ProcessingResult>;
}

interface RawCommentInput {
  body: string;
  authorUsername: string;
  prUrl: string;
  commentUrl: string;
  platform: string;
  timestamp: Date;
}

interface ProcessingResult {
  action: "created" | "deduplicated" | "failed";
  checklistItemId?: string;
  referenceId?: string;
  error?: string;
}
```

### 4. Retrieval Service

```typescript
interface RetrievalService {
  /** Find relevant checklist items and guidelines for a PR context */
  retrieve(request: RetrievalRequest): Promise<RetrievalResponse>;
}

interface RetrievalRequest {
  diff: string;
  files: string[];
  language?: string;
  repository?: string;
  maxResults?: number;       // Default: 20
  tokenBudget?: number;      // Default: 4000
}

interface RetrievalResponse {
  checklistItems: RankedChecklistItem[];
  guidelines: RankedGuideline[];
  metadata: {
    totalCandidates: number;
    returnedCount: number;
    tokenCount: number;
    modelUsed: string;
  };
}
```

### 5. Prompt Service

```typescript
interface PromptService {
  /** Generate a formatted prompt for AI IDE consumption */
  generatePrompt(request: PromptRequest): Promise<PromptResponse>;
}

interface PromptRequest {
  prNumber?: string;
  branchName?: string;
  repository?: string;
  files?: string[];
  tokenBudget?: number;      // Default: 6000
}

interface PromptResponse {
  prompt: string;
  metadata: {
    checklistItemCount: number;
    guidelineCount: number;
    tokenCount: number;
    truncated: boolean;
  };
}
```

### 6. Ingestion Service

```typescript
interface IngestionService {
  /** Start historical ingestion for an author */
  startHistoricalIngestion(authorId: string): Promise<IngestionLog>;
  
  /** Process a webhook event */
  processWebhookEvent(platform: string, payload: unknown): Promise<void>;
  
  /** Get ingestion status */
  getIngestionStatus(logId: string): Promise<IngestionLog>;
}
```

### 7. Webhook Handler

```typescript
interface WebhookHandler {
  /** Validate and parse incoming webhook payload */
  validatePayload(platform: string, headers: Record<string, string>, body: unknown): ValidationResult;
  
  /** Verify webhook signature */
  verifySignature(platform: string, headers: Record<string, string>, rawBody: Buffer): boolean;
}

interface ValidationResult {
  valid: boolean;
  comment?: RawCommentInput;
  error?: string;
}
```

### 8. Encryption Utility

```typescript
interface EncryptionService {
  /** Encrypt a plaintext API key for storage */
  encrypt(plaintext: string): string;
  
  /** Decrypt a stored API key for use */
  decrypt(ciphertext: string): string;
}
```

### 9. Token Counter Utility

```typescript
interface TokenCounter {
  /** Count tokens in a string using the specified model's tokenizer */
  countTokens(text: string, model?: string): number;
  
  /** Truncate text to fit within a token budget */
  truncateToFit(text: string, budget: number, model?: string): string;
}
```

### 10. Auth Service

```typescript
interface AuthService {
  /** Authenticate user with email and password, return JWT */
  login(email: string, password: string): Promise<{ token: string; user: UserInfo }>;
  
  /** Invalidate a session token */
  logout(token: string): Promise<void>;
  
  /** Complete account setup: set password, activate user, return JWT */
  setupAccount(inviteToken: string, password: string): Promise<{ token: string; user: UserInfo }>;
  
  /** Verify and decode a JWT, returning the user info */
  verifyToken(token: string): Promise<UserInfo>;
}

interface UserInfo {
  id: string;
  email: string;
  name: string;
  role: "admin" | "member";
}
```

### 11. User Service

```typescript
interface UserService {
  /** Create a new user and send invitation email */
  createUser(input: CreateUserInput, createdByUserId: string): Promise<User>;
  
  /** List all users */
  listUsers(): Promise<User[]>;
  
  /** Update a user's role or active status */
  updateUser(userId: string, updates: UpdateUserInput): Promise<User>;
  
  /** Re-send invitation email for an inactive user */
  resendInvite(userId: string): Promise<void>;
}

interface CreateUserInput {
  email: string;
  name: string;
  role: "admin" | "member";
}

interface UpdateUserInput {
  role?: "admin" | "member";
  isActive?: boolean;
}
```

### 12. SMTP Service

```typescript
interface SmtpService {
  /** Get the current SMTP configuration (password masked) */
  getConfig(): Promise<SmtpConfigResponse | null>;
  
  /** Create or update the SMTP configuration */
  upsertConfig(input: SmtpConfigInput): Promise<SmtpConfigResponse>;
  
  /** Send a test email using the current SMTP configuration */
  sendTestEmail(recipientEmail: string): Promise<{ success: boolean; error?: string }>;
  
  /** Send an invitation email to a new user */
  sendInviteEmail(recipientEmail: string, recipientName: string, inviteToken: string): Promise<void>;
}

interface SmtpConfigInput {
  host: string;
  port: number;
  username: string;
  password: string;
  fromEmail: string;
  fromName: string;
}

interface SmtpConfigResponse {
  id: string;
  host: string;
  port: number;
  username: string;
  passwordSet: boolean;    // true if password is configured, never returns actual password
  fromEmail: string;
  fromName: string;
}
```

### 13. Auth Middleware

```typescript
/** JWT session authentication middleware — attaches req.user with UserInfo */
function authMiddleware(req: Request, res: Response, next: NextFunction): void;

/** Role-based access control middleware — returns 403 if user lacks required role */
function requireRole(...roles: UserRole[]): (req: Request, res: Response, next: NextFunction) => void;

/** API key authentication middleware for external tool access (Retrieval API, Prompt Generator) */
function apiKeyAuthMiddleware(req: Request, res: Response, next: NextFunction): void;
```



## Data Models

### Prisma Schema

```prisma
generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["postgresqlExtensions"]
}

datasource db {
  provider   = "postgresql"
  url        = env("DATABASE_URL")
  extensions = [pgvector(map: "vector")]
}

enum UserRole {
  admin
  member
}

model User {
  id              String    @id @default(uuid())
  email           String    @unique
  name            String
  role            UserRole  @default(member)
  passwordHash    String?   // Null until user completes account setup
  isActive        Boolean   @default(false)
  inviteToken     String?   @unique
  inviteExpiresAt DateTime?
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt

  // Relations: entities this user owns or has configured
  aiModelConfigs          AIModelConfig[]
  createdChecklistItems   ChecklistItem[]  @relation("ChecklistItemCreatedBy")
  updatedChecklistItems   ChecklistItem[]  @relation("ChecklistItemUpdatedBy")
  createdGuidelines       Guideline[]      @relation("GuidelineCreatedBy")
  updatedGuidelines       Guideline[]      @relation("GuidelineUpdatedBy")
  createdGuidelineSets    GuidelineSet[]   @relation("GuidelineSetCreatedBy")
  updatedGuidelineSets    GuidelineSet[]   @relation("GuidelineSetUpdatedBy")

  @@index([email])
  @@index([inviteToken])
}

model SmtpConfig {
  id                String   @id @default(uuid())
  host              String
  port              Int
  username          String
  encryptedPassword String   // AES-256-GCM encrypted
  fromEmail         String
  fromName          String
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt
}

model Author {
  id             String         @id @default(uuid())
  username       String
  platform       String         // "github" | "gitlab" | "bitbucket"
  displayName    String?
  avatarUrl      String?
  commentCount   Int            @default(0)
  lastIngested   DateTime?
  createdAt      DateTime       @default(now())
  updatedAt      DateTime       @updatedAt
  ingestionLogs  IngestionLog[]

  @@unique([username, platform])
  @@index([platform])
}

model ChecklistItem {
  id            String                @id @default(uuid())
  description   String
  severity      Severity
  category      Category
  languages     String[]              // e.g., ["typescript", "javascript"]
  filePatterns  String[]              // e.g., ["*.ts", "*.tsx"]
  source        ChecklistItemSource   @default(ingested)
  upvoteCount   Int                   @default(0)   // Reserved for future feedback
  downvoteCount Int                   @default(0)   // Reserved for future feedback
  repositoryId  String?               // Reserved for future multi-repo
  teamId        String?               // Reserved for future multi-team
  createdById   String?
  createdBy     User?                 @relation("ChecklistItemCreatedBy", fields: [createdById], references: [id], onDelete: SetNull)
  updatedById   String?
  updatedBy     User?                 @relation("ChecklistItemUpdatedBy", fields: [updatedById], references: [id], onDelete: SetNull)
  createdAt     DateTime              @default(now())
  updatedAt     DateTime              @updatedAt
  references    Reference[]
  embedding     Embedding?

  @@index([severity])
  @@index([category])
  @@index([languages])
  @@index([source])
  @@index([createdById])
}

model Reference {
  id              String        @id @default(uuid())
  url             String
  description     String?
  contributorUser String?       // Username of the person who contributed this reference
  checklistItemId String
  checklistItem   ChecklistItem @relation(fields: [checklistItemId], references: [id], onDelete: Cascade)
  createdAt       DateTime      @default(now())

  @@index([checklistItemId])
}

model GuidelineSet {
  id            String      @id @default(uuid())
  name          String      @unique
  description   String?
  createdById   String?
  createdBy     User?       @relation("GuidelineSetCreatedBy", fields: [createdById], references: [id], onDelete: SetNull)
  updatedById   String?
  updatedBy     User?       @relation("GuidelineSetUpdatedBy", fields: [updatedById], references: [id], onDelete: SetNull)
  createdAt     DateTime    @default(now())
  updatedAt     DateTime    @updatedAt
  guidelines    Guideline[]

  @@index([createdById])
}

model Guideline {
  id             String       @id @default(uuid())
  title          String
  description    String
  severity       Severity
  guidelineSetId String
  guidelineSet   GuidelineSet @relation(fields: [guidelineSetId], references: [id], onDelete: Cascade)
  createdById    String?
  createdBy      User?        @relation("GuidelineCreatedBy", fields: [createdById], references: [id], onDelete: SetNull)
  updatedById    String?
  updatedBy      User?        @relation("GuidelineUpdatedBy", fields: [updatedById], references: [id], onDelete: SetNull)
  createdAt      DateTime     @default(now())
  updatedAt      DateTime     @updatedAt
  embedding      GuidelineEmbedding?

  @@index([guidelineSetId])
  @@index([severity])
  @@index([createdById])
}

model IngestionLog {
  id              String          @id @default(uuid())
  status          IngestionStatus
  source          String          // "historical" | "webhook"
  authorId        String?
  author          Author?         @relation(fields: [authorId], references: [id], onDelete: SetNull)
  platform        String?
  commentsTotal   Int             @default(0)
  commentsFetched Int             @default(0)
  errorDetails    String?
  startedAt       DateTime        @default(now())
  completedAt     DateTime?
  updatedAt       DateTime        @updatedAt

  @@index([status])
  @@index([authorId])
  @@index([startedAt])
}

model AIModelConfig {
  id           String       @id @default(uuid())
  providerName String       // "gemini" | "openrouter"
  modelId      String       // e.g., "gemini-2.0-flash", "google/gemini-2.0-flash-exp:free"
  encryptedKey String       // AES-256-GCM encrypted API key
  usageType    AIUsageType
  isActive     Boolean      @default(true)
  userId       String
  user         User         @relation(fields: [userId], references: [id], onDelete: Cascade)
  createdAt    DateTime     @default(now())
  updatedAt    DateTime     @updatedAt

  @@unique([userId, usageType, isActive])
  @@index([userId])
  @@index([usageType])
}

model Embedding {
  id              String                      @id @default(uuid())
  vector          Unsupported("vector(1536)") // pgvector column
  checklistItemId String                      @unique
  checklistItem   ChecklistItem               @relation(fields: [checklistItemId], references: [id], onDelete: Cascade)
  createdAt       DateTime                    @default(now())

  @@index([checklistItemId])
}

model GuidelineEmbedding {
  id           String                      @id @default(uuid())
  vector       Unsupported("vector(1536)") // pgvector column
  guidelineId  String                      @unique
  guideline    Guideline                   @relation(fields: [guidelineId], references: [id], onDelete: Cascade)
  createdAt    DateTime                    @default(now())

  @@index([guidelineId])
}

enum Severity {
  critical
  major
  minor
  suggestion
}

enum Category {
  security
  performance
  readability
  architecture
  testing
  error_handling
  accessibility
  other
}

enum ChecklistItemSource {
  ingested
  manual
}

enum IngestionStatus {
  pending
  running
  completed
  failed
  paused
}

enum AIUsageType {
  embedding
  processing
}
```

### Entity Relationship Diagram

```mermaid
erDiagram
    User ||--o{ AIModelConfig : "has many"
    User ||--o{ ChecklistItem : "createdBy"
    User ||--o{ ChecklistItem : "updatedBy"
    User ||--o{ Guideline : "createdBy"
    User ||--o{ Guideline : "updatedBy"
    User ||--o{ GuidelineSet : "createdBy"
    User ||--o{ GuidelineSet : "updatedBy"
    Author ||--o{ IngestionLog : "has many"
    ChecklistItem ||--o{ Reference : "has many"
    ChecklistItem ||--o| Embedding : "has one"
    GuidelineSet ||--o{ Guideline : "has many"
    Guideline ||--o| GuidelineEmbedding : "has one"

    User {
        uuid id PK
        string email UK
        string name
        enum role
        string passwordHash
        boolean isActive
        string inviteToken UK
        datetime inviteExpiresAt
    }

    SmtpConfig {
        uuid id PK
        string host
        int port
        string username
        string encryptedPassword
        string fromEmail
        string fromName
    }

    Author {
        uuid id PK
        string username
        string platform
        string displayName
        int commentCount
        datetime lastIngested
    }

    ChecklistItem {
        uuid id PK
        string description
        enum severity
        enum category
        string[] languages
        string[] filePatterns
        enum source
        int upvoteCount
        int downvoteCount
        string repositoryId
        string teamId
        uuid createdById FK
        uuid updatedById FK
    }

    Reference {
        uuid id PK
        string url
        string description
        string contributorUser
        uuid checklistItemId FK
    }

    GuidelineSet {
        uuid id PK
        string name UK
        string description
        uuid createdById FK
        uuid updatedById FK
    }

    Guideline {
        uuid id PK
        string title
        string description
        enum severity
        uuid guidelineSetId FK
        uuid createdById FK
        uuid updatedById FK
    }

    IngestionLog {
        uuid id PK
        enum status
        string source
        uuid authorId FK
        int commentsTotal
        int commentsFetched
        string errorDetails
    }

    AIModelConfig {
        uuid id PK
        string providerName
        string modelId
        string encryptedKey
        enum usageType
        boolean isActive
        uuid userId FK
    }

    Embedding {
        uuid id PK
        vector vector
        uuid checklistItemId FK
    }

    GuidelineEmbedding {
        uuid id PK
        vector vector
        uuid guidelineId FK
    }
```

### Key Data Model Decisions

1. **Separate Embedding tables**: Embeddings are stored in dedicated tables (`Embedding`, `GuidelineEmbedding`) rather than inline on the parent model. This allows pgvector indexes to be optimized independently and supports future re-embedding without touching the parent records.

2. **Array fields for languages and filePatterns**: PostgreSQL natively supports array types, and Prisma maps these to `String[]`. This avoids join tables for simple tag-like data while still supporting `@>` (contains) queries via GIN indexes.

3. **Future-proofing fields**: `repositoryId`, `teamId`, `upvoteCount`, and `downvoteCount` are included on `ChecklistItem` now (as nullable/defaulted) to avoid schema migrations when multi-repo, multi-team, and feedback features are added.

4. **Cascade deletes**: References cascade-delete with their parent ChecklistItem. Guidelines cascade-delete with their parent GuidelineSet. Embeddings cascade-delete with their parent entity. AIModelConfigs cascade-delete with their parent User.

5. **Per-user AI model configs**: The `@@unique([userId, usageType, isActive])` constraint ensures only one active configuration per usage type per user, enforced at the database level. Each user manages their own API keys independently.

6. **Author uniqueness**: The `@@unique([username, platform])` constraint prevents duplicate authors for the same platform.

7. **Audit trail fields**: `createdById` and `updatedById` on ChecklistItem, Guideline, and GuidelineSet link to the User who created or last modified the record. These use `SetNull` on delete so that deleting a user doesn't cascade-delete content they created.

8. **Invite-based user setup**: The User model has nullable `passwordHash` (null until the user completes account setup), `inviteToken` (unique, used for the setup link), and `inviteExpiresAt` (token expiry). The `isActive` flag defaults to false and is set to true when the user completes setup.

9. **Singleton SMTP config**: SmtpConfig is a standalone model (not tied to a user). The system expects at most one row — the admin creates or updates it. The SMTP password is encrypted at rest using the same AES-256-GCM approach as API keys.


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Entity creation round-trip

*For any* valid entity payload (Author with username+platform, ChecklistItem with description+severity+category+languages, GuidelineSet with unique name, or User with email+name+role), creating the entity and then retrieving it by ID should return an entity whose fields match the original input, with a unique identifier assigned and appropriate defaults set (e.g., source="manual" for manually created ChecklistItems, isActive=false for new Users).

**Validates: Requirements 1.1, 5.1, 6.1, 17.1**

### Property 2: Uniqueness constraints prevent duplicates

*For any* entity subject to a uniqueness constraint (Author with the same username+platform, GuidelineSet with the same name, or User with the same email), attempting to create a duplicate should return a conflict error and the total count of that entity type should remain unchanged.

**Validates: Requirements 1.4, 6.6, 17.5**

### Property 3: Invalid input rejection with field-level errors

*For any* API request with missing or invalid required fields (empty username, missing platform, empty description, invalid severity value, etc.), the backend should return a validation error response that specifies which fields are invalid, and no entity should be created or modified.

**Validates: Requirements 1.5, 9.6**

### Property 4: Webhook payload extraction preserves data

*For any* valid webhook payload containing comment content, author username, PR URL, and comment URL, the extraction function should produce a `RawCommentInput` whose fields exactly match the corresponding values in the original payload.

**Validates: Requirements 3.2**

### Property 5: Invalid webhook payload rejection

*For any* webhook payload with missing required fields, wrong data types, or malformed structure, the webhook handler should return an HTTP 400 response with a descriptive error message and should not enqueue any processing work.

**Validates: Requirements 3.4**

### Property 6: Webhook signature verification

*For any* webhook payload paired with an incorrect or missing signature, the webhook handler should return an HTTP 401 response and should not process the payload.

**Validates: Requirements 3.5**

### Property 7: Comment normalization is idempotent and removes bot markers

*For any* raw comment string, applying the normalization function should: (a) produce output with no leading/trailing whitespace, (b) contain no bot-generated content markers, (c) produce the same output when applied a second time (idempotence: `normalize(normalize(x)) === normalize(x)`).

**Validates: Requirements 4.1**

### Property 8: Deduplication correctness

*For any* new review insight with a computed embedding, if the cosine similarity to an existing ChecklistItem's embedding exceeds the configured threshold, then the pipeline should add a Reference to the existing item (not create a new one) and the total ChecklistItem count should remain unchanged. Conversely, if no existing embedding exceeds the threshold, a new ChecklistItem should be created and the count should increase by exactly one.

**Validates: Requirements 4.4, 4.5, 4.6**

### Property 9: Reference management preserves sibling references

*For any* ChecklistItem with N references (N ≥ 2), removing one specific Reference should result in the item having exactly N-1 references, and all remaining references should be unchanged (same IDs, URLs, and descriptions). Adding a new Reference should result in N+1 references with all original references preserved.

**Validates: Requirements 5.2, 5.7**

### Property 10: Pagination completeness and consistency

*For any* set of ChecklistItems in the database and any page size, iterating through all pages should yield every item exactly once, with no duplicates and no missing items, and the total count across all pages should equal the total item count.

**Validates: Requirements 5.3**

### Property 11: Update persistence and re-embedding

*For any* ChecklistItem and any valid update to its description, severity, category, or language tags, after applying the update, retrieving the item should reflect the new values. The embedding associated with the item should differ from the pre-update embedding (since the description changed).

**Validates: Requirements 5.5, 6.3**

### Property 12: Filter correctness

*For any* combination of filter criteria (language, category, severity, file type, source for ChecklistItems; status or author for IngestionLogs; language or repository for Retrieval), every item in the returned result set should match ALL specified filter criteria, and no item matching all criteria should be absent from the results.

**Validates: Requirements 5.8, 7.2, 9.3**

### Property 13: Text search inclusion

*For any* ChecklistItem whose description contains a given substring, performing a text search with that substring should include that item in the results. No item whose description does not contain the search term should appear in the results.

**Validates: Requirements 5.9**

### Property 13a: Semantic search ranking

*For any* search query string and a set of stored ChecklistItem and Guideline embeddings, performing a semantic search should: (a) compute an embedding for the query using the authenticated user's embedding model, (b) return results ordered by descending cosine similarity score, and (c) return only results above a minimum similarity threshold. If the user has no embedding AI_Model_Configuration, the search should return a descriptive error.

**Validates: Requirements 5.10, 5.11, 6.8**

### Property 14: Guideline creation with embedding association

*For any* valid Guideline (title, description, severity) added to an existing GuidelineSet, the Guideline should be persisted with all fields matching the input, associated with the correct GuidelineSet, and have a computed embedding stored in the GuidelineEmbedding table.

**Validates: Requirements 6.2**

### Property 15: Ingestion log temporal ordering

*For any* set of IngestionLog entries with distinct timestamps, requesting the paginated list should return entries in strictly descending timestamp order, and this ordering should hold across page boundaries.

**Validates: Requirements 7.1**

### Property 16: Encryption round-trip and secrecy

*For any* plaintext secret (API key or SMTP password), encrypting and then decrypting should produce the original value (round-trip). Additionally, the encrypted form should not equal the plaintext, and no API response from the AI Model Configuration or SMTP Configuration endpoints should ever contain the plaintext secret value.

**Validates: Requirements 8.1, 8.5, 20.1, 20.3**

### Property 17: Retrieval ranking and response completeness

*For any* set of stored ChecklistItem and Guideline embeddings and a query embedding, the Retrieval API should return results ordered by descending similarity score, limited to the configured maximum count. Each result should include the description, severity, category, tags, and associated references.

**Validates: Requirements 9.2, 9.4**

### Property 18: Retrieval token budget enforcement

*For any* retrieval request and any configured token budget, the total token count of the response payload should not exceed the budget. When the full result set would exceed the budget, lower-ranked results should be truncated while higher-ranked results are preserved.

**Validates: Requirements 9.5**

### Property 19: Prompt composition completeness

*For any* non-empty set of retrieved ChecklistItems and Guidelines, the generated prompt should contain: (a) an instruction header directing the AI IDE to fetch the PR diff using git commands, (b) each ChecklistItem's description and severity, and (c) each Guideline's content.

**Validates: Requirements 10.2**

### Property 20: Prompt priority-based token budget enforcement

*For any* set of retrieved results and any configured token budget, the generated prompt should not exceed the budget in tokens. When truncation is necessary, ChecklistItems and Guidelines with higher severity should be preserved over those with lower severity.

**Validates: Requirements 10.4, 10.5**

### Property 21: Standardized error response format

*For any* API error (validation failure, not found, conflict, unauthorized, server error), the response body should contain an `error` object with a machine-readable `code` string, a human-readable `message` string, and a numeric `status` field matching the HTTP status code.

**Validates: Requirements 13.3**

### Property 22: API key authentication enforcement for external tools

*For any* request to an external-tool endpoint (Retrieval API, Prompt Generator), providing a valid API key should grant access, while providing an invalid key or no key should result in an HTTP 401 response. The authentication check should be consistent regardless of the request payload.

**Validates: Requirements 13.4**

### Property 23: Session authentication enforcement

*For any* request to a session-protected endpoint (all dashboard API routes), providing a valid JWT should grant access, while providing an expired, malformed, or missing JWT should result in an HTTP 401 response. If the authenticated user's account is inactive, the request should result in an HTTP 403 response.

**Validates: Requirements 18.1, 18.3, 18.6**

### Property 24: Login credential validation

*For any* user with a known password, submitting the correct email and password should return a valid JWT and user info. Submitting an incorrect password (any string different from the actual password) should return an HTTP 401 response with a generic error message that does not reveal whether the email or password was incorrect.

**Validates: Requirements 18.1, 18.2**

### Property 25: Role-based access control enforcement

*For any* user with the "member" role and any admin-only endpoint (user management, SMTP configuration), the request should result in an HTTP 403 response. For any user with the "admin" role, the same request should be permitted (not rejected on role grounds).

**Validates: Requirements 17.7, 20.5**

### Property 26: Invite-based account setup round-trip

*For any* newly created user (inactive, with a valid invite token) and any valid password (≥ 8 characters), completing account setup should: (a) activate the user (isActive = true), (b) store a password hash that verifies against the original password, (c) invalidate the invite token (set to null), and (d) return a valid JWT session.

**Validates: Requirements 19.2**

### Property 27: Invalid account setup rejection

*For any* string that is not a valid invite token, or any expired invite token, attempting account setup should return an error response and no user account should be modified. For any password shorter than 8 characters paired with a valid invite token, the setup should be rejected with a validation error.

**Validates: Requirements 19.3, 19.4, 19.5**

### Property 28: Invite token regeneration

*For any* inactive user with an existing invite token, re-sending the invitation should produce a new invite token different from the previous one, and the previous token should no longer be usable for account setup.

**Validates: Requirements 19.6**

### Property 29: Per-user AI model config isolation

*For any* two distinct users, AI model configurations created by user A should not appear when user B lists their configurations. When the system selects an active AI config for a usage type, it should use the config belonging to the currently authenticated user, not any other user's config.

**Validates: Requirements 8.6, 8.9**

### Property 30: Audit trail correctness

*For any* authenticated user creating or updating a ChecklistItem, Guideline, or GuidelineSet, the resulting record's `createdById` (on creation) or `updatedById` (on update) should match the authenticated user's ID. The audit fields should never be null for records created or updated through the authenticated API.

**Validates: Requirements 5.1, 5.5, 6.1, 6.2, 6.3, 6.4**

### Property 31: SMTP configuration persistence round-trip

*For any* valid SMTP configuration (host, port, username, password, fromEmail, fromName), saving the configuration and then retrieving it should return all fields matching the input except the password, which should be masked. The encrypted password should be recoverable internally for sending emails.

**Validates: Requirements 20.1, 20.2, 20.3**

### Property 32: User update persistence

*For any* existing user and any valid update (role change between admin/member, or active status toggle), applying the update and then retrieving the user should reflect the new values. Deactivating a user should set isActive to false.

**Validates: Requirements 17.3, 17.4**



## Error Handling

### Error Classification

The system uses a layered error handling strategy with errors classified by origin and severity:

| Error Type | HTTP Status | Code | Recovery |
|------------|-------------|------|----------|
| Validation Error | 400 | `VALIDATION_ERROR` | Client fixes input |
| Authentication Error | 401 | `UNAUTHORIZED` | Client provides valid credentials |
| Forbidden | 403 | `FORBIDDEN` | User lacks required role or account is inactive |
| Not Found | 404 | `NOT_FOUND` | Client corrects resource ID |
| Conflict | 409 | `CONFLICT` | Client resolves duplicate |
| Rate Limited | 429 | `RATE_LIMITED` | Client retries after delay |
| AI Provider Error | 502 | `AI_PROVIDER_ERROR` | System retries or admin reconfigures |
| Service Unavailable | 503 | `SERVICE_UNAVAILABLE` | System recovers or admin intervenes |
| Internal Error | 500 | `INTERNAL_ERROR` | Admin investigates |

### Error Handling by Layer

**API Layer (Routes + Middleware):**
- Request validation errors are caught by validation middleware and returned as 400 responses with field-level details.
- JWT authentication failures (missing, expired, or invalid tokens) return 401 with a generic message (no information leakage).
- Role authorization failures (member accessing admin-only routes) return 403.
- Inactive account login attempts return 403 with an account-deactivated message.
- A global error handler catches unhandled exceptions, logs the full error, and returns a sanitized 500 response.

**Service Layer:**
- Services throw typed custom errors (`ValidationError`, `NotFoundError`, `ConflictError`, `AIProviderError`).
- The global error handler maps custom error types to appropriate HTTP status codes.

**Processing Pipeline:**
- AI provider errors (timeouts, rate limits, model errors) are caught and logged to the IngestionLog.
- Failed comments are marked for retry with exponential backoff (max 3 retries).
- After max retries, the comment is marked as permanently failed in the IngestionLog.

**Ingestion Jobs:**
- Rate limit responses from source control APIs trigger a pause with the retry-after duration recorded in the IngestionLog.
- Unrecoverable errors (auth failures, API deprecation) mark the job as failed with error details.
- Network timeouts trigger automatic retry with exponential backoff.

**Webhook Handler:**
- Signature verification failures return 401 immediately.
- Payload validation failures return 400 with a descriptive message.
- Processing errors after acknowledgment are logged but don't affect the webhook response (already sent 200).

### Custom Error Classes

```typescript
abstract class AppError extends Error {
  abstract readonly statusCode: number;
  abstract readonly code: string;
  readonly details?: unknown;

  constructor(message: string, details?: unknown) {
    super(message);
    this.details = details;
  }
}

class ValidationError extends AppError {
  readonly statusCode = 400;
  readonly code = "VALIDATION_ERROR";
}

class NotFoundError extends AppError {
  readonly statusCode = 404;
  readonly code = "NOT_FOUND";
}

class ForbiddenError extends AppError {
  readonly statusCode = 403;
  readonly code = "FORBIDDEN";
}

class ConflictError extends AppError {
  readonly statusCode = 409;
  readonly code = "CONFLICT";
}

class AIProviderError extends AppError {
  readonly statusCode = 502;
  readonly code = "AI_PROVIDER_ERROR";
}

class ServiceUnavailableError extends AppError {
  readonly statusCode = 503;
  readonly code = "SERVICE_UNAVAILABLE";
}
```

### Global Error Handler Middleware

```typescript
function errorHandler(err: Error, req: Request, res: Response, next: NextFunction) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
      },
      status: err.statusCode,
    });
  }

  // Log unexpected errors with full stack trace
  logger.error("Unhandled error", { error: err, path: req.path, method: req.method });

  return res.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred",
    },
    status: 500,
  });
}
```

## Testing Strategy

### Testing Approach

The system uses a dual testing approach combining unit tests, property-based tests, and integration tests for comprehensive coverage.

**Property-based tests** verify universal properties that should hold across all valid inputs. They are the primary mechanism for validating the correctness properties defined in this document.

**Unit tests** verify specific examples, edge cases, and error conditions that complement property tests.

**Integration tests** verify the wiring between components, database operations, and external service interactions.

### Property-Based Testing Configuration

- **Library**: [fast-check](https://github.com/dubzzz/fast-check) for TypeScript/Node.js
- **Minimum iterations**: 100 per property test
- **Tag format**: `Feature: review-intelligence-system, Property {number}: {property_text}`
- Each correctness property from the design document maps to exactly one property-based test

### Test Organization

```
backend/
├── tests/
│   ├── properties/                    # Property-based tests
│   │   ├── entityCreation.prop.test.ts       # Property 1
│   │   ├── uniqueness.prop.test.ts           # Property 2
│   │   ├── inputValidation.prop.test.ts      # Property 3
│   │   ├── webhookExtraction.prop.test.ts    # Property 4
│   │   ├── webhookValidation.prop.test.ts    # Properties 5, 6
│   │   ├── normalization.prop.test.ts        # Property 7
│   │   ├── deduplication.prop.test.ts        # Property 8
│   │   ├── referenceManagement.prop.test.ts  # Property 9
│   │   ├── pagination.prop.test.ts           # Property 10
│   │   ├── updatePersistence.prop.test.ts    # Property 11
│   │   ├── filtering.prop.test.ts            # Property 12
│   │   ├── textSearch.prop.test.ts           # Property 13
│   │   ├── guidelineCreation.prop.test.ts    # Property 14
│   │   ├── logOrdering.prop.test.ts          # Property 15
│   │   ├── encryption.prop.test.ts           # Property 16
│   │   ├── retrievalRanking.prop.test.ts     # Property 17
│   │   ├── retrievalBudget.prop.test.ts      # Property 18
│   │   ├── promptComposition.prop.test.ts    # Property 19
│   │   ├── promptBudget.prop.test.ts         # Property 20
│   │   ├── errorFormat.prop.test.ts          # Property 21
│   │   ├── apiKeyAuth.prop.test.ts           # Property 22
│   │   ├── sessionAuth.prop.test.ts          # Property 23
│   │   ├── loginValidation.prop.test.ts      # Property 24
│   │   ├── roleAccess.prop.test.ts           # Property 25
│   │   ├── accountSetup.prop.test.ts         # Property 26
│   │   ├── invalidSetup.prop.test.ts         # Property 27
│   │   ├── inviteRegeneration.prop.test.ts   # Property 28
│   │   ├── aiConfigIsolation.prop.test.ts    # Property 29
│   │   ├── auditTrail.prop.test.ts           # Property 30
│   │   ├── smtpConfig.prop.test.ts           # Property 31
│   │   └── userUpdate.prop.test.ts           # Property 32
│   ├── unit/                          # Unit tests
│   │   ├── services/
│   │   │   ├── userService.test.ts
│   │   │   ├── authService.test.ts
│   │   │   ├── smtpService.test.ts
│   │   │   ├── authorService.test.ts
│   │   │   ├── checklistItemService.test.ts
│   │   │   ├── guidelineService.test.ts
│   │   │   ├── processingPipeline.test.ts
│   │   │   ├── retrievalService.test.ts
│   │   │   ├── promptService.test.ts
│   │   │   └── aiConfigService.test.ts
│   │   ├── providers/
│   │   │   ├── geminiProvider.test.ts
│   │   │   └── openRouterProvider.test.ts
│   │   ├── middleware/
│   │   │   ├── auth.test.ts
│   │   │   ├── requireRole.test.ts
│   │   │   ├── errorHandler.test.ts
│   │   │   └── validation.test.ts
│   │   └── utils/
│   │       ├── encryption.test.ts
│   │       ├── jwt.test.ts
│   │       ├── password.test.ts
│   │       └── tokenCounter.test.ts
│   ├── integration/                   # Integration tests
│   │   ├── routes/
│   │   │   ├── auth.integration.test.ts
│   │   │   ├── users.integration.test.ts
│   │   │   ├── smtpConfig.integration.test.ts
│   │   │   ├── authors.integration.test.ts
│   │   │   ├── checklistItems.integration.test.ts
│   │   │   ├── guidelines.integration.test.ts
│   │   │   ├── retrieval.integration.test.ts
│   │   │   ├── webhooks.integration.test.ts
│   │   │   └── promptGenerator.integration.test.ts
│   │   ├── jobs/
│   │   │   └── historicalIngestion.integration.test.ts
│   │   └── database/
│   │       └── prisma.integration.test.ts
│   └── helpers/
│       ├── generators.ts              # fast-check arbitraries for domain types
│       ├── testDb.ts                  # Test database setup/teardown
│       └── mocks.ts                   # AI provider and SMTP mocks
frontend/
├── tests/
│   ├── components/
│   │   ├── DataTable.test.tsx
│   │   ├── StatusBadge.test.tsx
│   │   ├── Pagination.test.tsx
│   │   ├── ProtectedRoute.test.tsx
│   │   └── AdminRoute.test.tsx
│   ├── pages/
│   │   ├── LoginPage.test.tsx
│   │   ├── AccountSetupPage.test.tsx
│   │   ├── ChecklistItemsPage.test.tsx
│   │   ├── GuidelinesPage.test.tsx
│   │   ├── AuthorsPage.test.tsx
│   │   ├── IngestionLogsPage.test.tsx
│   │   ├── AIModelConfigPage.test.tsx
│   │   ├── PromptGeneratorPage.test.tsx
│   │   ├── UserManagementPage.test.tsx
│   │   └── SmtpConfigPage.test.tsx
│   └── helpers/
│       └── renderWithProviders.tsx
```

### Property Test Examples

**Property 7 — Comment normalization idempotence:**

```typescript
import fc from "fast-check";

// Feature: review-intelligence-system, Property 7: Comment normalization is idempotent and removes bot markers
test("normalization is idempotent", () => {
  fc.assert(
    fc.property(fc.string(), (rawComment) => {
      const once = normalizeComment(rawComment);
      const twice = normalizeComment(once);
      expect(twice).toBe(once);
    }),
    { numRuns: 100 }
  );
});
```

**Property 16 — API key encryption round-trip:**

```typescript
import fc from "fast-check";

// Feature: review-intelligence-system, Property 16: Encryption round-trip and secrecy
test("encrypt then decrypt returns original key", () => {
  fc.assert(
    fc.property(fc.string({ minLength: 1, maxLength: 256 }), (plaintext) => {
      const encrypted = encryptionService.encrypt(plaintext);
      const decrypted = encryptionService.decrypt(encrypted);
      expect(decrypted).toBe(plaintext);
      expect(encrypted).not.toBe(plaintext);
    }),
    { numRuns: 100 }
  );
});
```

**Property 18 — Retrieval token budget enforcement:**

```typescript
import fc from "fast-check";

// Feature: review-intelligence-system, Property 18: Retrieval token budget enforcement
test("response never exceeds token budget", () => {
  fc.assert(
    fc.property(
      fc.array(arbRankedItem(), { minLength: 1, maxLength: 50 }),
      fc.integer({ min: 100, max: 10000 }),
      (items, budget) => {
        const result = enforceTokenBudget(items, budget);
        const totalTokens = countTokens(JSON.stringify(result));
        expect(totalTokens).toBeLessThanOrEqual(budget);
      }
    ),
    { numRuns: 100 }
  );
});
```

### Custom Generators (fast-check Arbitraries)

The test suite defines custom generators for all domain types:

```typescript
import fc from "fast-check";

const arbSeverity = () => fc.constantFrom("critical", "major", "minor", "suggestion");
const arbCategory = () => fc.constantFrom("security", "performance", "readability", "architecture", "testing", "error_handling", "accessibility", "other");
const arbPlatform = () => fc.constantFrom("github", "gitlab", "bitbucket");

const arbAuthorInput = () =>
  fc.record({
    username: fc.string({ minLength: 1, maxLength: 39 }).filter((s) => s.trim().length > 0),
    platform: arbPlatform(),
  });

const arbChecklistItemInput = () =>
  fc.record({
    description: fc.string({ minLength: 1, maxLength: 2000 }).filter((s) => s.trim().length > 0),
    severity: arbSeverity(),
    category: arbCategory(),
    languages: fc.array(fc.string({ minLength: 1, maxLength: 30 }), { minLength: 0, maxLength: 5 }),
    filePatterns: fc.array(fc.string({ minLength: 1, maxLength: 50 }), { minLength: 0, maxLength: 5 }),
  });

const arbReferenceInput = () =>
  fc.record({
    url: fc.webUrl(),
    description: fc.option(fc.string({ minLength: 1, maxLength: 500 })),
  });

const arbGuidelineInput = () =>
  fc.record({
    title: fc.string({ minLength: 1, maxLength: 200 }).filter((s) => s.trim().length > 0),
    description: fc.string({ minLength: 1, maxLength: 5000 }).filter((s) => s.trim().length > 0),
    severity: arbSeverity(),
  });

const arbEmbeddingVector = () =>
  fc.array(fc.float({ min: -1, max: 1, noNaN: true }), { minLength: 1536, maxLength: 1536 });

const arbRankedItem = () =>
  fc.record({
    description: fc.string({ minLength: 1, maxLength: 500 }),
    severity: arbSeverity(),
    category: arbCategory(),
    tags: fc.array(fc.string({ minLength: 1, maxLength: 30 })),
    score: fc.float({ min: 0, max: 1, noNaN: true }),
  });
```

### Unit Test Coverage Targets

| Component | Focus Areas |
|-----------|-------------|
| Author Service | CRUD operations, conflict detection, validation |
| Checklist Item Service | CRUD, reference management, cascade deletes |
| Guideline Service | CRUD, set management, cascade deletes |
| Processing Pipeline | AI provider error handling, retry logic |
| Retrieval Service | Empty results, unavailable AI config (503) |
| Prompt Service | Empty input handling, format verification |
| AI Config Service | Active config selection, fallback behavior |
| Encryption Utility | Edge cases (empty string, special characters, long keys) |
| Token Counter | Known token counts for specific strings |
| Auth Middleware | Missing header, malformed key, expired key |
| Error Handler | Each custom error type maps to correct HTTP status |

### Integration Test Coverage

| Area | Focus |
|------|-------|
| Author Routes | Full HTTP lifecycle: create → list → delete |
| Checklist Item Routes | Create with references, update, filter, search, paginate |
| Guideline Routes | Set creation, guideline CRUD, cascade delete |
| Webhook Routes | Valid payload processing, signature verification, async processing |
| Retrieval Route | End-to-end with seeded data and mocked AI provider |
| Prompt Generator Route | End-to-end prompt generation with mocked retrieval |
| Historical Ingestion | Job lifecycle with mocked source control API |
| Database | Migration execution, seed script, pgvector queries |

### Frontend Test Strategy

- **Component tests**: Verify rendering of shared primitives (DataTable, StatusBadge, Pagination) with various props.
- **Page tests**: Verify each management page renders correct layout, form elements, and handles API responses.
- **No property-based tests for frontend**: The frontend is primarily UI rendering and API consumption, which is better served by example-based component tests.
- **Test runner**: Vitest with React Testing Library.
