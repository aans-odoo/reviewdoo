# Requirements Document

## Introduction

Reviewdoo currently maintains two structurally similar knowledge-base models that both feed the pre-submit self-check flow: `Guideline` (retrieved by tag) and `ReviewChecklist` (retrieved by matching a diff's changed files, languages, and glob patterns). Because both are now hand-authored by developers, the historical split no longer serves a purpose.

This feature merges `Guideline` into a single canonical `ReviewChecklist` model, retires the tag-based retrieval path, and migrates all existing guideline data into the unified model with authorship preserved. The end state is one model (`ReviewChecklist`), one MCP retrieval tool (`get_review_checklists`) backed by the existing deterministic file/language/general matcher, and no AI/similarity retrieval in the MCP self-check path. The REST `/retrieval` endpoint (distinct from the MCP self-check) keeps embedding-based similarity retrieval but scoped to `ReviewChecklist` only. The `Guideline`, `Tag`, `_GuidelineToTag`, and `GuidelineEmbedding` tables are dropped, along with dead `ReviewChecklist` columns.

These requirements are derived from the approved design document and are traceable to its correctness Properties 1-8. The TypeScript build passing after all changes is the forcing function that surfaces every reference to the removed models.

### Scope and Assumptions

- Frontend admin screens that manage guidelines or tags live in a separate application outside the `backend/` directory. They are out of scope for this backend spec but are flagged for coordination.
- `ReviewChecklistEmbedding` is retained as reserved future scope; it is not populated or queried by the MCP self-check. The REST `/retrieval` endpoint continues to query it.
- Existing `GuidelineEmbedding` vectors are intentionally not migrated; they would be regenerated later from `description` if AI similarity is revisited.
- Because `DROP TABLE` is irreversible, the migration is forward-only and a database backup is an operational prerequisite for shared/production environments.

## Glossary

- **Reviewdoo_Backend**: The Node.js/TypeScript backend service in the `backend/` directory that hosts the REST API, the MCP server, and the Prisma data layer.
- **Prisma_Schema**: The `prisma/schema.prisma` definition of the data models.
- **Data_Migration**: The single forward-only Prisma migration that performs the data-preserving merge.
- **ReviewChecklist**: The unified, canonical model for review rules after the merge.
- **Guideline**: The legacy tag-retrieved rule model being merged and removed.
- **Tag**: The legacy concern-axis model (and its `_GuidelineToTag` join) being removed.
- **GuidelineEmbedding**: The legacy embedding model for guidelines being removed.
- **ReviewChecklistEmbedding**: The embedding model for checklists, retained for the REST `/retrieval` endpoint and reserved future scope.
- **MCP_Server**: The Model Context Protocol server built by `buildMcpServer()` that registers self-check tools.
- **Init_Workflow**: The `INIT_WORKFLOW` text returned by the MCP `init` tool describing the self-check steps.
- **Checklist_Matcher**: The existing deterministic file/language/general matcher (`checklistMatcher`) backing `get_review_checklists`.
- **Retrieval_Service**: The REST `/retrieval` endpoint implementation in `retrievalService.ts`.
- **Seed_Script**: The `prisma/seed.ts` database seeding script.
- **Build_System**: The TypeScript compiler invoked by the project's build command.

## Requirements

### Requirement 1: Unified ReviewChecklist Data Model

**User Story:** As a Reviewdoo maintainer, I want a single canonical `ReviewChecklist` model, so that review rules are defined in one place without a redundant guideline/tag structure.

#### Acceptance Criteria

1. THE Prisma_Schema SHALL define ReviewChecklist as the sole knowledge-base model for review rules.
2. THE Prisma_Schema SHALL exclude any Guideline model definition.
3. THE Prisma_Schema SHALL exclude any Tag model definition and the `_GuidelineToTag` join relation.
4. THE Prisma_Schema SHALL exclude any GuidelineEmbedding model definition.
5. THE ReviewChecklist model SHALL exclude the `upvoteCount`, `downvoteCount`, `repositoryId`, and `teamId` fields.
6. THE ReviewChecklist model SHALL retain the fields `id`, `description`, `severity`, `categoryId`, `languages`, `filePatterns`, `references`, `createdById`, `updatedById`, `createdAt`, and `updatedAt`.
7. THE ReviewChecklist model SHALL retain an optional `embedding` relation to ReviewChecklistEmbedding.
8. THE User model SHALL define the `createdReviewChecklists` and `updatedReviewChecklists` relations.
9. THE User model SHALL exclude the `createdGuidelines` and `updatedGuidelines` relations.

### Requirement 2: Data-Preserving Migration with Authorship Preservation

**User Story:** As a Reviewdoo maintainer, I want all existing guideline data migrated into `ReviewChecklist` without loss, so that no hand-authored content or authorship is discarded during the merge.

#### Acceptance Criteria

1. WHEN the Data_Migration runs, THE Data_Migration SHALL copy every Guideline row into a ReviewChecklist row before dropping any source table.
2. WHEN the Data_Migration copies a Guideline, THE Data_Migration SHALL set the ReviewChecklist `description` equal to the Guideline `content`.
3. WHEN the Data_Migration copies a Guideline, THE Data_Migration SHALL set the ReviewChecklist `severity` equal to the Guideline `severity`.
4. WHEN the Data_Migration copies a Guideline, THE Data_Migration SHALL set the ReviewChecklist `languages` equal to the set of names of the Tag records associated with that Guideline.
5. IF a Guideline has no associated Tag records, THEN THE Data_Migration SHALL set the ReviewChecklist `languages` to an empty array.
6. WHEN the Data_Migration copies a Guideline, THE Data_Migration SHALL set the ReviewChecklist `categoryId` to null and `filePatterns` to an empty array.
7. WHEN the Data_Migration copies a Guideline, THE Data_Migration SHALL preserve the `createdById`, `updatedById`, `createdAt`, and `updatedAt` values, including null authorship values.
8. WHEN the Data_Migration copies a Guideline, THE Data_Migration SHALL reuse the Guideline `id` as the resulting ReviewChecklist `id`.
9. WHEN the Data_Migration runs, THE Data_Migration SHALL retain every existing ReviewChecklist row with its `description`, `severity`, `categoryId`, `languages`, `filePatterns`, `references`, and authorship unchanged, removing only the dead columns identified in Requirement 1.5.
10. WHEN the copy steps complete, THE Data_Migration SHALL drop the `_GuidelineToTag`, `GuidelineEmbedding`, `Guideline`, and `Tag` tables.
11. WHEN the Data_Migration runs, THE Data_Migration SHALL leave GuidelineEmbedding vectors unmigrated.
12. WHEN the Data_Migration completes, THE post-migration ReviewChecklist row count SHALL equal the pre-migration ReviewChecklist row count plus the pre-migration Guideline row count.

### Requirement 3: AI-Free MCP Self-Check Tooling

**User Story:** As a developer running the pre-submit self-check, I want a single deterministic checklist retrieval tool, so that the self-check is consistent, AI-free, and simple.

#### Acceptance Criteria

1. WHEN `buildMcpServer()` builds the server, THE MCP_Server SHALL register exactly the `init` and `get_review_checklists` tools.
2. THE MCP_Server SHALL exclude registration of the `list_guideline_tags` and `get_guidelines_by_tags` tools.
3. THE `get_review_checklists` tool SHALL use the existing Checklist_Matcher file/language/general matching logic without modification.
4. THE MCP self-check retrieval path SHALL operate without invoking AI or similarity retrieval.
5. THE Init_Workflow SHALL reference only the checklist retrieval step and SHALL exclude any tag-lookup step.
6. THE Init_Workflow and the MCP_Server instructions SHALL describe rules as "review checklists" and "checklist item" rather than "guidelines".
7. WHEN `get_review_checklists` is invoked for a given diff, THE Checklist_Matcher SHALL return the same results for pre-existing checklists as it returned before the merge.
8. WHEN a migrated Guideline has no languages and no file patterns, THE Checklist_Matcher SHALL treat the resulting ReviewChecklist as a general checklist that applies to any diff.

### Requirement 4: REST /retrieval Endpoint Scoped to ReviewChecklist

**User Story:** As a consumer of the REST `/retrieval` endpoint, I want similarity retrieval scoped to `ReviewChecklist` only, so that the endpoint keeps working after the guideline model is removed.

#### Acceptance Criteria

1. WHEN the Retrieval_Service handles a request, THE Retrieval_Service SHALL perform embedding-based similarity retrieval over ReviewChecklist records via ReviewChecklistEmbedding.
2. THE Retrieval_Service SHALL exclude any query against the Guideline or GuidelineEmbedding tables.
3. WHEN the Retrieval_Service returns a response, THE Retrieval_Service SHALL include only checklist results and SHALL exclude guideline results.
4. THE `RetrievalResponse` type SHALL exclude the `guidelines` field, and THE `api` types SHALL exclude the `RankedGuideline` type.

### Requirement 5: Admin Route and Service Cleanup

**User Story:** As a Reviewdoo maintainer, I want all guideline and tag admin code removed, so that the codebase contains no references to the deleted models.

#### Acceptance Criteria

1. THE Reviewdoo_Backend SHALL remove the `guidelineService.ts` service.
2. THE Reviewdoo_Backend SHALL remove the `tagGuidelineService.ts` service.
3. THE Reviewdoo_Backend SHALL remove the `/guidelines` route and its mount in the route index.
4. THE Reviewdoo_Backend SHALL remove the `/tags` route and its mount in the route index.
5. THE Reviewdoo_Backend SHALL remove the MCP files `getByTagsTool.ts`, `listTagsTool.ts`, and `formatGuidelines.ts`.

### Requirement 6: Seed Data Cleanup

**User Story:** As a Reviewdoo maintainer, I want the seed script to stop seeding tags, so that seeding aligns with the unified model.

#### Acceptance Criteria

1. THE Seed_Script SHALL exclude the Tag seeding block.
2. THE Seed_Script SHALL retain the seeding of users, categories, and AI model configurations.

### Requirement 7: Build and Test Verification

**User Story:** As a Reviewdoo maintainer, I want the build and tests to pass after the merge, so that I can be confident every reference to the removed models has been reconciled.

#### Acceptance Criteria

1. WHEN the Build_System compiles the Reviewdoo_Backend after all changes, THE Build_System SHALL complete without errors.
2. THE Reviewdoo_Backend source SHALL contain no references to the Guideline, Tag, or GuidelineEmbedding models.
3. WHEN the MCP integration tests run, THE tests SHALL assert that the registered tool set is exactly `init` and `get_review_checklists`.
4. WHEN the Checklist_Matcher and checklist formatter tests run, THE tests SHALL pass without modification to the matcher or formatter logic.
5. WHEN migration verification runs on a seeded database, THE verification SHALL confirm the row-count conservation from Requirement 2.12, confirm that a tagged guideline's tag names landed in `languages`, confirm that `createdById` and `updatedById` are preserved, and confirm that the `Guideline`, `Tag`, and `GuidelineEmbedding` tables no longer exist.
