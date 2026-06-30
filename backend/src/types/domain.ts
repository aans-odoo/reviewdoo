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
