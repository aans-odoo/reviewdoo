# Design Document: Tag-Based Embedding Updates

## Overview

This design implements automatic embedding regeneration when tags are modified, ensuring semantic search results remain accurate and consistent with current tag associations. The system will include tags in guideline embeddings and handle cascading updates through a dedicated Side Effect Handler module that maintains transactional integrity.

### Current State

The existing system generates embeddings for guidelines using only their content field. When guidelines are created or their content is updated, the `guidelineService.ts` calls the AI provider to generate an embedding vector and stores it in the `GuidelineEmbedding` table. However:

1. **Tags are not included in embeddings**: The embedded text is just the guideline content, so semantic search cannot match based on tag names
2. **No side-effect handling**: When tags are renamed or deleted, affected guideline embeddings are not updated
3. **No transactional rollback**: If embedding generation fails partway through a batch operation, there's no mechanism to restore previous embeddings
4. **Tight coupling**: Embedding logic is embedded directly in the service layer without separation of concerns

### Proposed Changes

1. **Tag-Aware Embedding Generation**: Format embedded text as `"[tag1, tag2] content"` with alphabetically sorted tags
2. **Side Effect Handler Module**: New module that orchestrates embedding updates when tags are modified
3. **Transactional Rollback**: Use Prisma transactions with in-memory embedding backups for rollback capability
4. **Validation-First Approach**: Validate all operations before starting expensive embedding API calls
5. **Batch Processing**: Process multiple embedding updates efficiently with parallel execution and rate limiting

### Design Goals

- **Data Consistency**: All embedding updates succeed or all are rolled back atomically
- **Clean Architecture**: Side-effect handling logic is modular, testable, and loosely coupled
- **Performance**: Batch and parallelize embedding generation where possible
- **Observability**: Comprehensive logging for debugging and monitoring
- **Resilience**: Graceful handling of API failures with descriptive error messages

## Architecture

### System Components

```mermaid
graph TB
    API[API Routes] --> GS[Guideline Service]
    GS --> SEH[Side Effect Handler]
    GS --> VAL[Validation Layer]
    SEH --> EG[Embedding Generator]
    SEH --> TM[Transaction Manager]
    SEH --> BM[Backup Manager]
    EG --> AIP[AI Provider]
    TM --> DB[(PostgreSQL + pgvector)]
    
    style SEH fill:#e1f5ff
    style EG fill:#fff4e1
    style TM fill:#ffe1e1
```

### Component Responsibilities

**Guideline Service** (`guidelineService.ts`)
- Exposes public API for guideline and tag CRUD operations
- Validates input before delegating to Side Effect Handler
- Coordinates between validation, side-effect handling, and database operations
- Returns formatted responses to API routes

**Side Effect Handler** (new: `sideEffectHandler.ts`)
- Identifies affected guidelines when tags are modified
- Orchestrates embedding regeneration for affected guidelines
- Manages embedding backups for rollback capability
- Handles batch processing with parallelization and rate limiting
- Provides detailed error reporting with failure context

**Embedding Generator** (new: `embeddingGenerator.ts`)
- Formats embedded text with tags: `"[tag1, tag2] content"`
- Calls AI provider to generate embedding vectors
- Handles AI provider errors (rate limits, token limits, network failures)
- Supports batch embedding generation where provider allows

**Transaction Manager** (Prisma Client)
- Provides database transaction boundaries
- Ensures atomicity of multi-step operations
- Handles database-level locking for concurrent modifications
- Rolls back all changes on failure

**Backup Manager** (in-memory within Side Effect Handler)
- Stores original embedding vectors before modification
- Restores embeddings on operation failure
- Clears backups on operation success

### Data Flow

#### Tag Rename Flow

