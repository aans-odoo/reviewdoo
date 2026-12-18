# Requirements Document

## Introduction

This document specifies requirements for implementing tag-based embedding updates with transactional side-effect handling in the Guidelines system. The system currently generates embeddings for guidelines using only their content, but tags are not included in the embedded text. This prevents semantic search from matching guidelines based on their tags. Additionally, when tags are modified (renamed or deleted) or when guideline-tag associations change, the affected guideline embeddings are not automatically updated, leading to stale embeddings that don't reflect current tag associations.

This feature will ensure that:
1. Tag names are included in guideline embeddings for improved semantic search
2. Tag modifications automatically trigger embedding regeneration for affected guidelines
3. Embedding update failures trigger transactional rollback to maintain data consistency
4. The implementation follows clean architecture principles for maintainability

## Glossary

- **Guideline**: A content item with severity level and associated tags, stored in the Guideline table
- **Tag**: A named label that can be associated with multiple guidelines via many-to-many relationship
- **Embedding**: A vector representation of text stored in GuidelineEmbedding table using pgvector
- **Embedding_Generator**: The AI provider service that generates vector embeddings from text
- **Guideline_Service**: The service layer that handles guideline CRUD operations
- **Side_Effect_Handler**: A module that manages cascading updates when tags are modified
- **Transaction_Manager**: The database transaction coordinator (Prisma)
- **Embedded_Text**: The text representation used for embedding generation, formatted as "[tag1, tag2] content"
- **Tag_Operation**: Any modification to tags including create, update (rename), delete, or guideline-tag association changes
- **Affected_Guidelines**: Guidelines that have their embeddings impacted by a tag operation
- **Rollback**: The process of reverting all changes when an operation fails partway through
- **Embedding_Backup**: A temporary copy of an embedding vector before modification for rollback purposes

## Requirements

### Requirement 1: Include Tags in Embedding Generation

**User Story:** As a developer using semantic search, I want guideline embeddings to include tag names, so that search queries can match guidelines based on their tags.

#### Acceptance Criteria

1. WHEN generating an embedding for a guideline with tags, THE Embedding_Generator SHALL format the text as "[tag1, tag2, ...] content" where tags are comma-separated and enclosed in square brackets
2. WHEN generating an embedding for a guideline without tags, THE Embedding_Generator SHALL format the text as the guideline content without tag prefix
3. THE Embedding_Generator SHALL order tags alphabetically in the embedded text to ensure consistent embedding generation
4. FOR ALL guideline embeddings, THE embedded text format SHALL be deterministic (same tags and content produce same embedded text)

### Requirement 2: Regenerate Embeddings on Tag Rename

**User Story:** As a system administrator, I want guideline embeddings to automatically update when I rename a tag, so that semantic search reflects the current tag names.

#### Acceptance Criteria

1. WHEN a tag is renamed, THE Side_Effect_Handler SHALL identify all guidelines associated with that tag
2. WHEN a tag is renamed, THE Side_Effect_Handler SHALL regenerate embeddings for all affected guidelines using the new tag name
3. IF any embedding regeneration fails during tag rename, THEN THE Transaction_Manager SHALL rollback the tag rename operation
4. IF any embedding regeneration fails during tag rename, THEN THE Transaction_Manager SHALL restore all previously updated embeddings to their original vectors
5. WHEN tag rename completes successfully, THE Guideline_Service SHALL return the updated tag with confirmation that all embeddings were regenerated

### Requirement 3: Regenerate Embeddings on Tag Deletion

**User Story:** As a system administrator, I want guideline embeddings to automatically update when I delete a tag, so that semantic search no longer matches on the deleted tag name.

#### Acceptance Criteria

