# Requirements Document

## Introduction

Reviewdoo currently lets each user configure their own AI models for `embedding` and `processing`. Nothing uses `processing` any more, and per-user embedding configuration is unsafe because Review Checklist embeddings are shared by the whole team. Users can pick different models and dimensions, which breaks or silently corrupts similarity search for everyone. The `/retrieval` endpoint also borrows an arbitrary user's key.

This feature replaces all of that with a shared pool of Gemini API keys, managed on one page. The existing "AI Config" sidebar entry becomes "AI Keys". Any signed-in user can add a key there after ticking a short consent checkbox. The key is tested with one live call before it is saved, so only working keys enter the pool. Keys are identified by their last 4 characters and their owner. A key is either Active or Invalid, and users stop using a key by removing it. Existing Gemini keys from the old per-user configuration are moved into the pool as Active, and their owners see a one-time notice explaining this and how to remove them. OpenRouter keys are not carried over. Admins see every key and an Indexing panel. The Backend rotates requests across Active keys and fails over when a key is rate-limited, rejected, or unreachable.

The embedding model and its 768-value dimension are fixed in code. Every stored vector records the model that produced the vector, so changing the model makes old vectors stale and they are re-indexed automatically. Saving a checklist never waits on AI. Embeddings are produced in the background by the Indexer, and semantic search, duplicate detection, and `/retrieval` degrade gracefully when no key is available. The old per-user configuration, the `processing` usage type, and their dead code are removed.

## Glossary

- **Reviewdoo**: The overall application (backend API, MCP server, and frontend).
- **Backend**: The Reviewdoo Node.js/Express API server, including its services and database access.
- **Frontend**: The Reviewdoo React web application.
- **Signed_In_User**: Any authenticated, active Reviewdoo user, Admin or Member.
- **Admin**: A Reviewdoo user whose role is `admin`.
- **Member**: A Reviewdoo user whose role is `member`.
- **AI_Keys_Page**: The Frontend page at route `/ai-config`, reached through the existing sidebar entry labelled "AI Keys".
- **App_Settings_Page**: The existing Admin-only Frontend page for team name, logo URL, and MCP init prompt.
- **Review_Checklists_Page**: The Frontend page listing Review_Checklists.
- **Setup_Banner**: The dismissible notice on the Review_Checklists_Page that points users to the AI_Keys_Page while the Key_Pool has no Active_Key.
- **Key_Pool**: The set of stored Gemini API keys used for every embedding request.
- **Pool_Key**: One entry in the Key_Pool: the encrypted Gemini API key value plus its Key_Hint, Owner, status (Active or Invalid), carried-over marker, added time, last-used time, last error category and time, and cooldown-until time.
- **Active_Key**: A Pool_Key whose status is Active.
- **Imported_Key**: A Pool_Key created by the Migration from a former `AIModelConfig` row with providerName `gemini`. An Imported_Key is Active from the start and is marked as carried over.
- **Migration_Notice**: A one-time dialog shown to the Owner of at least one Imported_Key.
- **Cooling_Down**: The state of a Pool_Key whose cooldown-until time has not yet passed.
- **Owner**: The user who added a Pool_Key.
- **Key_Hint**: The last 4 characters of a Pool_Key value, displayed as "…" followed by those characters. The Key_Hint is the only part of a key value that leaves the Backend.
- **ENCRYPTION_KEY**: The server-side secret (64 hex characters) read from the Backend environment and used to encrypt and decrypt Pool_Key values.
- **Key_Fingerprint**: A keyed, non-reversible digest of a key value, used to detect duplicate Pool_Keys.
- **Consent_Statement**: The text shown next to the consent checkbox in the add-key dialog: the key's quota serves the whole team; checklist text and code diffs are sent to Google under the Owner's account; on the free tier Google may use this data to improve its products.
- **Key_Validation**: One embedding request made with one specific key value, the Embedding_Model, and a fixed test text containing no checklist, repository, or user data. Key_Validation succeeds only when the response is a Valid_Vector.
- **Key_Rotation**: The Backend component that selects a Pool_Key for each Gemini request and fails over between Pool_Keys.
- **Gemini_Client**: The Backend component that performs HTTP requests to the Gemini API.
- **Embedding_Model**: The single Gemini embedding model identifier, fixed in the Backend configuration module.
- **Embedding_Dimension**: The fixed vector length of every embedding, equal to 768.
- **Valid_Vector**: A vector of exactly 768 elements, every element a finite number.
- **Embedding_Service**: The Backend component that turns text into a vector by calling the Gemini_Client with the Embedding_Model and a Pool_Key from the Key_Rotation.
- **Review_Checklist**: A team-shared checklist item (description, severity, scope, category, languages, file patterns, references).
- **Checklist_Embedding**: The stored embedding row for one Review_Checklist: a vector plus the identifier of the model that produced the vector.
- **Query_Embedding**: An embedding generated from search text, a draft checklist description, or retrieval input, for comparison against Checklist_Embeddings.
- **Current_Embedding**: A Checklist_Embedding tagged with the Embedding_Model identifier.
- **Stale_Embedding**: A Checklist_Embedding tagged with a different model identifier or with no model identifier.
- **Missing_Embedding**: The condition where a Review_Checklist has no Checklist_Embedding.
- **Indexer**: The Backend background process that generates Current_Embeddings for Review_Checklists with a Missing_Embedding or a Stale_Embedding.
- **Indexing_Panel**: The Admin-only section of the AI_Keys_Page that shows Indexer progress and the "Re-index now" action.
- **Semantic_Search**: The Review_Checklists_Page search mode that ranks Review_Checklists by vector similarity to the search text.
- **Similarity_Check**: The duplicate check run when saving from the Review Checklist create/edit dialog.
- **Retrieval_Endpoint**: The Backend `/retrieval` API route that returns Review_Checklists ranked by similarity to a supplied diff or file list.
- **Migration**: The database schema and data migration shipped with this feature.

