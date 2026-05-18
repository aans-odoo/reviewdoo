import type {
  MatchedGuideline,
  TagWithCount,
} from '../services/tagGuidelineService.js';

/**
 * Pure markdown rendering for the MCP tool responses.
 *
 * These functions are intentionally side-effect free: no Prisma, no MCP SDK.
 * Same input always produces the same output (deterministic), so they can be
 * unit-tested in isolation.
 */

/**
 * Severity rendering order for the guideline list. Anything not in this set
 * is grouped under an `OTHER` heading that sorts last.
 */
const SEVERITY_ORDER = ['critical', 'major', 'minor', 'suggestion'] as const;
const KNOWN_SEVERITY_SET: ReadonlySet<string> = new Set(SEVERITY_ORDER);

/**
 * Renders the tag-list response for the `list_guideline_tags` tool as
 * deterministic markdown.
 *
 * Assumes the input is already sorted alphabetically by name with the
 * synthetic `__untagged__` entry placed last when present (the upstream
 * service guarantees this ordering). The renderer does not re-sort.
 */
export function formatTagListAsMarkdown(tags: TagWithCount[]): string {
  if (tags.length === 0) {
    return [
      '## Available guideline tags',
      '',
      '_No guideline tags exist yet. Add guidelines in Reviewdoo before requesting them via MCP._',
    ].join('\n');
  }

  const lines: string[] = ['## Available guideline tags', ''];
  for (const tag of tags) {
    lines.push(`- ${tag.name} (${tag.guidelineCount} guidelines)`);
  }
  lines.push('');
  lines.push(
    'Pick the tags relevant to the changed files, then call `get_guidelines_by_tags` with the chosen tag names.'
  );
  return lines.join('\n');
}

/**
 * Renders the guideline-list response for the `get_guidelines_by_tags` tool
 * as deterministic markdown. Guidelines are grouped by severity in
 * priority order (CRITICAL → MAJOR → MINOR → SUGGESTION → OTHER), and the
 * tags shown beside each guideline are sorted alphabetically.
 *
 * When `unrecognizedTags` is non-empty, a footer line tells the caller which
 * tags were not found so the IDE can self-correct.
 */
export function formatGuidelinesAsMarkdown(
  guidelines: MatchedGuideline[],
  unrecognizedTags: string[]
): string {
  // Empty match list: short message, plus the unrecognized-tags footer if any.
  if (guidelines.length === 0) {
    const lines: string[] = [
      '## Guidelines',
      '',
      '_No guidelines match the requested tags._',
    ];
    if (unrecognizedTags.length > 0) {
      lines.push('');
      lines.push(renderUnrecognizedFooter(unrecognizedTags));
    }
    return lines.join('\n');
  }

  // Group guidelines by severity. Within each group, preserve the input order
  // (the upstream service has already sorted by id within severity).
  const groups = new Map<string, MatchedGuideline[]>();
  for (const g of guidelines) {
    const key = KNOWN_SEVERITY_SET.has(g.severity) ? g.severity : 'other';
    const bucket = groups.get(key);
    if (bucket) {
      bucket.push(g);
    } else {
      groups.set(key, [g]);
    }
  }

  const lines: string[] = [`## Guidelines (${guidelines.length} matched)`, ''];

  // Render known severities in priority order.
  for (const sev of SEVERITY_ORDER) {
    const bucket = groups.get(sev);
    if (!bucket || bucket.length === 0) continue;
    appendSeverityGroup(lines, sev.toUpperCase(), bucket);
  }

  // Render the catch-all OTHER bucket last.
  const otherBucket = groups.get('other');
  if (otherBucket && otherBucket.length > 0) {
    appendSeverityGroup(lines, 'OTHER', otherBucket);
  }

  if (unrecognizedTags.length > 0) {
    lines.push(renderUnrecognizedFooter(unrecognizedTags));
  } else {
    // Strip the trailing blank line emitted after the last severity group so
    // the output ends with a newline-free final line. Keeps determinism tidy.
    if (lines[lines.length - 1] === '') {
      lines.pop();
    }
  }

  return lines.join('\n');
}

function appendSeverityGroup(
  lines: string[],
  heading: string,
  bucket: MatchedGuideline[]
): void {
  lines.push(`### ${heading}`);
  lines.push('');
  for (const g of bucket) {
    const sortedTags = [...g.tags].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const tagPart = sortedTags.length > 0 ? `[${sortedTags.join(', ')}] ` : '';
    lines.push(`- ${tagPart}${g.content}`);
  }
  lines.push('');
}

function renderUnrecognizedFooter(unrecognizedTags: string[]): string {
  const quoted = unrecognizedTags.map((t) => `\`${t}\``).join(', ');
  return `> Tags not found: ${quoted} — call \`list_guideline_tags\` to see the actual tag names.`;
}