1. WHEN a tag is deleted, THE Side_Effect_Handler SHALL identify all guidelines that were associated with that tag
2. WHEN a tag is deleted, THE Side_Effect_Handler SHALL regenerate embeddings for all affected guidelines without the deleted tag
3. IF any embedding regeneration fails during tag deletion, THEN THE Transaction_Manager SHALL rollback the tag deletion operation
4. IF any embedding regeneration fails during tag deletion, THEN THE Transaction_Manager SHALL restore all previously updated embeddings to their original vectors
5. WHEN tag deletion completes successfully, THE Guideline_Service SHALL confirm that the tag was deleted and all affected embeddings were regenerated

### Requirement 4: Regenerate Embeddings on Guideline Tag Association Changes

**User Story:** As a content manager, I want guideline embeddings to automatically update when I modify a guideline's tags, so that semantic search reflects the current tag associations.

#### Acceptance Criteria

1. WHEN a guideline's tag associations are modified, THE Side_Effect_Handler SHALL regenerate the guideline's embedding with the new tag list
2. WHEN a guideline's content and tags are both modified, THE Side_Effect_Handler SHALL regenerate the embedding once with both changes
3. IF embedding regeneration fails during guideline tag update, THEN THE Transaction_Manager SHALL rollback the guideline update operation
4. IF embedding regeneration fails during guideline tag update, THEN THE Transaction_Manager SHALL restore the guideline's previous embedding vector
5. WHEN guideline tag update completes successfully, THE Guideline_Service SHALL return the updated guideline with confirmation that the embedding was regenerated

### Requirement 5: Handle Embedding API Failures

**User Story:** As a system operator, I want the system to gracefully handle embedding API failures, so that data remains consistent even when the AI provider is unavailable.

#### Acceptance Criteria

1. WHEN the Embedding_Generator encounters a rate limit error, THE Side_Effect_Handler SHALL abort the operation and return an error indicating rate limit exceeded
2. WHEN the Embedding_Generator encounters a token limit error, THE Side_Effect_Handler SHALL abort the operation and return an error indicating content too large
3. WHEN the Embedding_Generator encounters a network error, THE Side_Effect_Handler SHALL abort the operation and return an error indicating service unavailable
4. IF the Embedding_Generator fails for any reason, THEN THE Transaction_Manager SHALL rollback all database changes made during the current operation
5. WHEN an embedding operation fails, THE Guideline_Service SHALL return a descriptive error message to the user indicating the failure reason

### Requirement 6: Handle Partial Batch Failures

**User Story:** As a system operator, I want the system to rollback all changes when embedding updates fail partway through a batch, so that the database doesn't contain inconsistent data.

#### Acceptance Criteria

1. WHEN updating embeddings for multiple guidelines, THE Side_Effect_Handler SHALL process them within a single database transaction
2. IF any embedding update fails in a batch, THEN THE Transaction_Manager SHALL rollback all embedding updates in that batch
3. IF any embedding update fails in a batch, THEN THE Transaction_Manager SHALL rollback the original tag operation that triggered the batch
4. WHEN a batch fails, THE Side_Effect_Handler SHALL report which guideline caused the failure and the error reason
5. FOR ALL batch operations, THE Transaction_Manager SHALL ensure atomicity (all updates succeed or all updates are rolled back)

### Requirement 7: Preserve Previous Embeddings for Rollback

**User Story:** As a system operator, I want the system to preserve previous embedding vectors before modification, so that they can be restored if the operation fails.

#### Acceptance Criteria

1. WHEN beginning an embedding update operation, THE Side_Effect_Handler SHALL create temporary backups of all embeddings that will be modified
2. WHEN an embedding update operation succeeds, THE Side_Effect_Handler SHALL discard the embedding backups
3. IF an embedding update operation fails, THEN THE Side_Effect_Handler SHALL restore all embeddings from their backups
4. THE Side_Effect_Handler SHALL store embedding backups in memory to avoid database overhead
5. FOR ALL rollback operations, THE restored embeddings SHALL be identical to the original embeddings before the operation began

### Requirement 8: Maintain Clean Architecture

