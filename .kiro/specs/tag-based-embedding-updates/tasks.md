# Implementation Plan: Tag-Based Embedding Updates

## Overview

This implementation plan breaks down the tag-based embedding updates feature into discrete coding tasks. The approach follows a bottom-up strategy: first implementing the core Embedding Generator module, then the Side Effect Handler that orchestrates updates, and finally integrating these modules into the existing Guideline Service. Each task includes property-based tests to validate correctness properties from the design document.

## Tasks

- [x] 1. Create Embedding Generator module with tag formatting
  - [x] 1.1 Create embeddingGenerator.ts with interfaces and class structure
    - Define EmbeddingGeneratorConfig, EmbeddingInput, EmbeddingResult, and EmbeddingError interfaces
    - Create EmbeddingGenerator class with constructor accepting AIProvider and config
    - Add placeholder methods: formatEmbeddedText, generateEmbedding, generateEmbeddingBatch
    - _Requirements: 1.1, 1.2, 1.3, 1.4_
  
  - [x] 1.2 Implement formatEmbeddedText method
    - Sort tags alphabetically by name
    - Format as "[tag1, tag2] content" when tags exist
    - Return content only when tags array is empty
    - Handle edge cases: empty content, special characters in tags
    - _Requirements: 1.1, 1.2, 1.3, 1.4_
  
  - [ ]* 1.3 Write property tests for formatEmbeddedText
    - **Property 1: Embedded Text Format with Tags** - Verify format matches "[tag1, tag2, ...] content" with alphabetically sorted tags
    - **Property 2: Embedded Text Format without Tags** - Verify empty tag list produces content only
    - **Property 3: Embedded Text Determinism** - Verify same inputs produce identical output (idempotence)
    - **Validates: Requirements 1.1, 1.2, 1.3, 1.4**
  
  - [x] 1.4 Implement generateEmbedding method
    - Call formatEmbeddedText to create embedded text
    - Call aiProvider.generateEmbedding with formatted text
    - Return EmbeddingResult with guidelineId, vector, and embeddedText
    - Catch and classify errors: RATE_LIMIT, TOKEN_LIMIT, NETWORK, UNKNOWN
    - Throw descriptive errors with error type classification
    - _Requirements: 5.1, 5.2, 5.3, 5.5_
  
  - [ ]* 1.5 Write unit tests for generateEmbedding error handling
    - Test rate limit error classification and message
    - Test token limit error classification and message
    - Test network error classification and message
    - Test unknown error classification
    - _Requirements: 5.1, 5.2, 5.3, 5.5_
  
  - [x] 1.6 Implement generateEmbeddingBatch method
    - Process inputs in parallel with configurable concurrency limit
    - Use Promise.allSettled to capture both successes and failures
    - Separate fulfilled promises into results array
    - Separate rejected promises into errors array with error classification
    - Return object with results and errors arrays
    - _Requirements: 6.1, 9.1, 9.2, 9.3_
  
  - [ ]* 1.7 Write property test for concurrent request limit
    - **Property 12: Concurrent Request Limit** - Verify concurrent requests never exceed configured maximum
    - **Validates: Requirements 9.3**
  
  - [ ]* 1.8 Write unit tests for generateEmbeddingBatch
    - Test successful batch processing with all successes
    - Test partial failure handling (some succeed, some fail)
    - Test complete failure handling (all fail)
    - Test empty input array handling
    - _Requirements: 6.1, 6.4, 9.1, 9.2_