## Requirements

### Requirement 1: AI Keys Page and First-Run Experience

**User Story:** As a signed-in user, I want one obvious place to see and manage AI keys, so that I know whether semantic features are on and how to turn them on.

#### Acceptance Criteria

1. THE Frontend SHALL show the AI_Keys_Page to every Signed_In_User through the existing `/ai-config` sidebar entry, labelled "AI Keys".
2. WHILE the Key_Pool contains at least one Active_Key, THE AI_Keys_Page SHALL display the status banner "Semantic features are on".
3. WHILE the Key_Pool contains no Active_Key, THE AI_Keys_Page SHALL display the status banner "Add a Gemini key to turn on semantic search and duplicate detection".
4. THE AI_Keys_Page SHALL display a "My keys" list of the Signed_In_User's own Pool_Keys and an "Add key" action.
5. WHILE the Signed_In_User is an Admin, THE AI_Keys_Page SHALL also display an "All keys" list of every Pool_Key with its Owner, and the Indexing_Panel.
6. WHILE the Key_Pool contains no Active_Key, THE Review_Checklists_Page SHALL display to every Signed_In_User the Setup_Banner "Semantic search and duplicate detection are off. Add a Gemini key in AI Keys." with a link to the AI_Keys_Page.
7. WHEN a Signed_In_User dismisses the Setup_Banner, THE Frontend SHALL hide the Setup_Banner for that user for the rest of the browser session.
8. WHILE the Key_Pool contains at least one Active_Key, THE Review_Checklists_Page SHALL hide the Setup_Banner.
9. THE Frontend SHALL place all AI key and indexing controls on the AI_Keys_Page and SHALL add no AI field to the App_Settings_Page.

### Requirement 2: Adding a Key

**User Story:** As a signed-in user with a Gemini API key, I want to add the key in one step and know right away whether the key works, so that the team only relies on working keys.

#### Acceptance Criteria