```mermaid
sequenceDiagram
    participant API
    participant GS as Guideline Service
    participant VAL as Validation
    participant SEH as Side Effect Handler
    participant EG as Embedding Generator
    participant DB as Database
    
    API->>GS: updateTag(id, newName)
    GS->>VAL: validate(newName, checkDuplicate)
    VAL-->>GS: validation passed
    GS->>DB: begin transaction
    GS->>SEH: handleTagRename(tagId, newName)
    SEH->>DB: find affected guidelines
    SEH->>SEH: backup embeddings
    loop For each guideline
        SEH->>EG: generateEmbedding(formattedText)
        EG->>AIP: API call
        AIP-->>EG: vector
        EG-->>SEH: vector
        SEH->>DB: update embedding
    end
    SEH->>DB: update tag name
    SEH-->>GS: success
    GS->>DB: commit transaction
    GS-->>API: updated tag
```

#### Rollback on Failure Flow

```mermaid
sequenceDiagram
    participant SEH as Side Effect Handler
    participant EG as Embedding Generator
    participant BM as Backup Manager
    participant DB as Database
    
    SEH->>BM: backup embeddings
    BM-->>SEH: backups stored
    SEH->>EG: generateEmbedding(guideline1)
    EG-->>SEH: vector1
    SEH->>DB: update embedding1
    SEH->>EG: generateEmbedding(guideline2)
    EG-->>SEH: ERROR (rate limit)
    SEH->>BM: restore embeddings
    BM->>DB: restore embedding1
    BM-->>SEH: restored
    SEH->>DB: rollback transaction
    SEH-->>GS: error with context
```

## Components and Interfaces

### Embedding Generator Interface

```typescript
// backend/src/services/embeddingGenerator.ts

export interface EmbeddingGeneratorConfig {
  maxConcurrent: number;      // Max parallel embedding requests
  batchSize: number;          // Batch size for providers that support batching
  retryAttempts: number;      // Number of retry attempts on transient failures
}

export interface EmbeddingInput {
  guidelineId: string;
  content: string;
  tags: Array<{ id: string; name: string }>;
}

export interface EmbeddingResult {
  guidelineId: string;
  vector: number[];
  embeddedText: string;       // The formatted text that was embedded
}

export interface EmbeddingError {
  guidelineId: string;
  error: Error;
  errorType: 'RATE_LIMIT' | 'TOKEN_LIMIT' | 'NETWORK' | 'UNKNOWN';
}

export class EmbeddingGenerator {
  constructor(
    private aiProvider: AIProvider,
    private config: EmbeddingGeneratorConfig
  ) {}

  /**
   * Format embedded text with tags
   * Tags are sorted alphabetically for deterministic output
   */
  formatEmbeddedText(content: string, tags: Array<{ name: string }>): string;

  /**
   * Generate embedding for a single guideline
   * Throws on failure
   */
  async generateEmbedding(input: EmbeddingInput): Promise<EmbeddingResult>;

  /**
   * Generate embeddings for multiple guidelines in parallel
   * Returns results and errors separately
   */
  async generateEmbeddingBatch(
    inputs: EmbeddingInput[]
  ): Promise<{
    results: EmbeddingResult[];
    errors: EmbeddingError[];
  }>;
}
```

### Side Effect Handler Interface

```typescript
// backend/src/services/sideEffectHandler.ts

export interface SideEffectHandlerConfig {
  embeddingGenerator: EmbeddingGenerator;
  prisma: PrismaClient;
  logger: Logger;
  warningThreshold: number;   // Log warning if more than N guidelines affected
  progressThreshold: number;  // Provide progress feedback if more than N guidelines
}

export interface TagRenameResult {
  updatedTag: Tag;
  affectedGuidelineCount: number;
  embeddingsRegenerated: number;
  duration: number;
}

export interface TagDeleteResult {
  deletedTagId: string;
  affectedGuidelineCount: number;
  embeddingsRegenerated: number;
  duration: number;
}

export interface GuidelineUpdateResult {
  updatedGuideline: Guideline;
  embeddingRegenerated: boolean;
  duration: number;
}

export class SideEffectHandler {
  constructor(private config: SideEffectHandlerConfig) {}

  /**
   * Handle tag rename with embedding updates
   * Runs in transaction, rolls back on failure
   */
  async handleTagRename(
    tagId: string,
    newName: string,
    userId: string
  ): Promise<TagRenameResult>;

  /**
   * Handle tag deletion with embedding updates
   * Runs in transaction, rolls back on failure
   */
  async handleTagDelete(
    tagId: string,
    userId: string
  ): Promise<TagDeleteResult>;

  /**
   * Handle guideline tag association changes with embedding update
   * Runs in transaction, rolls back on failure
   */
  async handleGuidelineTagUpdate(
    guidelineId: string,
    newTagIds: string[],
    userId: string
  ): Promise<GuidelineUpdateResult>;

  /**
   * Handle guideline content and tag update with single embedding regeneration
   * Runs in transaction, rolls back on failure
   */
  async handleGuidelineUpdate(
    guidelineId: string,
    content: string | undefined,
    tagIds: string[] | undefined,
    userId: string
  ): Promise<GuidelineUpdateResult>;
}
```