- [ ] 2. Checkpoint - Ensure Embedding Generator tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 3. Create Side Effect Handler module with backup/restore
  - [x] 3.1 Create sideEffectHandler.ts with interfaces and class structure
    - Define SideEffectHandlerConfig, TagRenameResult, TagDeleteResult, GuidelineUpdateResult interfaces
    - Create BackupManager class with backup, restoreAll, clear, and count methods
    - Create SideEffectHandler class with constructor accepting config
    - Add placeholder methods: handleTagRename, handleTagDelete, handleGuidelineTagUpdate, handleGuidelineUpdate
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 8.1, 8.2_
  
  - [x] 3.2 Implement BackupManager class
    - Implement backup method to store embedding in Map with guidelineId as key
    - Implement restoreAll method to update all embeddings in database using raw SQL
    - Implement clear method to empty the Map
    - Implement count method to return Map size
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5_
  
  - [ ]* 3.3 Write property tests for BackupManager
    - **Property 9: Backup Count Matches Affected Count** - Verify backup count equals number of guidelines affected
    - **Property 10: Backup Cleanup on Success** - Verify backups are cleared after successful operation
    - **Property 11: Restore from Backup on Failure** - Verify embeddings restored to exact original vectors
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.5**
  
  - [x] 3.4 Implement handleTagRename method
    - Start Prisma transaction
    - Find all guidelines with the specified tag (include tags and embedding)
    - Create BackupManager and backup all affected embeddings
    - Build EmbeddingInput array with updated tag name
    - Call embeddingGenerator.generateEmbeddingBatch
    - If any errors, restore backups and throw AIProviderError with context
    - Update all embeddings in database using raw SQL
    - Update tag name in database
    - Return TagRenameResult with counts and duration
    - On error, restore backups and rethrow
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 6.1, 6.2, 6.3, 6.5, 7.1, 7.2, 7.3, 7.5, 9.4, 11.1, 11.2, 11.3_
  
  - [ ]* 3.5 Write property tests for handleTagRename
    - **Property 4: Affected Guidelines Identification** - Verify exactly the guidelines with the tag are identified
    - **Property 5: Embedding Reflects Current Tags** - Verify embeddings include the new tag name
    - **Property 7: Complete Rollback on Any Failure** - Verify all changes rolled back on embedding failure
    - **Property 8: Batch Atomicity** - Verify all embeddings updated or all rolled back
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 6.2, 6.3, 6.5**
  
  - [x] 3.6 Implement handleTagDelete method
    - Start Prisma transaction
    - Find all guidelines with the specified tag (include tags and embedding)
    - Create BackupManager and backup all affected embeddings
    - Build EmbeddingInput array without the deleted tag
    - Call embeddingGenerator.generateEmbeddingBatch
    - If any errors, restore backups and throw AIProviderError with context
    - Update all embeddings in database using raw SQL
    - Delete tag from database
    - Return TagDeleteResult with counts and duration
    - On error, restore backups and rethrow
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 6.1, 6.2, 6.3, 6.5, 7.1, 7.2, 7.3, 7.5, 9.4, 11.1, 11.2, 11.3_
  
  - [ ]* 3.7 Write property tests for handleTagDelete
    - **Property 4: Affected Guidelines Identification** - Verify exactly the guidelines with the tag are identified
    - **Property 5: Embedding Reflects Current Tags** - Verify embeddings exclude the deleted tag
    - **Property 7: Complete Rollback on Any Failure** - Verify all changes rolled back on embedding failure
    - **Property 8: Batch Atomicity** - Verify all embeddings updated or all rolled back
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 6.2, 6.3, 6.5**
  
  - [x] 3.8 Implement handleGuidelineTagUpdate method
    - Start Prisma transaction
    - Fetch guideline with current tags and embedding
    - Create BackupManager and backup current embedding
    - Fetch new tag objects from database
    - Build EmbeddingInput with guideline content and new tags
    - Call embeddingGenerator.generateEmbedding
    - Update embedding in database using raw SQL
    - Update guideline tags using Prisma set operation
    - Return GuidelineUpdateResult with embeddingRegenerated flag and duration
    - On error, restore backup and rethrow
    - _Requirements: 4.1, 4.3, 4.4, 4.5, 7.1, 7.2, 7.3, 7.5, 11.1, 11.2, 11.3_
  
  - [x] 3.9 Implement handleGuidelineUpdate method
    - Start Prisma transaction
    - Fetch guideline with current tags and embedding
    - Create BackupManager and backup current embedding
    - Determine if embedding regeneration needed (content or tags changed)
    - If needed, fetch tag objects and build EmbeddingInput with new content and/or tags
    - Call embeddingGenerator.generateEmbedding
    - Update embedding in database using raw SQL
    - Update guideline content and/or tags in database
    - Return GuidelineUpdateResult with embeddingRegenerated flag and duration
    - On error, restore backup and rethrow
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 7.1, 7.2, 7.3, 7.5, 11.1, 11.2, 11.3_
  
  - [ ]* 3.10 Write property test for combined updates
    - **Property 6: Single Embedding Generation for Combined Updates** - Verify exactly one embedding generated when both content and tags change
    - **Validates: Requirements 4.2**
  
  - [ ]* 3.11 Write integration tests for Side Effect Handler
    - Test handleTagRename with real database and mocked AI provider
    - Test handleTagDelete with real database and mocked AI provider
    - Test handleGuidelineTagUpdate with real database and mocked AI provider
    - Test handleGuidelineUpdate with real database and mocked AI provider
    - Test rollback behavior with simulated embedding failures
    - Test concurrent modification handling with database locking
    - _Requirements: 2.5, 3.5, 4.5, 6.4, 12.1, 12.2, 12.3, 12.4, 12.5_