1. THE add-key dialog SHALL display the Consent_Statement with one checkbox and SHALL enable the add action only while the checkbox is checked.
2. IF an add-key request lacks consent confirmation, THEN THE Backend SHALL reject the request with a validation error and SHALL leave the Key_Pool unchanged.
3. IF the submitted key value is empty after trimming or longer than 256 characters, THEN THE Backend SHALL reject the request with a validation error and SHALL leave the Key_Pool unchanged.
4. IF the Key_Fingerprint of the submitted key value matches that of an existing Pool_Key, THEN THE Backend SHALL reject the request with the message "This key is already in the pool" and SHALL leave the Key_Pool unchanged.
5. IF the submitting user already owns 5 Pool_Keys, THEN THE Backend SHALL reject the request with a message stating the limit of 5 keys per user and SHALL leave the Key_Pool unchanged.
6. WHEN a Signed_In_User submits a key that passes criteria 2 to 5, THE Backend SHALL run Key_Validation with the submitted key value before storing anything.
7. WHEN Key_Validation succeeds, THE Backend SHALL store the key value encrypted as a new Pool_Key with status Active, the submitting user as Owner, and the Key_Hint.
8. IF Key_Validation fails, THEN THE Backend SHALL store nothing and SHALL return one plain-language reason: "Key rejected by Gemini", "Quota exceeded", "Gemini unreachable", or "Unexpected response from Gemini", and THE Frontend SHALL display that reason in the add-key dialog.
9. WHEN a key is added, THE Frontend SHALL close the dialog and show the new Pool_Key and the updated status banner without a page reload.

### Requirement 3: Key Dialog Security Cues

**User Story:** As a signed-in user adding a key, I want clear and accurate cues about how my key is protected, so that I can trust the dialog without being misled.

#### Acceptance Criteria

1. THE add-key dialog SHALL have the title "Add Gemini key" and SHALL display a lock icon and an "Encrypted at rest" badge next to the key input.
2. THE add-key dialog SHALL display under the key input an always-visible note "How your key is handled" with exactly these bullets: "Encrypted with AES-256-GCM before it is stored."; "Never shown again after saving — only the last 4 characters are displayed."; "Never written to logs and never returned by the API."; "Sent only to Google's Gemini API, in a request header."; "You can remove it at any time; removing deletes it from the database."
3. THE add-key dialog SHALL display a tip, with a link to Google's API key documentation, recommending a dedicated Google Cloud project and an API key restricted to the Gemini (Generative Language) API.
4. THE add-key dialog SHALL render the key input as a password-type field that is empty when the dialog opens, has autocomplete, autocorrect, and spellcheck turned off, and has a show/hide toggle that reveals only the characters the user typed.
5. WHEN a key is added successfully or the add-key dialog is closed, THE Frontend SHALL clear the typed key value from component state and SHALL keep the typed key value out of browser storage, URLs, and analytics.
6. THE Frontend SHALL limit the security copy in the add-key dialog and on the AI_Keys_Page to claims the Backend enforces, and SHALL NOT state that a key can never be leaked or decrypted.
7. THE AI_Keys_Page SHALL offer only these actions on listed Pool_Keys: "Remove" on every Pool_Key and "Re-check" on Pool_Keys with status Invalid (Requirement 4.5), with no edit action, so that a user changes a key by removing the Pool_Key and adding a new one.

### Requirement 4: Managing Keys and Access

**User Story:** As a key owner or Admin, I want to see who owns which key and remove or re-check keys, so that the pool stays healthy without extra settings.

#### Acceptance Criteria

1. THE AI_Keys_Page SHALL identify each listed Pool_Key by its Key_Hint, Owner, added time, last-used time, status, and last error category.
2. WHEN a Member reads the Key_Pool, THE Backend SHALL return the Member's own Pool_Keys and whether the Key_Pool contains at least one Active_Key, and SHALL exclude Pool_Keys owned by other users.
3. WHEN an Admin reads the Key_Pool, THE Backend SHALL return every Pool_Key with its metadata.
4. WHEN the Owner of a Pool_Key or an Admin removes the Pool_Key, THE Backend SHALL delete the Pool_Key including its encrypted value.
5. WHEN the Owner of a Pool_Key with status Invalid or an Admin triggers "Re-check" on that Pool_Key, THE Backend SHALL run Key_Validation with that Pool_Key, SHALL set the status to Active on success, and SHALL keep the status Invalid and record the failure reason on failure.
6. THE AI_Keys_Page SHALL offer the "Re-check" action only for Pool_Keys with status Invalid.
7. IF a Member requests removal or re-check of a Pool_Key owned by another user, THEN THE Backend SHALL reject the request with an authorization error and SHALL leave the Key_Pool unchanged.
8. WHEN a user is deactivated or deleted, THE Backend SHALL delete every Pool_Key owned by that user.
9. IF an unauthenticated client sends any Key_Pool request, THEN THE Backend SHALL reject the request with an authentication error and SHALL leave the Key_Pool unchanged.

