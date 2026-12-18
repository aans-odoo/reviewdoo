# Design Document: unified-review-checklist

## Overview

Reviewdoo currently maintains two structurally similar knowledge-base models that both feed the pre-submit self-check flow:

- **`Guideline`** — hand-authored rules retrieved by **tag** (e.g. `CSS`, `JavaScript`, `Python`), surfaced through the MCP tools `list_guideline_tags` + `get_guidelines_by_tags`.
- **`ReviewChecklist`** — rules retrieved by matching a diff's **changed files / languages / glob patterns**, surfaced through the MCP tool `get_review_checklists`.

The historical reason for the split (checklists were dynamically *ingested* from PR comments while guidelines were hand-curated) no longer holds — both are now manually authored by developers. This design **merges `Guideline` into `ReviewChecklist`** so there is a single canonical model, retires the tag-based retrieval path, and migrates all existing data into the unified model with authorship preserved.

The end state: **one model (`ReviewChecklist`)**, **one MCP retrieval tool (`get_review_checklists`)** using the existing deterministic file/language/general matcher, and **no AI/similarity retrieval** in the self-check path. The `Tag`, `GuidelineEmbedding`, and `Guideline` tables are dropped. An `embedding` relation is retained on `ReviewChecklist` as *reserved future scope* — it is not populated or queried by this feature.

This is a **high-level design** (architecture, data models, migration strategy, MCP flow, and impact map). It intentionally omits low-level implementation code.

## Architecture

### Before — two parallel retrieval paths

```mermaid
graph TD
    subgraph MCP["MCP self-check (init workflow)"]
        Init[init tool]
        LT[list_guideline_tags]
        GBT[get_guidelines_by_tags]
        GRC[get_review_checklists]
    end

    subgraph Svc["Services"]
        TGS[tagGuidelineService]
        CMS[checklistMatchService + checklistMatcher]
    end

    subgraph DB["PostgreSQL"]
        G[(Guideline)]
        TAG[(Tag)]
        GE[(GuidelineEmbedding)]
        RC[(ReviewChecklist)]
        RCE[(ReviewChecklistEmbedding)]
        CAT[(Category)]
        REF[(Reference)]
    end

    Init --> LT --> TGS --> TAG
    Init --> GBT --> TGS --> G
    G --- TAG
    G --- GE
    Init --> GRC --> CMS --> RC
    RC --- CAT
    RC --- REF
    RC --- RCE
```

### After — single unified path

```mermaid
graph TD
    subgraph MCP["MCP self-check (init workflow)"]
        Init2[init tool]
        GRC2[get_review_checklists]
    end

    subgraph Svc["Services"]
        CMS2[checklistMatchService + checklistMatcher]
    end

    subgraph DB["PostgreSQL"]
        RC2[(ReviewChecklist)]
        CAT2[(Category)]
        REF2[(Reference)]
        RCE2[(ReviewChecklistEmbedding — future scope)]
    end

    Init2 --> GRC2 --> CMS2 --> RC2
    RC2 --- CAT2
    RC2 --- REF2
    RC2 -.reserved.-> RCE2
```

**Key architectural change:** the tag axis (`Tag`, `list_guideline_tags`, `get_guidelines_by_tags`, `tagGuidelineService`) is removed entirely. Everything that was expressed as a guideline tag (`CSS`, `JavaScript`, `Python`) is folded into the `languages[]` array on `ReviewChecklist`, which the existing matcher already understands. The self-check keeps a single, deterministic, AI-free retrieval path.

## Data Models

### Before / After comparison