- [ ] 4. Checkpoint - Ensure Side Effect Handler tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Add validation layer to Guideline Service
  - [x] 5.1 Create validation helper functions in guidelineService.ts
    - Add validateTagName function (check not empty, not whitespace-only)
    - Add validateTagUniqueness function (check no duplicate tag name)
    - Add validateTagExists function (check tag ID exists in database)
    - Add validateTagIdsExist function (check all tag IDs exist in database)
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5_
  
  - [ ]* 5.2 Write property test for validation preventing side effects
    - **Property 13: Validation Prevents Side Effects** - Verify invalid operations fail without database changes or API calls
    - **Property 14: Empty Tag Name Rejection** - Verify empty/whitespace tag names rejected before embedding updates
    - **Property 15: Duplicate Tag Name Rejection** - Verify duplicate tag names rejected before embedding updates
    - **Property 16: Non-Existent Tag ID Rejection** - Verify non-existent tag IDs rejected before embedding updates
    - **Validates: Requirements 10.1, 10.2, 10.3, 10.4, 10.5**
  
  - [ ]* 5.3 Write unit tests for validation functions
    - Test validateTagName with empty, whitespace, and valid names
    - Test validateTagUniqueness with duplicate and unique names
    - Test validateTagExists with existing and non-existent IDs
    - Test validateTagIdsExist with valid, invalid, and mixed ID arrays
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5_

