# Reviewdoo — Backend

Node.js/Express REST API with Prisma ORM, PostgreSQL + pgvector, and AI provider integrations.

## Setup

```bash
# Install dependencies (from repo root)
npm install

# Configure environment
cp .env.example .env
# Edit .env with your values (see Environment Variables below)

# Set up database
npx prisma migrate dev
npx prisma generate

# Start development server
npm run dev
```

## Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Start dev server with hot reload (tsx watch) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run start` | Run compiled server |
| `npm run test` | Run tests (vitest) |
| `npm run prisma:generate` | Regenerate Prisma client |
| `npm run prisma:migrate` | Run database migrations |
| `npm run prisma:seed` | Seed database with sample data |

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `DATABASE_URL` | Yes | — | PostgreSQL connection string (must have pgvector extension) |
| `JWT_SECRET` | Yes | — | Secret for signing JWT tokens (min 32 chars) |
| `ENCRYPTION_KEY` | Yes | — | AES-256-GCM key for encrypting API keys and SMTP passwords (64 hex chars) |
| `PORT` | No | `3000` | Backend server port |
| `CORS_ORIGINS` | No | `http://localhost:5173` | Comma-separated allowed CORS origins |
| `API_KEY` | No | — | API key for external tool access to Retrieval API |
| `GEMINI_API_KEY` | No | — | Default Gemini API key (users configure their own via UI) |
| `OPENROUTER_API_KEY` | No | — | Default OpenRouter API key (users configure their own via UI) |
| `WEBHOOK_SECRET` | No | — | Secret for verifying webhook signatures (skip verification if not set) |

## API Endpoints

All endpoints are prefixed with `/api/v1`.

### Authentication

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/auth/login` | None | Log in with email and password, returns JWT |
| `POST` | `/auth/logout` | JWT | Invalidate current session |
| `POST` | `/auth/setup` | None | Set password via invite token, returns JWT |
| `GET` | `/auth/me` | JWT | Get current user info |

### User Management (Admin Only)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/users` | JWT + Admin | List all users |
| `POST` | `/users` | JWT + Admin | Create user (sends invite email) |
| `PUT` | `/users/:id` | JWT + Admin | Update user role or status |
| `POST` | `/users/:id/reinvite` | JWT + Admin | Resend invitation email |

### SMTP Configuration (Admin Only)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/smtp-config` | JWT + Admin | Get SMTP config (password masked) |
| `PUT` | `/smtp-config` | JWT + Admin | Create or update SMTP config |
| `POST` | `/smtp-config/test` | JWT + Admin | Send test email |

### AI Model Configuration

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/ai-model-configs` | JWT | List current user's AI configs |
| `POST` | `/ai-model-configs` | JWT | Create AI model config |
| `PUT` | `/ai-model-configs/:id` | JWT | Update AI model config |
| `DELETE` | `/ai-model-configs/:id` | JWT | Delete AI model config |

### Authors

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/authors` | JWT | List all authors with ingestion status |
| `POST` | `/authors` | JWT | Create author (triggers historical ingestion) |
| `DELETE` | `/authors/:id` | JWT | Delete author |

### Checklist Items

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/checklist-items` | JWT | List items (paginated, filterable, text search) |
| `GET` | `/checklist-items/:id` | JWT | Get item detail with references |
| `POST` | `/checklist-items` | JWT | Create item manually |
| `PUT` | `/checklist-items/:id` | JWT | Update item (recomputes embedding) |
| `DELETE` | `/checklist-items/:id` | JWT | Delete item and associated data |
| `POST` | `/checklist-items/:id/references` | JWT | Add reference to item |
| `DELETE` | `/checklist-items/:id/references/:refId` | JWT | Remove reference |
| `POST` | `/checklist-items/semantic-search` | JWT | Semantic search across items |

### Guideline Sets

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/guideline-sets` | JWT | List all guideline sets with guidelines |
| `POST` | `/guideline-sets` | JWT | Create guideline set |
| `PUT` | `/guideline-sets/:id` | JWT | Update guideline set |
| `DELETE` | `/guideline-sets/:id` | JWT | Delete set and all guidelines |
| `POST` | `/guideline-sets/:id/guidelines` | JWT | Add guideline to set |

### Guidelines

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `PUT` | `/guidelines/:id` | JWT | Update guideline (recomputes embedding) |
| `DELETE` | `/guidelines/:id` | JWT | Delete guideline |
| `POST` | `/guidelines/semantic-search` | JWT | Semantic search across guidelines |

### Ingestion Logs

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/ingestion-logs` | JWT | List logs (paginated, filterable by status/author) |
| `GET` | `/ingestion-logs/:id` | JWT | Get log detail |

### Webhooks

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/webhooks/:platform` | Signature | Receive webhook events (github, gitlab) |

### Retrieval API

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/retrieval` | API Key | Retrieve relevant items for PR context |

### Prompt Generator

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/prompt-generator` | JWT | Generate review prompt for AI IDE |

## Database

The backend uses PostgreSQL with the pgvector extension via Prisma ORM.

### Migrations

```bash
# Create and apply a new migration
npx prisma migrate dev --name <migration-name>

# Apply migrations in production
npx prisma migrate deploy

# Reset database (destructive)
npx prisma migrate reset
```

### Seed Data

```bash
npm run prisma:seed
```

The seed script creates:
- Default admin user (`admin@example.com` / `admin123`)
- 2 sample member users
- 5+ sample checklist items with references
- 2 guideline sets with 3+ guidelines each
- 2 sample authors
- Sample ingestion logs
- Sample AI model configurations