| Concern | Before | After |
|---|---|---|
| Rule body | `Guideline.content` **and** `ReviewChecklist.description` | `ReviewChecklist.description` (only) |
| Concern axis | `Guideline.tags` (`Tag[]`) **and** `ReviewChecklist.category` | `ReviewChecklist.category` (only) |
| Language axis | implied by guideline tags; explicit on checklist | `ReviewChecklist.languages[]` (only) |
| File axis | checklist only | `ReviewChecklist.filePatterns[]` (unchanged) |
| Embeddings | `GuidelineEmbedding` + `ReviewChecklistEmbedding` | `ReviewChecklistEmbedding` (reserved future scope) |
| Authorship | `createdBy/updatedBy` on both | `createdBy/updatedBy` on `ReviewChecklist` |
| Dead fields | `upvoteCount`, `downvoteCount`, `repositoryId`, `teamId` on checklist | removed |

### Models removed

- **`Guideline`** — merged into `ReviewChecklist`.
- **`Tag`** and the implicit `_GuidelineToTag` join table — redundant with `languages[]`.
- **`GuidelineEmbedding`** — superseded by `ReviewChecklistEmbedding`; existing vectors are **not** migrated.

### Fields removed from `ReviewChecklist`

- `upvoteCount`, `downvoteCount` — voting was never used in the self-check flow.
- `repositoryId`, `teamId` — dead columns, never populated meaningfully.

### Target unified model

```mermaid
erDiagram
    User ||--o{ ReviewChecklist : "createdBy / updatedBy (SetNull)"
    Category ||--o{ ReviewChecklist : "category (SetNull)"
    ReviewChecklist ||--o{ Reference : "references (Cascade)"
    ReviewChecklist ||--o| ReviewChecklistEmbedding : "embedding (future, Cascade)"

    ReviewChecklist {
        uuid id PK
        string description
        Severity severity
        string categoryId FK "nullable"
        string_array languages
        string_array filePatterns
        string createdById FK "nullable"
        string updatedById FK "nullable"
        datetime createdAt
        datetime updatedAt
    }
    Category {
        uuid id PK
        string name UK
    }
    Reference {
        uuid id PK
        string url
        string description "nullable"
        string reviewChecklistId FK
    }
    ReviewChecklistEmbedding {
        uuid id PK
        vector vector
        string reviewChecklistId FK UK
    }
```

**`ReviewChecklist` field summary (target):**

- `id` (uuid, PK)
- `description` (String) — the rule body
- `severity` (`Severity` enum: `critical | major | minor | suggestion`)
- `categoryId` (String?) + `category` (`Category?`, `onDelete: SetNull`) — the concern axis
- `languages` (String[]) — matched against changed-file languages
- `filePatterns` (String[]) — glob-matched against changed files
- `references` (`Reference[]`, `onDelete: Cascade` on the child)
- `embedding` (`ReviewChecklistEmbedding?`) — **reserved for future AI/similarity; not implemented in this feature**
- `createdById`/`createdBy`, `updatedById`/`updatedBy` (`User?`, `onDelete: SetNull`)
- `createdAt`, `updatedAt`
- Indexes: `severity`, `categoryId`, `languages`, `createdById`

**Retained supporting models:** `Category`, `Reference`, `ReviewChecklistEmbedding`.

**`User` model change:** the `createdGuidelines` / `updatedGuidelines` relations are removed; `createdReviewChecklists` / `updatedReviewChecklists` remain.

**Matching semantics (unchanged, per `checklistMatcher`):** a checklist applies to a diff when (a) one of its `filePatterns` glob-matches a changed file, or (b) one of its `languages` matches a language inferred from the changed files (or supplied explicitly), or (c) it has neither patterns nor languages, in which case it is "general" and applies broadly. Ranking is severity → specificity (`file-pattern` > `language` > `general`) → reference count → id.

## Migration Strategy

A single Prisma migration performs a data-preserving merge. It must run **data-move steps before drop steps** so no authored content is lost. Migrations are irreversible by default here (Postgres `DROP TABLE`), so the sequence below is authored as a forward-only migration.

