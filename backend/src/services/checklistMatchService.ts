import { PrismaClient } from '@prisma/client';
import {
  matchChecklists,
  type MatchableChecklist,
  type MatchedChecklist,
  type MatchReason,
} from '../mcp/checklistMatcher.js';

const prisma = new PrismaClient();

/**
 * Severity priority ordering for matched-checklist results, mirroring the
 * ordering used for guidelines so the two MCP responses read consistently.
 * Anything unlisted falls into the `other` bucket and sorts last.
 */
const SEVERITY_PRIORITY: Record<string, number> = {
  critical: 0,
  major: 1,
  minor: 2,
  suggestion: 3,
  other: 4,
};

function severityRank(severity: string): number {
  return SEVERITY_PRIORITY[severity] ?? SEVERITY_PRIORITY.other;
}

/**
 * Specificity ordering: a file-pattern match is the strongest signal that a
 * checklist applies to *this* diff, a language match is weaker, and a general
 * (file-agnostic) checklist is the weakest. Used as a tie-breaker after
 * severity so diff-specific items surface above broad ones.
 */
const SPECIFICITY_PRIORITY: Record<MatchReason, number> = {
  'file-pattern': 0,
  language: 1,
  general: 2,
};

/**
 * Loads every review checklist (with its references) and returns only the
 * ones relevant to the supplied changed files, matched deterministically by
 * file pattern and language. No embeddings or AI model configuration are
 * involved — this is a fast, free, repeatable pre-submit check.
 *
 * Results are ranked so the most actionable, diff-specific items come first:
 *   1. severity        (critical → major → minor → suggestion → other)
 *   2. specificity      (file-pattern → language → general)
 *   3. supporting refs  (more references = a more recurring, validated issue)
 *   4. id               (stable tie-break)
 */
export async function findChecklistsForFiles(
  files: string[],
  languages: string[] = [],
  version?: string
): Promise<MatchedChecklist[]> {
  const rows = await prisma.reviewChecklist.findMany({
    include: {
      category: true,
      references: { select: { url: true, description: true } },
    },
  });

  const candidates: MatchableChecklist[] = rows.map((row) => ({
    id: row.id,
    description: row.description,
    severity: String(row.severity),
    category: row.category?.name ?? '',
    scope: row.scope,
    languages: row.languages,
    filePatterns: row.filePatterns,
    minVersion: row.minVersion,
    maxVersion: row.maxVersion,
    references: row.references,
  }));

  const matched = matchChecklists(candidates, files, languages, version);

  return matched.sort((a, b) => {
    const sevDiff = severityRank(a.severity) - severityRank(b.severity);
    if (sevDiff !== 0) return sevDiff;

    const specDiff =
      SPECIFICITY_PRIORITY[a.matchReason] - SPECIFICITY_PRIORITY[b.matchReason];
    if (specDiff !== 0) return specDiff;

    const refDiff = b.references.length - a.references.length;
    if (refDiff !== 0) return refDiff;

    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
