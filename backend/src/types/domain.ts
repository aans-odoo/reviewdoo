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

export interface RawCommentInput {
  body: string;
  authorUsername: string;
  prUrl: string;
  commentUrl: string;
  platform: string;
  timestamp: Date;
}

export interface ProcessingResult {
  action: "created" | "deduplicated" | "failed";
  reviewChecklistId?: string;
  referenceId?: string;
  error?: string;
}

export interface ValidationResult {
  valid: boolean;
  comment?: RawCommentInput;
  error?: string;
}