```mermaid
sequenceDiagram
    participant M as Prisma migration
    participant RC as ReviewChecklist (table)
    participant G as Guideline (table)
    participant J as _GuidelineToTag (join)
    participant DROP as dropped tables

    Note over M,RC: Step 1 — prune dead columns
    M->>RC: DROP COLUMN upvoteCount, downvoteCount, repositoryId, teamId

    Note over M,G: Step 2 — copy Guideline rows into ReviewChecklist
    M->>G: read each guideline (+ its tag names via join)
    M->>RC: INSERT (description=content, severity, languages=tagNames,<br/>categoryId=NULL, createdById, updatedById, timestamps)

    Note over M,DROP: Step 3 — drop retired tables/relations
    M->>DROP: DROP TABLE _GuidelineToTag, GuidelineEmbedding, Guideline, Tag
```

### Step 1 — Preserve existing `ReviewChecklist` rows

Existing checklist rows are kept as-is. Only the dead columns are dropped:

```
ALTER TABLE "ReviewChecklist"
  DROP COLUMN "upvoteCount",
  DROP COLUMN "downvoteCount",
  DROP COLUMN "repositoryId",
  DROP COLUMN "teamId";
```

No data loss: these columns are not read anywhere in the retrieval or admin paths.

### Step 2 — Migrate `Guideline` rows into `ReviewChecklist`

For every `Guideline`, insert a corresponding `ReviewChecklist` row with the following field mapping:

| `Guideline` source | `ReviewChecklist` target | Notes |
|---|---|---|
| `content` | `description` | rule body |
| `severity` | `severity` | same `Severity` enum, direct copy |
| associated `Tag.name[]` (via `_GuidelineToTag`) | `languages[]` | tags were seeded as language names (CSS/JavaScript/Python) |
| — | `categoryId` | set to `NULL` (guidelines had no concern/category axis) |
| — | `filePatterns[]` | empty array (guidelines had no file scope) |
| `createdById` | `createdById` | FK to `User`, carried over directly |
| `updatedById` | `updatedById` | FK to `User`, carried over directly |
| `createdAt` / `updatedAt` | `createdAt` / `updatedAt` | preserved |

Conceptually (SQL sketch — actual migration authored via `prisma migrate`):

```
INSERT INTO "ReviewChecklist"
  (id, description, severity, "categoryId", languages, "filePatterns",
   "createdById", "updatedById", "createdAt", "updatedAt")
SELECT
  g.id, g.content, g.severity, NULL,
  COALESCE(array_agg(t.name) FILTER (WHERE t.name IS NOT NULL), '{}'),
  '{}',
  g."createdById", g."updatedById", g."createdAt", g."updatedAt"
FROM "Guideline" g
LEFT JOIN "_GuidelineToTag" gt ON gt."A" = g.id
LEFT JOIN "Tag" t ON t.id = gt."B"
GROUP BY g.id;
```

Notes:
- Reusing the guideline's `id` as the new checklist `id` keeps identifiers stable and avoids collisions (both are uuid PKs in disjoint tables).
- A guideline with no tags yields an empty `languages[]` → it becomes a **general** checklist (applies broadly), which is the correct behavior for an untagged, hand-authored rule.
- Authorship carries over directly because `createdById`/`updatedById` are already `User` FKs on both models with identical `onDelete: SetNull` semantics.

### Step 3 — Drop retired tables

After the data has been copied:

```
DROP TABLE "_GuidelineToTag";
DROP TABLE "GuidelineEmbedding";
DROP TABLE "Guideline";
DROP TABLE "Tag";
```

- **`GuidelineEmbedding` vectors are intentionally NOT migrated.** Embeddings are future scope; if/when AI similarity is implemented, `ReviewChecklistEmbedding` vectors will be regenerated from `description`. Dropping them now avoids carrying stale vectors that were generated from guideline `content` under a different model.
- FK constraints (`_GuidelineToTag_*_fkey`, `GuidelineEmbedding_guidelineId_fkey`, `Guideline_createdById_fkey`, `Guideline_updatedById_fkey`) are removed as part of dropping their tables.

### Migration ordering & safety