### Backup Manager (Internal to Side Effect Handler)

```typescript
interface EmbeddingBackup {
  guidelineId: string;
  vector: number[];
  embeddingId: string;
}

class BackupManager {
  private backups: Map<string, EmbeddingBackup> = new Map();

  /**
   * Store embedding backup before modification
   */
  backup(guidelineId: string, vector: number[], embeddingId: string): void;

  /**
   * Restore all backed up embeddings to database
   */
  async restoreAll(prisma: PrismaClient): Promise<void>;

  /**
   * Clear all backups (called on success)
   */
  clear(): void;

  /**
   * Get count of backed up embeddings
   */
  count(): number;
}
```

## Data Models

### Existing Schema (No Changes Required)

The existing Prisma schema already supports the required functionality:

```prisma
model Tag {
  id         String      @id @default(uuid())
  name       String      @unique
  createdAt  DateTime    @default(now())
  guidelines Guideline[]
}

model Guideline {
  id          String              @id @default(uuid())
  content     String
  severity    Severity
  tags        Tag[]               // Many-to-many via implicit join table
  createdById String?
  createdBy   User?               @relation("GuidelineCreatedBy", ...)
  updatedById String?
  updatedBy   User?               @relation("GuidelineUpdatedBy", ...)
  createdAt   DateTime            @default(now())
  updatedAt   DateTime            @updatedAt
  embedding   GuidelineEmbedding?
}

model GuidelineEmbedding {
  id           String                 @id @default(uuid())
  vector       Unsupported("vector")  // pgvector type
  guidelineId  String                 @unique
  guideline    Guideline              @relation(...)
  createdAt    DateTime               @default(now())
}
```

### Key Relationships

- **Tag ↔ Guideline**: Many-to-many relationship via implicit `_GuidelineToTag` join table
- **Guideline ↔ GuidelineEmbedding**: One-to-one relationship with cascade delete
- **Guideline → User**: Many-to-one for createdBy and updatedBy tracking

### Database Operations

**Finding Affected Guidelines**
```typescript
// Find all guidelines associated with a tag
const affectedGuidelines = await prisma.guideline.findMany({
  where: { tags: { some: { id: tagId } } },
  include: { tags: true, embedding: true }
});
```

**Updating Embedding Vector**
```typescript
// Update embedding vector using raw SQL (pgvector type)
await prisma.$executeRawUnsafe(
  `UPDATE "GuidelineEmbedding" 
   SET vector = $1::vector 
   WHERE "guidelineId" = $2`,
  `[${vector.join(',')}]`,
  guidelineId
);
```

**Transaction with Rollback**
```typescript
await prisma.$transaction(async (tx) => {
  // All operations here are atomic
  // Automatic rollback on thrown error
  await tx.tag.update({ where: { id: tagId }, data: { name: newName } });
  // ... embedding updates
});
```

## Error Handling

### Error Types

**Validation Errors** (400 Bad Request)
- Empty tag name
- Duplicate tag name
- Non-existent tag ID
- Non-existent guideline ID
- Invalid tag ID references

**Conflict Errors** (409 Conflict)
- Concurrent tag modification detected
- Tag name already exists