### Requirement 5: Carry Over Existing Gemini Keys

**User Story:** As a user who already configured a Gemini key, I want my key moved into the team pool and to be told once that this happened, so that I do not have to re-enter the key and I know how to remove the key.

#### Acceptance Criteria

1. WHEN the Migration runs, THE Migration SHALL carry over every `AIModelConfig` row whose providerName is `gemini` and whose user is active, of any usageType and whether the row is active or inactive, as an Imported_Key with status Active, owned by the row's user, marked as carried over, keeping the row's encrypted key value.
2. IF an `AIModelConfig` row has a providerName other than `gemini`, THEN THE Migration SHALL carry over nothing from that row.
3. IF an `AIModelConfig` row belongs to a deactivated user, THEN THE Migration SHALL carry over nothing from that row.
4. WHEN several carried-over rows hold key values with the same Key_Fingerprint, THE Migration SHALL create one Imported_Key for that value, owned by the user of the row with the most recent createdAt.
5. IF a user would receive more than 5 distinct Imported_Keys, THEN THE Migration SHALL carry over only the 5 most recently created for that user.
6. THE Backend SHALL compute the Key_Hint and Key_Fingerprint of each carried-over key value in a one-time Backend step that decrypts the value in memory with ENCRYPTION_KEY, and SHALL write no plaintext key value to logs, files, or database columns.
7. IF a carried-over key value cannot be decrypted with ENCRYPTION_KEY, THEN THE Migration SHALL skip that row, SHALL carry over nothing from that row, and SHALL log only the count of skipped rows, with no row content and no key material.
8. THE Migration SHALL drop the `AIModelConfig` table only after the carry-over completes successfully, within the same migration process.
9. IF the carry-over fails for any reason other than an undecryptable key value (Requirement 5.7), THEN THE Migration SHALL roll back every change and leave the `AIModelConfig` table and the Key_Pool as before the Migration.
10. THE Migration SHALL run no Key_Validation and SHALL send no request to the Gemini API.
11. WHEN the Migration completes, THE Key_Rotation SHALL treat every Imported_Key as a selectable Active_Key, and THE Backend SHALL count Imported_Keys when determining whether the Key_Pool contains an Active_Key.
12. IF the Gemini API later rejects an Imported_Key with HTTP status 401 or 403, THEN THE Key_Rotation SHALL set the status of that Imported_Key to Invalid as defined in Requirement 6.3.
13. THE AI_Keys_Page SHALL display a "Carried over" tag next to the Key_Hint of every Imported_Key in "My keys" and "All keys".
14. WHEN a Signed_In_User who owns at least one Imported_Key and has not acknowledged the Migration_Notice opens Reviewdoo, THE Frontend SHALL show the Migration_Notice titled "Your Gemini key is now in the team pool", listing the user's Imported_Keys by Key_Hint.
15. THE Migration_Notice SHALL state in plain words that the key from the user's old AI config is now shared with the team for embeddings, that its quota serves the whole team, that checklist text and code diffs are sent to Google under the user's account and on the free tier Google may use this data to improve its products, and that the user can review or remove the key anytime on AI Keys.
16. THE Migration_Notice SHALL offer exactly two buttons: "Go to AI Keys", which navigates to the AI_Keys_Page, and "Got it", which closes the Migration_Notice.
17. WHEN the Signed_In_User selects either button of the Migration_Notice, THE Backend SHALL record the Migration_Notice acknowledgment for that user.
18. WHILE a Signed_In_User has acknowledged the Migration_Notice, THE Frontend SHALL hide the Migration_Notice for that user on every browser and device.
19. WHILE a Signed_In_User owns no Imported_Key, THE Frontend SHALL hide the Migration_Notice for that user.

### Requirement 6: Key Rotation and Failover

**User Story:** As a team, I want requests spread across pooled keys with automatic failover, so that one exhausted or revoked key does not stop semantic features.

#### Acceptance Criteria