- **Order matters:** Step 2 (copy) must complete before Step 3 (drop). Prisma emits these as a single migration file; the statements must be ordered copy-then-drop.
- **Idempotency / re-run:** standard Prisma migration semantics apply (tracked in `_prisma_migrations`); the migration is forward-only.
- **Backup recommendation:** because `DROP TABLE` is irreversible, a database snapshot/backup should be taken before applying in any shared/production environment. (Called out as an operational prerequisite, not an automated step.)

## MCP Flow Changes

### Tools: before vs after

| Tool | Before | After |
|---|---|---|
| `init` | returns workflow instructing tag lookup **and** checklist lookup | returns workflow with **only** the checklist path |
| `list_guideline_tags` | registered | **removed / deregistered** |
| `get_guidelines_by_tags` | registered | **removed / deregistered** |
| `get_review_checklists` | registered (file/language/general matching) | **unchanged** — sole retrieval tool |

### Self-check flow — before

```mermaid
sequenceDiagram
    participant Dev as Developer/IDE agent
    participant MCP as Reviewdoo MCP
    Dev->>MCP: init
    MCP-->>Dev: workflow (steps 1–6)
    Dev->>MCP: list_guideline_tags
    MCP-->>Dev: available tags
    Dev->>MCP: get_guidelines_by_tags(tags)
    MCP-->>Dev: guidelines (by tag)
    Dev->>MCP: get_review_checklists(files)
    MCP-->>Dev: checklists (by file/lang)
    Dev->>Dev: review diff, report violations
```

### Self-check flow — after

```mermaid
sequenceDiagram
    participant Dev as Developer/IDE agent
    participant MCP as Reviewdoo MCP
    Dev->>MCP: init
    MCP-->>Dev: workflow (scope, diff, checklists, report)
    Dev->>MCP: get_review_checklists(files)
    MCP-->>Dev: unified checklists (file/lang/general)
    Dev->>Dev: review diff, report violations
```

### `initTool` workflow text changes

The `INIT_WORKFLOW` constant in `initTool.ts` must be updated:

- **Remove** the entire "Fetch the relevant guidelines" step (the `list_guideline_tags` → map tags → `get_guidelines_by_tags` sequence).
- **Renumber** the remaining steps so "Fetch the relevant checklists" (`get_review_checklists`) becomes the single retrieval step, followed by review and reporting.
- **Reword** references to "guidelines and review checklists" down to "review checklists" throughout (server instructions, step prose, and the reporting rules that say "guideline or checklist item" become "checklist item").
- The scope/repo questions (step 1a/1b) and the anti-hallucination reporting rules (steps 5–6) are unaffected in substance and are retained.

### `mcpServer` registration changes

In `buildMcpServer()`:

- **Remove** the `server.registerTool('list_guideline_tags', …)` and `server.registerTool('get_guidelines_by_tags', …)` blocks.
- **Remove** the imports of `listTagsTool`, `getByTagsTool`, and `tagGuidelineService` (`findGuidelinesByTagNames`, `listTagsWithCounts`).
- **Update** `SERVER_INSTRUCTIONS` to describe a single checklist-based self-check (drop "guidelines and review checklists" phrasing).
- Keep the `init` and `get_review_checklists` registrations. `get_review_checklists` (and its `checklistMatchService`/`checklistMatcher` backing) is **unchanged**.

## Components and Interfaces

The impact splits into three tiers: the MCP self-check path (primary target), the shared data/schema layer, and the broader admin/REST surface that also references guidelines (must be reconciled so the build stays green).

### Tier 1 — MCP self-check (primary)

| File | Change |
|---|---|
| `prisma/schema.prisma` | Merge models; remove `Guideline`, `Tag`, `GuidelineEmbedding`; drop dead fields; update `User` relations |
| `src/mcp/initTool.ts` | Update `INIT_WORKFLOW` + server-facing text to the checklist-only flow |
| `src/mcp/mcpServer.ts` | Deregister the two tag tools; drop their imports; update `SERVER_INSTRUCTIONS` |
| `src/mcp/getByTagsTool.ts` | **Remove** |
| `src/mcp/listTagsTool.ts` | **Remove** |
| `src/mcp/formatGuidelines.ts` | **Remove** |
| `src/mcp/checklistMatcher.ts` | **Unchanged** (file/language/general matching retained) |
| `src/mcp/getChecklistsTool.ts` | **Unchanged** |