**AI Provider Errors** (502 Bad Gateway)
- Rate limit exceeded
- Token limit exceeded (content too large)
- Network timeout
- Invalid API response

**Service Unavailable Errors** (503 Service Unavailable)
- No active embedding configuration
- AI provider temporarily unavailable

### Error Handling Strategy

**Validation-First Approach**
```typescript
// Validate before starting expensive operations
async function updateTag(id: string, name: string, userId: string) {
  // 1. Validate inputs
  if (!name || !name.trim()) {
    throw new ValidationError('Tag name cannot be empty');
  }
  
  // 2. Check for duplicates
  const duplicate = await prisma.tag.findUnique({ where: { name } });
  if (duplicate && duplicate.id !== id) {
    throw new ConflictError(`Tag "${name}" already exists`);
  }
  
  // 3. Check tag exists
  const existing = await prisma.tag.findUnique({ where: { id } });
  if (!existing) {
    throw new NotFoundError('Tag not found');
  }
  
  // 4. Now proceed with side effects
  return sideEffectHandler.handleTagRename(id, name, userId);
}
```

**Transactional Rollback**
```typescript
async handleTagRename(tagId: string, newName: string, userId: string) {
  const startTime = Date.now();
  const backupManager = new BackupManager();
  
  try {
    return await this.prisma.$transaction(async (tx) => {
      // Find affected guidelines
      const affected = await tx.guideline.findMany({
        where: { tags: { some: { id: tagId } } },
        include: { tags: true, embedding: true }
      });
      
      // Backup embeddings
      for (const guideline of affected) {
        if (guideline.embedding) {
          const vector = await this.fetchVector(guideline.embedding.id);
          backupManager.backup(guideline.id, vector, guideline.embedding.id);
        }
      }
      
      // Generate new embeddings
      const inputs = affected.map(g => ({
        guidelineId: g.id,
        content: g.content,
        tags: g.tags.map(t => t.id === tagId ? { ...t, name: newName } : t)
      }));
      
      const { results, errors } = await this.embeddingGenerator.generateEmbeddingBatch(inputs);
      
      if (errors.length > 0) {
        // Throw to trigger transaction rollback
        throw new AIProviderError(
          `Failed to regenerate embeddings: ${errors[0].error.message}`,
          { guidelineId: errors[0].guidelineId, errorType: errors[0].errorType }
        );
      }
      
      // Update embeddings in database
      for (const result of results) {
        await this.updateEmbedding(tx, result.guidelineId, result.vector);
      }
      
      // Update tag name
      const updatedTag = await tx.tag.update({
        where: { id: tagId },
        data: { name: newName }
      });
      
      return {
        updatedTag,
        affectedGuidelineCount: affected.length,
        embeddingsRegenerated: results.length,
        duration: Date.now() - startTime
      };
    });
  } catch (error) {
    // Transaction automatically rolled back
    // Restore embeddings from backup (if transaction rollback didn't handle it)
    await backupManager.restoreAll(this.prisma);
    throw error;
  } finally {
    backupManager.clear();
  }
}
```

**Error Context Propagation**
```typescript
// Provide detailed error context to API layer
catch (error) {
  if (error instanceof AIProviderError) {
    const details = error.details as { guidelineId: string; errorType: string };
    this.logger.error('Embedding generation failed', {
      operation: 'tagRename',
      tagId,
      failedGuidelineId: details.guidelineId,
      errorType: details.errorType,
      message: error.message
    });
  }
  throw error;
}
```

### Specific Error Scenarios

**Rate Limit Exceeded**
```typescript
if (error.message.includes('rate limit') || error.status === 429) {
  throw new AIProviderError('Embedding API rate limit exceeded. Please try again later.', {
    errorType: 'RATE_LIMIT',
    guidelineId: input.guidelineId
  });
}
```

**Token Limit Exceeded**
```typescript
if (error.message.includes('token limit') || error.message.includes('too large')) {
  throw new AIProviderError('Guideline content is too large for embedding generation.', {
    errorType: 'TOKEN_LIMIT',
    guidelineId: input.guidelineId
  });
}
```

