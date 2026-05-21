import type { RawComment } from '../platforms/types.js';

export type Severity = "critical" | "major" | "minor" | "suggestion";

export type Category =
  | "security"
  | "performance"
  | "readability"
  | "architecture"
  | "testing"
  | "error-handling"
  | "accessibility"
  | "other";

export interface ExtractedInsight {
  description: string;
  severity: Severity;
  category: Category;
  languages: string[];
  filePatterns: string[];
}

/**
 * Re-export the platform-adapter `RawComment` so the rest of the system can
 * import it from `types/domain` without reaching across the adapter boundary.
 */
export type { RawComment } from '../platforms/types.js';

/**
 * Back-compat alias for the legacy `RawCommentInput` shape. New code should
 * use `RawComment` directly.
 *
 * Note: the field set differs from the previous `RawCommentInput`. Callers
 * that constructed the old shape (`authorUsername`, `platform`, `timestamp`)
 * will fail to type-check until they are migrated to the new fields. This is
 * intentional - those callers are being rewritten in subsequent tasks.
 */
export type RawCommentInput = RawComment;

export type Verdict = 'save' | 'merge' | 'discard';

export type VerdictReason =
  | 'bot_author'
  | 'self_comment_by_pr_author'
  | 'too_short'
  | 'approval_only'
  | 'acknowledgement_reply'
  | 'question_only'
  | 'empty_after_normalization'
  | 'untracked_pr_author'
  | 'pr_specific_nit'
  | 'question'
  | 'acknowledgement'
  | 'other'
  | 'generalizable_insight';

export interface QualificationVerdict {
  verdict: Verdict;
  verdictReason: VerdictReason;
  /** 0..1 */
  verdictConfidence: number;
  gateVersion: string;
  source: 'deterministic' | 'ai';
}

export interface PipelineOutcome {
  action:
    | 'created'
    | 'merged'
    | 'rejected'
    | 'reference_already_exists'
    | 'rejected_already_exists_updated'
    | 'failed';
  reviewChecklistId?: string;
  referenceId?: string;
  rejectedCommentId?: string;
  verdict?: QualificationVerdict;
  error?: string;
}

/**
 * Legacy result shape returned by the pre-pipeline `processComment`.
 */
export interface ProcessingResult {
  action: "created" | "deduplicated" | "failed";
  reviewChecklistId?: string;
  referenceId?: string;
  error?: string;
}
