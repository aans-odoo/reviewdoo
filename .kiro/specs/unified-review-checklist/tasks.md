# Implementation Plan

## Overview

This plan merges the `Guideline` model into a single canonical `ReviewChecklist` model, migrates existing guideline data with authorship preserved, collapses the MCP self-check to one AI-free tool, scopes the REST `/retrieval` endpoint to `ReviewChecklist`, and removes all admin guideline/tag code. Tasks are ordered so the schema and migration land first, followed by the MCP, REST, admin, and seed changes, with a final build/test gate that surfaces any residual references to the removed models.

Important that you dont add unnecessary comments in the geenrated code like this code is for this req/task/etc. only add comments that explains some design decision or why we need it.

## Task Dependency Graph

```mermaid
graph TD
    T1[1. Schema change] --> T2[2. Data migration]
    T1 --> T3[3. MCP self-check collapse]
    T1 --> T4[4. REST /retrieval scoping]
    T1 --> T5[5. Admin route/service cleanup]
    T1 --> T6[6. Seed cleanup]
    T2 --> T7[7. Tests + verification gate]
    T3 --> T7
    T4 --> T7
    T5 --> T7
    T6 --> T7
```

```json
{
  "waves": [
    { "wave": 1, "tasks": ["1"] },
    { "wave": 2, "tasks": ["2", "3", "4", "5", "6"] },
    { "wave": 3, "tasks": ["7"] }
  ]
}
```

## Tasks

- [x] 1. Update the Prisma schema to the unified model
  - Merge `Guideline` into `ReviewChecklist`; delete the `Guideline` model.
  - Remove the `Tag` model, the `guidelines`/`tags` relation, and the implicit `_GuidelineToTag` join.
  - Remove the `GuidelineEmbedding` model.
  - Remove the dead `ReviewChecklist` fields: `upvoteCount`, `downvoteCount`, `repositoryId`, `teamId`.
  - Keep `id`, `description`, `severity`, `categoryId`/`category` (SetNull), `languages`, `filePatterns`, `references`, `embedding` (ReviewChecklistEmbedding, optional), `createdBy`/`updatedBy` (SetNull), `createdAt`, `updatedAt`, and indexes on `severity`, `categoryId`, `languages`, `createdById`.
  - On `User`, remove `createdGuidelines`/`updatedGuidelines`; keep `createdReviewChecklists`/`updatedReviewChecklists`.
  - Run `prisma format` / `prisma validate` to confirm the schema is valid.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9_

- [x] 2. Author the forward-only data migration
- [x] 2.1 Generate the migration and order the statements copy-before-drop
  - Create the migration via `prisma migrate dev` and hand-edit the SQL so all data moves happen before any `DROP`.
  - Drop only the dead columns (`upvoteCount`, `downvoteCount`, `repositoryId`, `teamId`) from the existing `ReviewChecklist` table, leaving all other checklist data intact.
  - _Requirements: 2.1, 2.9_
- [x] 2.2 Copy `Guideline` rows into `ReviewChecklist`
  - Insert one checklist per guideline: `description = content`, `severity` copied, `languages` = deduplicated set of associated `Tag.name` (empty array when untagged), `categoryId = NULL`, `filePatterns = '{}'`.
  - Reuse the guideline `id` as the checklist `id`; preserve `createdById`, `updatedById`, `createdAt`, `updatedAt` exactly, including nulls (no default substitution).
  - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8_
- [x] 2.3 Drop the retired tables
  - After the copy, `DROP TABLE` `_GuidelineToTag`, `GuidelineEmbedding`, `Guideline`, `Tag` (leaving `GuidelineEmbedding` vectors unmigrated by design).
  - _Requirements: 2.10, 2.11_
- [x] 2.4 Verify migration integrity on a seeded database
  - Confirm post-migration `ReviewChecklist` count = pre-migration checklist count + guideline count.
  - Spot-check a tagged guideline's tag names landed in `languages`, authorship preserved, and the dropped tables no longer exist.
  - _Requirements: 2.12, 7.5_

- [x] 3. Collapse the MCP self-check to a single AI-free tool
- [x] 3.1 Update the `init` workflow text
  - In `src/mcp/initTool.ts`, remove the "Fetch the relevant guidelines" step (`list_guideline_tags` → `get_guidelines_by_tags`), renumber remaining steps so `get_review_checklists` is the sole retrieval step, and reword "guidelines and review checklists" / "guideline or checklist item" to checklist-only phrasing.
  - _Requirements: 3.5, 3.6_
- [x] 3.2 Deregister the tag tools in `mcpServer.ts`
  - Remove the `list_guideline_tags` and `get_guidelines_by_tags` registrations and their imports (`listTagsTool`, `getByTagsTool`, `tagGuidelineService`), and update `SERVER_INSTRUCTIONS` to the checklist-only wording. Keep `init` and `get_review_checklists` registered.
  - _Requirements: 3.1, 3.2, 3.6_
- [x] 3.3 Remove the retired MCP tool files
  - Delete `src/mcp/getByTagsTool.ts`, `src/mcp/listTagsTool.ts`, and `src/mcp/formatGuidelines.ts`. Leave `checklistMatcher.ts` and `getChecklistsTool.ts` unchanged.
  - _Requirements: 3.3, 3.4, 5.5_

- [x] 4. Scope the REST `/retrieval` endpoint to ReviewChecklist
  - In `src/services/retrievalService.ts`, remove the `Guideline`/`GuidelineEmbedding` query and merge; keep embedding similarity retrieval over `ReviewChecklist` via `ReviewChecklistEmbedding`, returning checklist results only.
  - In `src/types/api.ts`, remove the `RankedGuideline` type and the `guidelines` field from `RetrievalResponse`.
  - _Requirements: 4.1, 4.2, 4.3, 4.4_

- [x] 5. Remove admin guideline/tag routes and services
  - Delete `src/services/guidelineService.ts` and `src/services/tagGuidelineService.ts`.
  - Delete the `/guidelines` and `/tags` route files and remove their mounts in `src/routes/index.ts`.
  - Grep for and remove any remaining imports/references to the deleted files.
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [x] 6. Clean up the seed script
  - In `prisma/seed.ts`, remove the Tag seeding block (CSS/JavaScript/Python); keep users, categories, and AI model config seeding intact and idempotent.
  - _Requirements: 6.1, 6.2_

- [x] 7. Update tests and run the full verification gate
- [x] 7.1 Update MCP integration tests
  - In `src/mcp/mcp.integration.test.ts`, assert the registered tool set is exactly `{ init, get_review_checklists }` and drop assertions for the removed tag tools; remove any `formatGuidelines` tests.
  - _Requirements: 7.3_
- [x] 7.2 Regenerate the Prisma client and run build + tests
  - Run `prisma generate`, then the TypeScript build as the forcing function to surface any residual references to the removed models.
  - Run the test suite; confirm `checklistMatcher.test.ts` and `formatChecklists.test.ts` pass without logic changes.
  - _Requirements: 7.1, 7.2, 7.4_

## Notes

- The migration is forward-only and irreversible (`DROP TABLE`); take a database backup before applying in any shared/production environment.
- `checklistMatcher.ts`, `getChecklistsTool.ts`, `checklistMatchService.ts`, and the checklist formatter are intentionally unchanged and act as regression guards.
- `ReviewChecklistEmbedding` remains for the REST `/retrieval` endpoint and reserved future AI scope; the MCP self-check stays AI-free.
- Frontend admin screens for guidelines/tags live outside `backend/` and are out of scope here — flag for separate coordination.