**Network Errors**
```typescript
if (error.code === 'ECONNREFUSED' || error.code === 'ETIMEDOUT') {
  throw new AIProviderError('Embedding service is temporarily unavailable.', {
    errorType: 'NETWORK',
    guidelineId: input.guidelineId
  });
}
```

## Testing Strategy

### Unit Testing

**Embedding Generator Tests**
- Test `formatEmbeddedText` with various tag combinations
- Test alphabetical tag sorting
- Test empty tag list handling
- Test single embedding generation with mocked AI provider
- Test batch embedding generation with mocked AI provider
- Test error handling for different AI provider failures

**Side Effect Handler Tests**
- Test tag rename with mocked embedding generator and database
- Test tag deletion with mocked embedding generator and database
- Test guideline tag update with mocked embedding generator and database
- Test rollback behavior on embedding generation failure
- Test backup and restore functionality
- Test concurrent modification handling
- Test validation before side effects
- Test logging for successful and failed operations

**Backup Manager Tests**
- Test backup storage and retrieval
- Test restore all functionality
- Test clear functionality
- Test backup count tracking

### Integration Testing

**End-to-End Tag Operations**
- Create tag, associate with guidelines, rename tag, verify embeddings updated
- Create tag, associate with guidelines, delete tag, verify embeddings updated
- Create guideline with tags, update tags, verify embedding updated
- Update guideline content and tags simultaneously, verify single embedding regeneration

**Transaction Rollback Tests**
- Mock embedding API to fail after N successful calls
- Verify all database changes are rolled back
- Verify embeddings are restored to original values
- Verify error message includes failure context

**Concurrent Modification Tests**
- Simulate concurrent tag rename operations
- Verify only one succeeds with database locking
- Verify conflict error returned to second operation

**Performance Tests**
- Test tag rename affecting 100+ guidelines
- Verify parallel embedding generation
- Verify progress logging
- Measure operation duration

### Property-Based Testing

This feature is suitable for property-based testing as it involves:
- Data transformations (embedding text formatting)
- Transactional operations with rollback guarantees
- Batch processing with atomicity requirements

Property-based tests will be written after completing the prework analysis in the Correctness Properties section below.


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property Reflection

After analyzing all acceptance criteria, I identified the following redundancies:

**Redundancy Group 1: Tag Operation Rollback**
- Properties 2.3, 2.4, 3.3, 3.4, 4.3, 4.4, and 5.4 all test rollback behavior
- These can be consolidated into a single comprehensive property: "Any operation failure triggers complete rollback"
- Property 6.5 (batch atomicity) subsumes 6.2 and 6.3

**Redundancy Group 2: Affected Guideline Identification**
- Properties 2.1 and 3.1 both test finding affected guidelines
- These can be combined into one property about correct guideline identification

**Redundancy Group 3: Embedding Regeneration with Tag Changes**
- Properties 2.2, 3.2, and 4.1 all test that embeddings are regenerated with updated tags
- These can be combined into one property about embedding content reflecting current tags

**Redundancy Group 4: Backup/Restore Round Trip**
- Properties 7.1, 7.2, 7.3, and 7.5 all relate to backup/restore correctness
- These can be consolidated into properties about backup lifecycle and restore correctness

**Redundancy Group 5: Validation Before Side Effects**
- Properties 10.1, 10.2, 10.3, 10.4, and 10.5 all test validation-first behavior
- These can be combined into a single property about validation preventing side effects

After consolidation, the following unique properties remain:

### Property 1: Embedded Text Format with Tags

*For any* guideline with a list of tags, the formatted embedded text SHALL match the pattern `"[tag1, tag2, ...] content"` where tags are comma-separated, enclosed in square brackets, and ordered alphabetically.

**Validates: Requirements 1.1, 1.3**

### Property 2: Embedded Text Format without Tags

*For any* guideline with an empty tag list, the formatted embedded text SHALL be exactly the guideline content without any tag prefix.

**Validates: Requirements 1.2**

### Property 3: Embedded Text Determinism

