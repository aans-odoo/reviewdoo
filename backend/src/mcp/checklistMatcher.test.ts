import { describe, it, expect } from 'vitest';
import {
  matchChecklists,
  detectLanguagesFromFiles,
  globMatch,
  type MatchableChecklist,
} from './checklistMatcher.js';

function checklist(
  partial: Partial<MatchableChecklist> & { id: string }
): MatchableChecklist {
  return {
    description: `desc-${partial.id}`,
    severity: 'minor',
    category: 'other',
    scope: 'code',
    languages: [],
    filePatterns: [],
    references: [],
    ...partial,
  };
}

describe('detectLanguagesFromFiles', () => {
  it('maps extensions to canonical languages and keeps the raw extension', () => {
    const langs = detectLanguagesFromFiles(['src/app.ts', 'styles/main.css']);
    expect(langs.has('typescript')).toBe(true);
    expect(langs.has('ts')).toBe(true);
    expect(langs.has('css')).toBe(true);
  });

  it('ignores dotfiles and extensionless files', () => {
    const langs = detectLanguagesFromFiles(['.env', 'Makefile']);
    expect(langs.size).toBe(0);
  });
});

describe('globMatch', () => {
  it('matches a bare pattern against the basename at any depth', () => {
    expect(globMatch('*.ts', 'src/deep/app.ts')).toBe(true);
    expect(globMatch('*.ts', 'src/app.js')).toBe(false);
  });

  it('matches path patterns with ** against the full path', () => {
    expect(globMatch('src/**/*.ts', 'src/a/b/c.ts')).toBe(true);
    expect(globMatch('src/*.ts', 'src/a/b.ts')).toBe(false);
  });

  it('treats a globstar segment as matching zero or more directories', () => {
    // Direct child (zero intermediate dirs) must match, not just nested files.
    expect(globMatch('interaction/**/*.js', 'interaction/foo.js')).toBe(true);
    expect(globMatch('interaction/**/*.js', 'interaction/sub/foo.js')).toBe(true);
  });

  it('matches path patterns at any depth so monorepo subtrees still fire', () => {
    expect(
      globMatch('interaction/**/*.js', 'addons/website/static/src/interaction/foo.js')
    ).toBe(true);
    expect(globMatch('src/*.ts', 'packages/app/src/index.ts')).toBe(true);
  });

  it('anchors a pattern to the path root when it starts with a slash', () => {
    expect(globMatch('/src/*.ts', 'src/index.ts')).toBe(true);
    expect(globMatch('/src/*.ts', 'packages/app/src/index.ts')).toBe(false);
  });
});

describe('matchChecklists matchReason', () => {
  it('flags a file-pattern hit as the most specific reason', () => {
    const result = matchChecklists(
      [checklist({ id: 'a', filePatterns: ['*.ts'], languages: ['typescript'] })],
      ['src/app.ts']
    );
    expect(result).toHaveLength(1);
    expect(result[0].matchReason).toBe('file-pattern');
    expect(result[0].isGeneral).toBe(false);
  });

  it('narrows by pattern: excludes a checklist whose pattern matches no changed file', () => {
    // Language matches (typescript) but the pattern does not — the pattern
    // narrows the rule out of this diff rather than the language including it.
    const result = matchChecklists(
      [checklist({ id: 'a', filePatterns: ['*.css'], languages: ['typescript'] })],
      ['src/app.ts']
    );
    expect(result).toHaveLength(0);
  });

  it('narrows within a language: drops non-matching patterns, keeps unscoped ones', () => {
    const items = [
      checklist({ id: 'general-js', languages: ['javascript'] }),
      checklist({ id: 'plugin-only', languages: ['javascript'], filePatterns: ['*_plugin.js'] }),
    ];
    const result = matchChecklists(items, ['website/interaction/form_interaction.js']);
    // The plugin-only rule is filtered out; the general JS rule stays.
    expect(result.map((r) => r.id)).toEqual(['general-js']);
    expect(result[0].matchReason).toBe('language');
  });

  it('keeps a pattern-scoped checklist when a changed file matches it', () => {
    const result = matchChecklists(
      [checklist({ id: 'plugin', languages: ['javascript'], filePatterns: ['*_plugin.js'] })],
      ['website/static/foo_plugin.js']
    );
    expect(result).toHaveLength(1);
    expect(result[0].matchReason).toBe('file-pattern');
  });

  it('treats a checklist with no patterns/languages as general and always matches', () => {
    const result = matchChecklists(
      [checklist({ id: 'a' })],
      ['anything.xyz']
    );
    expect(result).toHaveLength(1);
    expect(result[0].matchReason).toBe('general');
    expect(result[0].isGeneral).toBe(true);
  });

  it('excludes checklists whose patterns and languages both miss', () => {
    const result = matchChecklists(
      [checklist({ id: 'a', filePatterns: ['*.css'], languages: ['css'] })],
      ['src/app.ts']
    );
    expect(result).toHaveLength(0);
  });

  it('always surfaces commit_message and general scopes regardless of files', () => {
    const result = matchChecklists(
      [
        checklist({ id: 'commit', scope: 'commit_message', languages: ['python'] }),
        checklist({ id: 'general', scope: 'general', filePatterns: ['*.py'] }),
      ],
      ['src/app.ts'] // no python file, but both still surface (file-independent)
    );
    expect(result).toHaveLength(2);
    expect(result.every((r) => r.isGeneral && r.matchReason === 'general')).toBe(true);
  });

  it('applies an unscoped comment checklist to any changed file', () => {
    const result = matchChecklists(
      [checklist({ id: 'c', scope: 'comment' })],
      ['src/app.ts']
    );
    expect(result).toHaveLength(1);
    expect(result[0].matchReason).toBe('general');
  });

  it('narrows a language-specific comment checklist to matching files', () => {
    const pyDocstringRule = checklist({ id: 'c', scope: 'comment', languages: ['python'] });
    // Fires on a Python change...
    expect(matchChecklists([pyDocstringRule], ['src/app.py'])).toHaveLength(1);
    expect(matchChecklists([pyDocstringRule], ['src/app.py'])[0].matchReason).toBe('language');
    // ...but not on a JS-only diff.
    expect(matchChecklists([pyDocstringRule], ['src/app.js'])).toHaveLength(0);
  });

  it('honours explicitly supplied languages', () => {
    const result = matchChecklists(
      [checklist({ id: 'a', languages: ['python'] })],
      ['Dockerfile'],
      ['python']
    );
    expect(result).toHaveLength(1);
    expect(result[0].matchReason).toBe('language');
  });
});
