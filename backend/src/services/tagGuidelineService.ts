import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

/**
 * A tag name with a count of how many guidelines reference it.
 *
 * The synthetic name `__untagged__` is used to represent guidelines that
 * have no tag associations at all.
 */
export interface TagWithCount {
  /** Tag name, or `__untagged__` for the synthetic untagged bucket. */
  name: string;
  /** Number of guidelines associated with this tag. */
  guidelineCount: number;
}

/**
 * A guideline returned by tag-based retrieval. Includes every tag attached
 * to the guideline (not just the ones the caller asked for) so the consumer
 * (LLM via MCP) can see the full tag context.
 */
export interface MatchedGuideline {
  id: string;
  content: string;
  severity: string;
  /** Every tag attached to this guideline, not only the queried ones. */
  tags: string[];
}

/**
 * Result of {@link findGuidelinesByTagNames}.
 *
 * - `guidelines`: matched guidelines, deduplicated by id and sorted by
 *   severity priority (critical → major → minor → suggestion → other), then by id.
 * - `unrecognizedTags`: any caller-supplied tag names that do not exist in the
 *   database. The synthetic `__untagged__` is always treated as recognized and
 *   never appears in this list.
 */
export interface GuidelinesByTagsResult {
  guidelines: MatchedGuideline[];
  unrecognizedTags: string[];
}

/**
 * Returns every tag in the system with a count of guidelines per tag.
 *
 * Tags are sorted alphabetically by name. If any guidelines have no tags,
 * a synthetic `{ name: '__untagged__', guidelineCount: N }` entry is appended
 * (only when N > 0), so it always sorts last in the returned list.
 *
 * Pure SQL — no AI provider calls, no embedding queries.
 */
export async function listTagsWithCounts(): Promise<TagWithCount[]> {
  const tagRows = await prisma.tag.findMany({
    select: {
      name: true,
      _count: { select: { guidelines: true } },
    },
    orderBy: { name: 'asc' },
  });

  const result: TagWithCount[] = tagRows.map((t) => ({
    name: t.name,
    guidelineCount: t._count.guidelines,
  }));

  const untaggedCount = await prisma.guideline.count({
    where: { tags: { none: {} } },
  });

  if (untaggedCount > 0) {
    result.push({ name: '__untagged__', guidelineCount: untaggedCount });
  }

  return result;
}

/** Synthetic tag name that selects guidelines with no tag associations. */
const UNTAGGED_SENTINEL = '__untagged__';

/**
 * Severity priority ordering for tag-based retrieval results. Anything not
 * listed here falls into the `other` bucket and sorts last among severities.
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
 * Returns the guidelines associated with any of the requested tag names
 * (logical OR, deduplicated by guideline id), plus a list of any tag names
 * that did not match an existing tag.
 *
 * Pass the synthetic `__untagged__` to also include guidelines that have
 * no tag associations. `__untagged__` is always treated as recognized and
 * never appears in `unrecognizedTags`.
 *
 * The input is trimmed and de-duplicated (case-sensitive) before querying.
 *
 * Results are sorted by severity priority (critical → major → minor →
 * suggestion → other), then by guideline id for stability.
 *
 * Pure SQL — no AI provider calls, no embedding queries.
 */
export async function findGuidelinesByTagNames(
  tagNames: string[]
): Promise<GuidelinesByTagsResult> {
  // Trim and de-duplicate (case-sensitive). Drop any empties produced by trimming.
  const cleaned = Array.from(
    new Set(tagNames.map((t) => t.trim()).filter((t) => t.length > 0))
  );

  // Split out the synthetic untagged sentinel from real tag names.
  const includeUntagged = cleaned.includes(UNTAGGED_SENTINEL);
  const realTags = cleaned.filter((t) => t !== UNTAGGED_SENTINEL);

  // Resolve which of the requested real tags actually exist in the database.
  const existingTagRows = realTags.length
    ? await prisma.tag.findMany({
        where: { name: { in: realTags } },
        select: { name: true },
      })
    : [];
  const existingRealTags = existingTagRows.map((t) => t.name);
  const existingSet = new Set(existingRealTags);
  const unrecognizedTags = realTags.filter((t) => !existingSet.has(t));

  // Query guidelines matching any of the existing real tags.
  const taggedGuidelines = existingRealTags.length
    ? await prisma.guideline.findMany({
        where: { tags: { some: { name: { in: existingRealTags } } } },
        include: { tags: { select: { name: true } } },
      })
    : [];

  // Optionally include guidelines with no tags at all.
  const untaggedGuidelines = includeUntagged
    ? await prisma.guideline.findMany({
        where: { tags: { none: {} } },
        include: { tags: { select: { name: true } } },
      })
    : [];

  // Merge and de-duplicate by id (a guideline matching multiple real tags
  // appears once; an untagged guideline can never overlap the tagged set).
  const byId = new Map<string, MatchedGuideline>();
  for (const g of [...taggedGuidelines, ...untaggedGuidelines]) {
    if (byId.has(g.id)) continue;
    byId.set(g.id, {
      id: g.id,
      content: g.content,
      severity: g.severity,
      tags: g.tags.map((t) => t.name),
    });
  }

  // Sort by severity priority, then by id for stability.
  const guidelines = Array.from(byId.values()).sort((a, b) => {
    const sevDiff = severityRank(a.severity) - severityRank(b.severity);
    if (sevDiff !== 0) return sevDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return { guidelines, unrecognizedTags };
}