*For any* guideline, calling the format function multiple times with the same content and tags SHALL produce identical embedded text every time (idempotence).

**Validates: Requirements 1.4**

### Property 4: Affected Guidelines Identification

*For any* tag operation (rename or delete), the Side Effect Handler SHALL identify exactly the set of guidelines that have that tag associated, with no false positives or false negatives.

**Validates: Requirements 2.1, 3.1**

### Property 5: Embedding Reflects Current Tags

*For any* guideline, after any tag operation (rename, delete, or association change) completes successfully, the guideline's embedding SHALL be generated from text that includes exactly the current set of tag names associated with that guideline.

**Validates: Requirements 2.2, 3.2, 4.1**

### Property 6: Single Embedding Generation for Combined Updates

*For any* guideline update that modifies both content and tags simultaneously, exactly one embedding generation SHALL occur, incorporating both the new content and new tag list.

**Validates: Requirements 4.2**

### Property 7: Complete Rollback on Any Failure

*For any* operation that modifies tags or guideline-tag associations, if embedding generation fails at any point, then ALL database changes (tag modifications, guideline updates, and embedding updates) SHALL be rolled back, leaving the database in its original state.

**Validates: Requirements 2.3, 2.4, 3.3, 3.4, 4.3, 4.4, 5.4**

### Property 8: Batch Atomicity

*For any* batch operation affecting multiple guidelines, either ALL embeddings are successfully updated or ALL updates are rolled back—there SHALL be no partial success state.

**Validates: Requirements 6.2, 6.3, 6.5**

### Property 9: Backup Count Matches Affected Count

*For any* operation that will modify embeddings, the number of embeddings backed up before the operation SHALL equal the number of guidelines affected by the operation.

**Validates: Requirements 7.1**

### Property 10: Backup Cleanup on Success

*For any* operation that completes successfully, all embedding backups created during that operation SHALL be discarded and not remain in memory.

**Validates: Requirements 7.2**

### Property 11: Restore from Backup on Failure

*For any* operation that fails after modifying embeddings, all modified embeddings SHALL be restored to their exact original vectors from the backups.

**Validates: Requirements 7.3, 7.5**

### Property 12: Concurrent Request Limit

*For any* batch embedding generation operation, the number of concurrent API requests SHALL never exceed the configured maximum concurrency limit.

**Validates: Requirements 9.3**

### Property 13: Validation Prevents Side Effects

*For any* invalid operation (empty tag name, duplicate tag name, non-existent tag ID, non-existent guideline ID, or invalid tag references), validation SHALL fail and prevent any database changes or embedding API calls from occurring.

**Validates: Requirements 10.1, 10.2, 10.3, 10.4, 10.5**

### Property 14: Empty Tag Name Rejection

*For any* tag name that is empty or consists only of whitespace characters, the validation SHALL reject the operation before any embedding updates begin.

**Validates: Requirements 10.1**

### Property 15: Duplicate Tag Name Rejection

*For any* tag rename operation where the new name already exists for a different tag, the validation SHALL reject the operation before any embedding updates begin.

**Validates: Requirements 10.2**

### Property 16: Non-Existent Tag ID Rejection

*For any* tag operation (rename, delete, or guideline association) that references a tag ID that does not exist in the database, the validation SHALL reject the operation before any embedding updates begin.

**Validates: Requirements 10.3, 10.4**

### Notes on Non-Property Requirements

The following requirements are not suitable for property-based testing:

**Example-Based Tests** (Requirements 2.5, 3.5, 4.5, 5.1, 5.2, 5.3, 5.5, 6.1, 6.4, 8.5, 9.1, 9.2, 9.4, 9.5, 11.1-11.5):
- These test specific scenarios, error messages, logging behavior, and return value structures
- Best tested with concrete examples rather than property-based generation

**Integration Tests** (Requirements 7.4, 8.1-8.4, 12.1-12.5):
- These test architectural patterns, code organization, database locking, and concurrency control
- Require real database and concurrent execution environment
- Not suitable for property-based unit tests

These will be covered by example-based unit tests and integration tests as described in the Testing Strategy section.