1. WHEN the Embedding_Service needs a key, THE Key_Rotation SHALL select the next Active_Key that is not Cooling_Down, in round-robin order, with rotation position and cooldown state shared across all requests in the Backend process.
2. WHEN the Gemini API responds with HTTP status 429, THE Key_Rotation SHALL set the cooldown-until time of that Pool_Key to the server-provided retry hint, or to 60 seconds later when no hint is given, and SHALL retry with the next selectable Pool_Key.
3. WHEN the Gemini API responds with HTTP status 401 or 403, THE Key_Rotation SHALL set the status of that Pool_Key to Invalid, record the error, and retry with the next selectable Pool_Key.
4. WHEN the Gemini API responds with a 5xx status or the request fails with a network error or timeout, THE Key_Rotation SHALL retry once with the next selectable Pool_Key.
5. IF every Active_Key is Cooling_Down, THEN THE Key_Rotation SHALL fail the request with the message "All keys are busy, try again shortly".
6. IF the Key_Pool contains no Active_Key, THEN THE Embedding_Service SHALL raise a not-configured error and SHALL send no request to the Gemini API.
7. WHEN a Gemini request succeeds, THE Backend SHALL update the last-used time of the Pool_Key that served the request.
8. FOR ALL sequences of requests, THE Key_Rotation SHALL select no Pool_Key whose status is Invalid and no Pool_Key that is Cooling_Down (invariant).
9. FOR ALL pools of N Active_Keys with none Cooling_Down, N consecutive successful requests SHALL use each Active_Key exactly once (invariant).

### Requirement 7: Fixed Embedding Model and Storage

**User Story:** As a maintainer, I want every embedding produced by one fixed model at one dimension and stored with its provenance, so that similarity scores are comparable and stale vectors are detectable.

#### Acceptance Criteria

1. THE Backend SHALL define the Embedding_Model identifier, the retrieval-document and retrieval-query formatting for the Embedding_Model, and the Embedding_Dimension of 768 once, in a single Backend configuration module, and every embedding consumer SHALL read these values from that module.
2. THE Reviewdoo SHALL provide no user-facing control and no API parameter for choosing the embedding provider, the Embedding_Model, or the Embedding_Dimension, and THE Backend SHALL ignore request fields that name one.
3. THE Embedding_Service SHALL request an output length of 768 on every request, SHALL apply document formatting to Review_Checklist text, and SHALL apply query formatting to Query_Embedding input.
4. IF the Embedding_Service receives input that is empty or contains only whitespace, THEN THE Embedding_Service SHALL raise an empty-input error and SHALL send no request.
5. IF the Gemini API returns anything other than a Valid_Vector, THEN THE Embedding_Service SHALL raise an invalid-vector error and SHALL return and store no vector.
6. WHEN the Backend is about to write a Checklist_Embedding on any write path, THE Backend SHALL verify that the vector is a Valid_Vector, and SHALL reject the write and leave any previous Checklist_Embedding intact when verification fails.
7. THE Backend SHALL store Checklist_Embedding vectors in a `vector(768)` column with a cosine approximate-nearest-neighbour index, SHALL write each vector together with its producing model identifier in one atomic operation, and SHALL store at most one Checklist_Embedding per Review_Checklist.
8. IF an import supplies a pre-computed embedding whose model identifier differs from the Embedding_Model or whose length differs from 768, THEN THE Backend SHALL ignore the supplied embedding.
9. FOR ALL vectors returned by the Embedding_Service or stored as a Checklist_Embedding, the vector SHALL be a Valid_Vector (invariant).
10. FOR ALL similarity computations, THE Backend SHALL compare a Query_Embedding produced with the Embedding_Model only against Current_Embeddings (invariant).

### Requirement 8: Saving Checklists Never Waits on AI

**User Story:** As a Member, I want creating, editing, and importing checklists to work whatever the state of the key pool, so that AI never blocks my work.

#### Acceptance Criteria

1. WHEN a user submits a valid Review_Checklist create, update, or import request, THE Backend SHALL persist the Review_Checklists and return success without calling the Gemini API during the request.
2. WHEN a Review_Checklist is created, imported without a usable pre-computed embedding, or saved with a changed description, THE Backend SHALL queue the Review_Checklist for the Indexer.
3. WHEN a Review_Checklist is saved with a changed description, THE Backend SHALL delete the existing Checklist_Embedding of that Review_Checklist in the same save.
4. WHEN a Review_Checklist is saved with an unchanged description, THE Backend SHALL leave the existing Checklist_Embedding unchanged.
5. THE Frontend SHALL enable the Review_Checklist create, edit, and import actions in every state of the Key_Pool.