- [x] 6. Integrate Side Effect Handler into Guideline Service
  - [x] 6.1 Initialize Side Effect Handler in guidelineService.ts
    - Import EmbeddingGenerator and SideEffectHandler classes
    - Create embeddingGenerator instance with configuration
    - Create sideEffectHandler instance with embeddingGenerator, prisma, and logger
    - _Requirements: 8.1, 8.2, 8.4_
  
  - [x] 6.2 Update createGuideline to use Embedding Generator
    - Replace direct AI provider call with embeddingGenerator.generateEmbedding
    - Pass guideline content and tags to generateEmbedding
    - Use embeddedText from result for logging/debugging
    - Keep existing transaction and error handling
    - _Requirements: 1.1, 1.2, 1.3, 1.4_
  
  - [x] 6.3 Update updateGuideline to use Side Effect Handler
    - Add validation for tag IDs if tagIds provided
    - Determine if content or tags changed
    - If either changed, call sideEffectHandler.handleGuidelineUpdate
    - If neither changed, update guideline without embedding regeneration
    - Remove old embedding regeneration logic
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 10.4_
  
  - [x] 6.4 Update updateTag to use Side Effect Handler
    - Add validation: validateTagName and validateTagUniqueness
    - Add validation: validateTagExists
    - Call sideEffectHandler.handleTagRename instead of direct database update
    - Return updated tag from result
    - Add logging for operation duration and affected count
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 10.1, 10.2, 10.3, 11.1, 11.2_
  
  - [x] 6.5 Update deleteTag to use Side Effect Handler
    - Add validation: validateTagExists
    - Call sideEffectHandler.handleTagDelete instead of direct database delete
    - Add logging for operation duration and affected count
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 10.3, 11.1, 11.2_
  
  - [x] 6.6 Update semanticSearch to use formatted embedded text
    - Update query embedding generation to use embeddingGenerator.formatEmbeddedText
    - Pass empty tags array for query formatting (queries don't have tags)
    - Keep existing similarity search logic
    - _Requirements: 1.1, 1.2_
  
  - [ ]* 6.7 Write integration tests for updated Guideline Service
    - Test createGuideline with tags generates correct embedding format
    - Test updateGuideline with content change regenerates embedding
    - Test updateGuideline with tag change regenerates embedding
    - Test updateGuideline with both changes generates single embedding
    - Test updateTag triggers embedding regeneration for affected guidelines
    - Test deleteTag triggers embedding regeneration for affected guidelines
    - Test validation errors prevent side effects
    - Test semanticSearch with tag-aware embeddings
    - _Requirements: 1.1, 1.2, 2.5, 3.5, 4.5, 10.5_

- [ ] 7. Checkpoint - Ensure integration tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Add logging and observability
  - [x] 8.1 Add structured logging to Side Effect Handler
    - Log operation start with operation type, tag/guideline ID, and affected count
    - Log operation success with regenerated count and duration
    - Log operation failure with error type, failed guideline ID, and rollback confirmation
    - Use INFO level for success, ERROR level for failures, WARN level for high affected counts
    - Include correlation IDs for tracing (use transaction ID or generate UUID)
    - _Requirements: 9.4, 9.5, 11.1, 11.2, 11.3, 11.4, 11.5_
  
  - [x] 8.2 Add progress feedback for large operations
    - Check if affected guideline count exceeds progressThreshold (default 10)
    - Log progress every N guidelines processed (e.g., every 10)
    - Include percentage complete and estimated time remaining
    - _Requirements: 9.5_
  
  - [x] 8.3 Add warning for large operations
    - Check if affected guideline count exceeds warningThreshold (default 100)
    - Log warning with estimated operation time
    - Include recommendation to run during off-peak hours if count is very high
    - _Requirements: 9.4_
  
  - [ ]* 8.4 Write unit tests for logging behavior
    - Test INFO logging for successful operations
    - Test ERROR logging for failed operations with rollback
    - Test WARN logging for operations exceeding warning threshold
    - Test progress logging for operations exceeding progress threshold
    - Verify correlation IDs are included in all log entries
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5_

- [x] 9. Add configuration and error types
  - [x] 9.1 Create configuration file for Embedding Generator
    - Add embeddingConfig.ts with default values for maxConcurrent, batchSize, retryAttempts
    - Export configuration object
    - Add environment variable overrides (optional)
    - _Requirements: 9.1, 9.2, 9.3_
  
  - [x] 9.2 Add custom error types to utils/errors.ts
    - Add AIProviderError class extending base Error with details property
    - Add ValidationError class if not already present
    - Add ConflictError class if not already present
    - Ensure error types are exported and used consistently
    - _Requirements: 5.1, 5.2, 5.3, 5.5, 8.5, 10.5_
  
  - [x] 9.3 Update error handling middleware to handle new error types
    - Add case for AIProviderError returning 502 Bad Gateway
    - Ensure ValidationError returns 400 Bad Request
    - Ensure ConflictError returns 409 Conflict
    - Include error details in response body for debugging
    - _Requirements: 5.5, 8.5_

- [ ] 10. Final checkpoint - End-to-end testing
  - [ ]* 10.1 Run full test suite
    - Run all unit tests for Embedding Generator
    - Run all property tests for correctness properties
    - Run all integration tests for Side Effect Handler
    - Run all integration tests for Guideline Service
    - Verify all tests pass
  
  - [ ]* 10.2 Manual end-to-end testing
    - Create guidelines with tags and verify embedding format in database
    - Rename tag and verify affected guideline embeddings updated
    - Delete tag and verify affected guideline embeddings updated
    - Update guideline tags and verify embedding updated
    - Update guideline content and tags together and verify single embedding update
    - Test semantic search with tag-based queries
    - Test error scenarios: rate limit, token limit, network errors
    - Verify rollback behavior with simulated failures
  
  - [ ] 10.3 Final checkpoint
    - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document
- Integration tests validate transactional behavior and database interactions
- The implementation follows a bottom-up approach: core modules first, then integration
- All TypeScript code should follow existing project conventions and style
- Use existing Prisma client and AI provider abstractions
- Maintain backward compatibility with existing guideline operations
