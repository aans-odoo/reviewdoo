import { PrismaClient } from '@prisma/client';
import {
  matchChecklists,
  type MatchableChecklist,
  type MatchedChecklist,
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
 * Loads every review checklist (with its references) and returns only the
 * ones relevant to the supplied changed files, matched deterministically by
 * file pattern and language. No embeddings or AI model configuration are
 * involved — this is a fast, free, repeatable pre-submit check.
 *
 * Results are sorted by severity priority (critical → major → minor →
 * suggestion → other), then by id for stability.
 */
export async function findChecklistsForFiles(
  files: string[],
  languages: string[] = []
): Promise<MatchedChecklist[]> {
  const rows = await prisma.reviewChecklist.findMany({
    include: {
      references: { select: { url: true, description: true } },
    },
  });

  const candidates: MatchableChecklist[] = rows.map((row) => ({
    id: row.id,
    description: row.description,
    severity: String(row.severity),
    category: String(row.category),
    languages: row.languages,
    filePatterns: row.filePatterns,
    references: row.references,
  }));

  const matched = matchChecklists(candidates, files, languages);

  return matched.sort((a, b) => {
    const sevDiff = severityRank(a.severity) - severityRank(b.severity);
    if (sevDiff !== 0) return sevDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