### Requirement 9: Background Indexer

**User Story:** As an Admin, I want missing and outdated embeddings generated automatically in the background, so that semantic features cover the whole knowledge base without manual work.

#### Acceptance Criteria

1. THE Indexer SHALL start a run after a Review_Checklist is queued, after a Pool_Key is added or re-checked successfully, at Backend startup, and when an Admin clicks "Re-index now" in the Indexing_Panel.
2. WHILE an Indexer run is in progress, THE Backend SHALL start no second concurrent run and SHALL perform exactly one further run after the current run ends when new triggers arrived during the run.
3. WHILE a run is in progress, THE Indexer SHALL generate a Current_Embedding for each Review_Checklist that has a Missing_Embedding or a Stale_Embedding when processed, and SHALL skip Review_Checklists that already have a Current_Embedding or were deleted.
4. IF embedding fails for one Review_Checklist, THEN THE Indexer SHALL count the failure, continue with the next Review_Checklist, and leave the failed Review_Checklist for the next run.
5. IF no Active_Key remains during a run, THEN THE Indexer SHALL stop the run and leave every unprocessed Review_Checklist unchanged.
6. WHEN the Backend starts after a deployment that changes the Embedding_Model, THE Indexer SHALL re-index every Review_Checklist with no Admin action.
7. THE Indexing_Panel SHALL display "X of Y checklists indexed", where X is the number of Review_Checklists with a Current_Embedding and Y is the total number of Review_Checklists, whether a run is in progress, and the end time and failed-item count of the last run.
8. WHILE the Key_Pool contains no Active_Key, THE Indexing_Panel SHALL disable "Re-index now".
9. FOR ALL sets of Review_Checklists, a second Indexer run with no edits since a completed first run SHALL send zero embedding requests and SHALL leave every Checklist_Embedding unchanged (idempotence).
10. WHEN an Indexer run completes with zero failures, THE Backend SHALL have no Missing_Embedding or Stale_Embedding among the Review_Checklists that existed at the start of the run and were not edited or deleted during the run.

### Requirement 10: Semantic Features When Unavailable

**User Story:** As a Member, I want semantic search, duplicate detection, and retrieval to step aside cleanly when no key works, so that I can keep working with keyword search and still save my items.

#### Acceptance Criteria

1. WHILE the Key_Pool contains no Active_Key, THE Frontend SHALL disable the Semantic_Search toggle with a one-line hint linking to the AI_Keys_Page, and SHALL keep keyword search and filters working for every Review_Checklist regardless of embedding state.
2. WHILE the Key_Pool contains no Active_Key, THE Frontend SHALL skip the Similarity_Check on save with no dialog and no notice.
3. IF the Backend receives a Semantic_Search, Similarity_Check, or Retrieval_Endpoint request while the Key_Pool contains no Active_Key, THEN THE Backend SHALL reject the request without calling the Gemini API, and THE Retrieval_Endpoint SHALL respond with HTTP status 503 and the message "No Gemini key available".
4. IF Query_Embedding generation fails for a Semantic_Search request, THEN THE Frontend SHALL display "Semantic search is temporarily unavailable" and SHALL keep the entered query text.
5. IF the Similarity_Check fails, THEN THE Frontend SHALL show a small inline note that the duplicate check was skipped, SHALL keep every entered value, and SHALL proceed with the save.
6. IF Query_Embedding generation fails for a Retrieval_Endpoint request, THEN THE Backend SHALL respond with HTTP status 503 and return no Review_Checklists.
7. THE Backend SHALL include in Semantic_Search, Similarity_Check, and Retrieval_Endpoint results only Review_Checklists with a Current_Embedding, ordered by descending similarity.
8. WHEN the Similarity_Check finds at least one Review_Checklist other than the one being edited with a similarity score of 0.70 or higher, THE Frontend SHALL open the duplicate warning dialog listing at most 5 such Review_Checklists in descending score order, and otherwise SHALL save without the dialog.
9. THE Retrieval_Endpoint SHALL generate Query_Embeddings through the Key_Pool independent of the calling user and SHALL set `metadata.modelUsed` to the Embedding_Model identifier, so that identical request bodies from different callers return the same ordering while stored data is unchanged (invariant).

### Requirement 11: Key Security