### Tier 2 — Data / seed / matching services

| File | Change |
|---|---|
| `prisma/seed.ts` | Remove the `Tag` seeding block (CSS/JavaScript/Python); keep users, categories, AI configs |
| `src/services/tagGuidelineService.ts` | **Remove** (its consumers are the deregistered tools) |
| `src/services/checklistMatchService.ts` | **Unchanged** (already queries `ReviewChecklist`) |
| Prisma migration (new) | Copy guidelines → checklists, then drop retired tables (see Migration Strategy) |

### Tier 3 — Admin API & REST retrieval (impact to reconcile — discovered during exploration)

These are **not** part of the MCP self-check but reference the removed models, so they will fail to compile/build after the schema change and must be addressed. Flagged here for the requirements/tasks phase to scope explicitly:

| File | Why it's impacted | Suggested direction |
|---|---|---|
| `src/services/guidelineService.ts` | Entire service is guideline/tag CRUD, semantic search, export/import over `Guideline`/`Tag`/`GuidelineEmbedding` | Remove, or fold any still-needed operations into `reviewChecklistService` |
| `src/routes/v1/guidelines.ts` | REST CRUD for guidelines | Remove route + unmount |
| `src/routes/v1/tags.ts` | REST CRUD for tags (backed by `guidelineService`) | Remove route + unmount |
| `src/routes/index.ts` | Mounts `/guidelines` and `/tags` | Remove those mounts |
| `src/services/retrievalService.ts` | `/retrieval` REST endpoint queries **both** `ReviewChecklist` and `Guideline` (via `GuidelineEmbedding`) and merges them | Remove the guideline query/merge; return checklists only |
| `src/types/api.ts` | `RankedGuideline` type + `guidelines` field in `RetrievalResponse` | Remove guideline-shaped types/fields |
| Frontend (separate app, outside `backend/`) | Any admin screens managing guidelines/tags separately from checklists | **Investigate** — out of scope for this backend spec, but call out for coordination |

> Note: `src/routes/v1/retrieval.ts` + `retrievalService.ts` form a REST retrieval API distinct from the MCP self-check. The user's decision retires the *tag-based MCP tools*; the REST `/retrieval` endpoint's guideline branch is dead once `Guideline`/`GuidelineEmbedding` are dropped and must be reconciled to keep the build green. Whether to keep AI/similarity retrieval on the REST side (over `ReviewChecklistEmbedding`) is a scoping decision for requirements — the **MCP self-check** explicitly uses no AI/similarity.

### Tests impacted

| Test file | Change |
|---|---|
| `src/mcp/mcp.integration.test.ts` | Drop assertions for `list_guideline_tags` / `get_guidelines_by_tags`; assert only `init` + `get_review_checklists` are registered |
| `src/mcp/checklistMatcher.test.ts` | **Unchanged** (matcher logic unchanged) — re-run to confirm |
| `src/mcp/formatChecklists.test.ts` | **Unchanged** — re-run to confirm |
| `formatGuidelines` tests (if any) | Remove alongside `formatGuidelines.ts` |

## Correctness Properties

High-level invariants the merge must uphold (to be refined into testable properties/acceptance criteria in the requirements phase):

### Property 1: No content loss on merge
For every pre-migration `Guideline`, exactly one post-migration `ReviewChecklist` exists with `description` equal to the guideline's `content`, the same `severity`, `categoryId` null, `filePatterns` empty, and the same `id`.

**Validates: Requirements 2.1, 2.2, 2.3, 2.6, 2.8**

### Property 2: Row-count conservation
Post-migration `ReviewChecklist` count equals pre-migration `ReviewChecklist` count plus `Guideline` count (assuming no id collisions, which is guaranteed by disjoint uuid PKs).

