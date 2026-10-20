import type { MatchedChecklist } from './checklistMatcher.js';

/**
 * Pure markdown rendering for the `get_review_checklists` MCP response.
 *
 * Side-effect free (no Prisma, no MCP SDK): same input always produces the
 * same output, so it can be unit-tested in isolation.
 */

/** Severity rendering order; anything else groups under `OTHER` and sorts last. */
const SEVERITY_ORDER = ['critical', 'major', 'minor', 'suggestion'] as const;
const KNOWN_SEVERITY_SET: ReadonlySet<string> = new Set(SEVERITY_ORDER);

/** Renders a stored category in readable form (legacy `_` becomes `-`). */
function formatCategory(category: string): string {
  return category.replace(/_/g, '-');
}

/**
 * Renders the matched-checklist response as deterministic markdown. Checklists
 * are grouped by severity in priority order (CRITICAL → MAJOR → MINOR →
 * SUGGESTION → OTHER). Each entry shows its category, any reference links, and
 * is flagged when it is a general (file-agnostic) checklist.
 *
 * `files` is echoed back in the header so the caller can confirm which changed
 * files the selection was derived from.
 *
 * When `limit` is provided and fewer items are shown than matched, the input is
 * assumed to be pre-ranked (most relevant first — see `findChecklistsForFiles`)
 * so the top `limit` are kept, and a footer tells the caller how many were
 * omitted and how to narrow the result.
 *
 * When `frontendUrl` is provided, each checklist item includes a link back to
 * its detail page in the Reviewdoo web UI so developers can view or edit it.
 */
export function formatChecklistsAsMarkdown(
  checklists: MatchedChecklist[],
  files: string[],
  limit?: number,
  frontendUrl?: string
): string {
  const fileCount = files.length;
  const fileSummary =
    fileCount > 0
      ? `${fileCount} changed file${fileCount === 1 ? '' : 's'}`
      : 'the provided files';

  if (checklists.length === 0) {
    return [
      '## Review checklists',
      '',
      `_No review checklists apply to ${fileSummary}. Nothing extra to verify before submitting._`,
    ].join('\n');
  }

  const total = checklists.length;
  const shown =
    typeof limit === 'number' && total > limit
      ? checklists.slice(0, limit)
      : checklists;
  const omitted = total - shown.length;

  // Group by severity, preserving the (already severity- then relevance-sorted)
  // input order within each bucket.
  const groups = new Map<string, MatchedChecklist[]>();
  for (const c of shown) {
    const key = KNOWN_SEVERITY_SET.has(c.severity) ? c.severity : 'other';
    const bucket = groups.get(key);
    if (bucket) {
      bucket.push(c);
    } else {
      groups.set(key, [c]);
    }
  }

  const heading =
    omitted > 0
      ? `## Review checklists (showing ${shown.length} most relevant of ${total} that apply to ${fileSummary})`
      : `## Review checklists (${total} apply to ${fileSummary})`;

  const lines: string[] = [
    heading,
    '',
    'Verify each item against your changes before opening the PR.',
    '',
  ];

  for (const sev of SEVERITY_ORDER) {
    const bucket = groups.get(sev);
    if (!bucket || bucket.length === 0) continue;
    appendSeverityGroup(lines, sev.toUpperCase(), bucket, frontendUrl);
  }

  const otherBucket = groups.get('other');
  if (otherBucket && otherBucket.length > 0) {
    appendSeverityGroup(lines, 'OTHER', otherBucket, frontendUrl);
  }

  // Drop the trailing blank line emitted after the last group.
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }

  if (omitted > 0) {
    lines.push('');
    lines.push(
      `> ${omitted} less-relevant checklist${omitted === 1 ? '' : 's'} omitted. Narrow the changed-file list (or review fewer files at a time) to see more specific matches.`
    );
  }

  return lines.join('\n');
}

function appendSeverityGroup(
  lines: string[],
  heading: string,
  bucket: MatchedChecklist[],
  frontendUrl?: string
): void {
  lines.push(`### ${heading}`);
  lines.push('');
  for (const c of bucket) {
    const tags: string[] = [];
    if (c.minVersion != null && c.maxVersion != null) {
      tags.push(c.minVersion === c.maxVersion ? `Odoo ${c.minVersion} only` : `Odoo ${c.minVersion}–${c.maxVersion} inclusive`);
    } else if (c.minVersion != null) tags.push(`Odoo ${c.minVersion}+`);
    else if (c.maxVersion != null) tags.push(`Odoo ≤ ${c.maxVersion}`);
    if (c.category && c.category.trim()) tags.push(formatCategory(c.category));
    // Surface the review context so the caller knows *what* to check against:
    // the commit message, a code comment, or (for broad rules) that it applies
    // generally rather than to a specific file.
    if (c.scope === 'commit_message') {
      tags.push('commit-message');
    } else if (c.scope === 'comment') {
      tags.push('comment');
    } else if (c.scope === 'general' || c.isGeneral) {
      tags.push('general');
    }
    const prefix = tags.length > 0 ? `[${tags.join(', ')}] ` : '';
    lines.push(`- [ ] ${prefix}${c.description}`);
    // Link to the checklist detail page in the Reviewdoo web UI.
    if (frontendUrl) {
      const baseUrl = frontendUrl.replace(/\/+$/, '');
      lines.push(`  - Checklist: [View in Reviewdoo](${baseUrl}/review-checklists/${c.id})`);
    }
    for (const ref of c.references) {
      const label = ref.description?.trim() ? ref.description.trim() : ref.url;
      lines.push(`  - Reference: [${label}](${ref.url})`);
    }
  }
  lines.push('');
}
