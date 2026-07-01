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

  it('falls back to a language hit when no pattern matches', () => {
    const result = matchChecklists(
      [checklist({ id: 'a', filePatterns: ['*.css'], languages: ['typescript'] })],
      ['src/app.ts']
    );
    expect(result).toHaveLength(1);
    expect(result[0].matchReason).toBe('language');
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
