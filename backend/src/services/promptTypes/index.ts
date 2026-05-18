/**
 * Prompt-type registry initialization.
 *
 * Importing this module populates the prompt-service registry with every
 * prompt type the backend exposes. Today there is exactly one type
 * (`single-commit-review`); adding more is a one-file change here plus a
 * new file under `promptTypes/`.
 *
 * The registry is module-side-effect-driven, so callers that need types
 * available simply `import './promptTypes/index.js'` once at startup.
 */

import { registerPromptType } from '../promptService.js';
import {
  singleCommitReview,
  singleCommitReviewFields,
} from './singleCommitReview.js';

registerPromptType(singleCommitReview, singleCommitReviewFields);