**Validates: Requirements 2.12**

### Property 3: Tag-to-language fidelity
For every migrated guideline, its set of tag names equals the set of values in the resulting `ReviewChecklist.languages`; a tag-less guideline yields an empty `languages[]`.

**Validates: Requirements 2.4, 2.5**

### Property 4: Authorship preservation
For every migrated guideline, `createdById` and `updatedById` on the resulting checklist equal the guideline's original values (including `NULL`).

**Validates: Requirements 2.7**

### Property 5: General-applicability preservation
A migrated guideline with no tags and no file patterns is matched as a `general` checklist and therefore appears for any diff — matching the previous behavior of an untagged, always-relevant guideline.

**Validates: Requirements 3.8**

### Property 6: Existing checklists untouched
Every pre-migration `ReviewChecklist` retains its `description`, `severity`, `categoryId`, `languages`, `filePatterns`, `references`, and authorship; only the dead columns are removed.

**Validates: Requirements 1.5, 2.9**

### Property 7: Tool-surface reduction
After the change the MCP server registers exactly `init` and `get_review_checklists` and no tag tools; the `init` workflow references only the checklist retrieval path.

**Validates: Requirements 3.1, 3.2, 3.5, 3.6**

### Property 8: Matcher stability
For any diff, `get_review_checklists` returns the same results for pre-existing checklists before and after the merge (matcher logic is unchanged).

**Validates: Requirements 3.3, 3.7**

## Error Handling

The unified path inherits the existing `get_review_checklists` error behavior; no new error surfaces are introduced by the merge itself.

- **Retrieval failure:** `makeGetChecklistsHandler` catches any thrown error, logs server-side via `deps.logger?.error`, and returns an `isError: true` result with a generic message. Detailed errors are not leaked to the MCP client. (Unchanged.)
- **No matching checklists:** the matcher returns an empty set; `formatChecklistsAsMarkdown` renders a "nothing extra to verify" message. General (untagged/pattern-less) checklists — including migrated tag-less guidelines — still apply broadly. (Unchanged.)
- **Migration failure:** because copy precedes drop within one migration, a failure before the drop step leaves source tables intact; a failure is surfaced by Prisma and the migration is not marked applied. A pre-migration backup is the recovery path for the irreversible drop step.
- **Authorship on deleted users:** `createdBy`/`updatedBy` use `onDelete: SetNull`, so removing a user nulls the reference rather than deleting the checklist. (Preserved from both source models.)

## Testing Strategy

### Unit / component

- **Matcher (`checklistMatcher`)** — existing tests continue to cover file-pattern, language, and general matching plus ranking. No logic change; used as a regression guard.
- **Formatter (`formatChecklists`)** — existing determinism tests continue to apply.

### Integration

- **MCP server registration** — update `mcp.integration.test.ts` to assert the tool set is exactly `{ init, get_review_checklists }` and that the two tag tools are absent.
- **`init` workflow content** — assert the returned workflow no longer references `list_guideline_tags` / `get_guidelines_by_tags` and drives the checklist-only path.

### Migration verification

- On a seeded/representative database: assert post-migration `ReviewChecklist` row count equals pre-migration `ReviewChecklist` + `Guideline` counts; spot-check that a tagged guideline's tags landed in `languages[]`, that `createdById`/`updatedById` are preserved, and that `Guideline`/`Tag`/`GuidelineEmbedding` tables no longer exist.

### Build gate

- After schema + code changes, the TypeScript build must pass — this is the forcing function that surfaces every Tier-3 reference to the removed models.

## Dependencies

- **Prisma** — schema change + a new forward-only migration.
- **PostgreSQL** (with `pgvector`) — target database; `pgvector` remains for the reserved `ReviewChecklistEmbedding` but is not exercised by this feature.
- **`@modelcontextprotocol/sdk`** — MCP server/tool registration (existing).
- No new third-party dependencies are introduced. The AI provider / embedding stack is **not** used by the unified self-check path.