**User Story:** As a developer, I want the side-effect handling logic to be modular and testable, so that I can maintain and extend it easily.

#### Acceptance Criteria

1. THE Side_Effect_Handler SHALL be implemented as a separate module from the Guideline_Service
2. THE Side_Effect_Handler SHALL expose a clear interface for handling tag operations with embedding updates
3. THE Side_Effect_Handler SHALL be unit testable without requiring database or AI provider access
4. THE Side_Effect_Handler SHALL use dependency injection for the Embedding_Generator and Transaction_Manager
5. THE Side_Effect_Handler SHALL have comprehensive error handling with specific error types for different failure scenarios

### Requirement 9: Optimize Embedding Regeneration

**User Story:** As a system operator, I want embedding regeneration to be efficient, so that tag operations complete in reasonable time even with many affected guidelines.

#### Acceptance Criteria

1. WHEN regenerating embeddings for multiple guidelines, THE Side_Effect_Handler SHALL batch embedding generation requests where the AI provider supports batching
2. WHEN regenerating embeddings for multiple guidelines, THE Side_Effect_Handler SHALL process them in parallel where possible
3. THE Side_Effect_Handler SHALL limit concurrent embedding generation requests to avoid overwhelming the AI provider
4. WHEN a tag operation affects more than 100 guidelines, THE Side_Effect_Handler SHALL log a warning about potential long operation time
5. THE Side_Effect_Handler SHALL provide progress feedback for operations affecting more than 10 guidelines

### Requirement 10: Validate Tag Operations Before Embedding Updates

**User Story:** As a system operator, I want tag operations to be validated before embedding updates begin, so that invalid operations fail fast without wasting API calls.

#### Acceptance Criteria

1. WHEN a tag rename is requested, THE Guideline_Service SHALL validate that the new tag name is not empty before starting embedding updates
2. WHEN a tag rename is requested, THE Guideline_Service SHALL validate that no other tag has the new name before starting embedding updates
3. WHEN a tag deletion is requested, THE Guideline_Service SHALL validate that the tag exists before starting embedding updates
4. WHEN a guideline tag update is requested, THE Guideline_Service SHALL validate that all referenced tag IDs exist before starting embedding updates
5. IF validation fails, THEN THE Guideline_Service SHALL return an error without making any database changes or API calls

### Requirement 11: Audit Tag Operations with Embedding Updates

**User Story:** As a system administrator, I want tag operations that trigger embedding updates to be logged, so that I can track system behavior and troubleshoot issues.

#### Acceptance Criteria

1. WHEN a tag operation triggers embedding updates, THE Side_Effect_Handler SHALL log the operation type, tag ID, and number of affected guidelines
2. WHEN embedding updates complete successfully, THE Side_Effect_Handler SHALL log the total number of embeddings regenerated and the operation duration
3. IF embedding updates fail, THEN THE Side_Effect_Handler SHALL log the failure reason, which guideline failed, and that rollback was performed
4. THE Side_Effect_Handler SHALL log at INFO level for successful operations and ERROR level for failures
5. FOR ALL logged operations, THE log entries SHALL include timestamps and correlation IDs for tracing

### Requirement 12: Handle Concurrent Tag Modifications

**User Story:** As a system operator, I want the system to handle concurrent tag modifications safely, so that race conditions don't cause data corruption.

#### Acceptance Criteria

1. WHEN two users attempt to modify the same tag concurrently, THE Transaction_Manager SHALL ensure only one modification succeeds
2. IF a tag modification conflicts with a concurrent operation, THEN THE Transaction_Manager SHALL return a conflict error to the second user
3. THE Transaction_Manager SHALL use database-level locking to prevent concurrent modifications to the same tag
4. WHEN a tag operation is in progress, THE Transaction_Manager SHALL prevent other operations from modifying the same tag until completion or rollback
5. FOR ALL concurrent operations, THE Transaction_Manager SHALL ensure serializability (operations appear to execute in some sequential order)