**User Story:** As a key owner, I want my key kept out of URLs, logs, and responses, so that the key does not leak.

#### Acceptance Criteria

1. THE Gemini_Client SHALL send the key only in the `x-goog-api-key` HTTP header and SHALL exclude the key from the request URL.
2. THE Backend SHALL store every Pool_Key value encrypted at rest and SHALL decrypt a Pool_Key value only when the Gemini_Client sends a request with that Pool_Key or during the one-time carry-over step (Requirement 5.6).
3. THE Backend SHALL exclude every Pool_Key value, plaintext or encrypted, from every API response, exposing only the Key_Hint.
4. THE Backend SHALL write no Pool_Key value or submitted key value to logs, and SHALL replace any key value found in a logged error, including nested causes, with a fixed redaction marker.
5. WHEN the Gemini_Client raises an error, THE Gemini_Client SHALL include the failure category (rate limited, key rejected, upstream unavailable, or network failure) and the HTTP status when one exists, and SHALL exclude the upstream response body, the request URL, and the key.
6. THE Backend SHALL accept key submissions only through the same authenticated API used by the rest of Reviewdoo, and THE Backend README SHALL state that production deployments must serve Reviewdoo over HTTPS and keep ENCRYPTION_KEY out of database backups, because anyone holding both the database and ENCRYPTION_KEY can decrypt stored Pool_Key values.

### Requirement 12: Cleanup and Migration

**User Story:** As a maintainer, I want the per-user AI configuration and unused AI code removed safely, so that the codebase only contains what the product uses.

#### Acceptance Criteria

1. WHEN the Migration runs, THE Migration SHALL create the Key_Pool storage, SHALL carry over Gemini keys as Active Imported_Keys as defined in Requirement 5, SHALL copy no OpenRouter key into the Key_Pool, and SHALL then drop the `AIModelConfig` table and the `AIUsageType` enum.
2. WHEN the Migration runs, THE Migration SHALL delete every Checklist_Embedding whose vector length differs from 768, convert the vector column to `vector(768)`, add the producing-model identifier column, and create the cosine index.
3. WHEN the Migration runs, THE Migration SHALL preserve every Review_Checklist, Reference, Category, User, and app settings row with unchanged values.
4. IF any step of the Migration fails, THEN THE Migration SHALL roll back every change in one transaction.
5. THE Backend SHALL contain no `/ai-model-configs` API, no `processing` usage type, no `classifyComment` or `extractInsight` operation, no OpenRouter provider, and no tests for them, and SHALL implement the Key_Rotation by reworking the existing failover provider.
6. THE Frontend SHALL contain no per-user AI model configuration UI, no embedding-model configuration banner, no embedding-model gating hook, and no tests for them.
7. WHEN the cleanup is complete, THE Backend and THE Frontend SHALL build with zero errors, every remaining test SHALL pass, and no source file other than the Migration and its one-time carry-over step SHALL reference `AIModelConfig`, `AIUsageType`, the retired identifier `text-embedding-004`, or any removed component.

### Requirement 13: Onboarding and Docs

**User Story:** As a new team, I want seed data and docs that match the key-pool model, so that turning on AI is one obvious step.

#### Acceptance Criteria

1. WHEN the seed script runs, once or repeatedly, THE seed script SHALL create no Pool_Key, SHALL send no request to the Gemini API, SHALL create no duplicate record, and SHALL exit with status 0.
2. THE Frontend How-To-Use and About pages SHALL describe AI setup as one step, opening AI Keys and adding a Gemini key, with a link to Google AI Studio for obtaining a key, and SHALL give no instructions for choosing a provider, model, or dimension.
3. THE Backend README SHALL describe adding Gemini keys on the AI_Keys_Page and SHALL state that keys from the same Google Cloud project share one quota.
4. THE Backend README SHALL state that changing the Embedding_Model is a code change in the Backend configuration module, that the replacement model must support 768-value output, and that the next startup re-indexes every Review_Checklist automatically.
5. THE Backend README SHALL state that Gemini keys from the old per-user AI config are moved into the Key_Pool as Active, that each Owner is notified once through the Migration_Notice and can remove an Imported_Key on the AI_Keys_Page, and that OpenRouter keys are dropped.
6. THE Backend `.env.example` file SHALL declare no Gemini key, model, or dimension variable.
