import { describe, it, expect } from 'vitest';
import { formatChecklistsAsMarkdown } from './formatChecklists.js';
import type { MatchedChecklist } from './checklistMatcher.js';

function matched(
  partial: Partial<MatchedChecklist> & { id: string }
): MatchedChecklist {
  return {
    description: `desc-${partial.id}`,
    severity: 'minor',
    category: 'other',
    scope: 'code',
    languages: [],
    filePatterns: [],
    references: [],
    isGeneral: false,
    matchReason: 'file-pattern',
    ...partial,
  };
}

describe('formatChecklistsAsMarkdown', () => {
  it('reports when nothing applies', () => {
    const md = formatChecklistsAsMarkdown([], ['src/app.ts']);
    expect(md).toContain('No review checklists apply');
  });

  it('groups by severity and labels general checklists', () => {
    const md = formatChecklistsAsMarkdown(
      [
        matched({ id: 'a', severity: 'critical', category: 'security' }),
        matched({ id: 'b', severity: 'minor', isGeneral: true, matchReason: 'general' }),
      ],
      ['src/app.ts']
    );
    expect(md).toContain('### CRITICAL');
    expect(md).toContain('### MINOR');
    expect(md).toContain('[security]');
    expect(md).toContain('general');
    // Header reflects the full count when nothing is capped.
    expect(md).toContain('(2 apply to 1 changed file)');
  });

  it('caps to the limit and notes how many were omitted', () => {
    const items = Array.from({ length: 5 }, (_, i) =>
      matched({ id: `c${i}`, severity: 'major' })
    );
    const md = formatChecklistsAsMarkdown(items, ['src/app.ts'], 3);
    expect(md).toContain('showing 3 most relevant of 5');
    expect(md).toContain('2 less-relevant checklists omitted');
    // Only the first three (already-ranked) descriptions appear.
    expect(md).toContain('desc-c0');
    expect(md).toContain('desc-c2');
    expect(md).not.toContain('desc-c3');
  });

  it('labels non-code scopes so the caller knows the review context', () => {
    const md = formatChecklistsAsMarkdown(
      [
        matched({ id: 'a', severity: 'major', scope: 'commit_message', isGeneral: true, matchReason: 'general', category: '' }),
        matched({ id: 'b', severity: 'minor', scope: 'comment', isGeneral: true, matchReason: 'general', category: '' }),
      ],
      ['src/app.ts']
    );
    expect(md).toContain('[commit-message]');
    expect(md).toContain('[comment]');
  });

  it('does not add a truncation note when within the limit', () => {
    const md = formatChecklistsAsMarkdown(
      [matched({ id: 'a' })],
      ['src/app.ts'],
      50
    );
    expect(md).not.toContain('omitted');
  });
});
