/**
 * Pure, deterministic matching of review checklists against the set of files
 * touched by a diff.
 *
 * The point of the self-check flow is to surface only the checklists that
 * actually apply to what the developer changed — not the whole library. A
 * checklist applies when one of its `filePatterns` matches a changed file, or
 * one of its `languages` matches a language inferred from the changed files
 * (or supplied explicitly). A checklist with neither patterns nor languages is
 * treated as "general" and always applies.
 *
 * This module is intentionally side-effect free: no Prisma, no MCP SDK, no
 * embedding calls. Same input always produces the same output, so it can be
 * unit-tested in isolation and runs without any AI model configuration.
 */

/** A checklist as needed for matching. Mirrors the persisted shape loosely. */
export interface MatchableChecklist {
  id: string;
  description: string;
  severity: string;
  category: string;
  languages: string[];
  filePatterns: string[];
  references: Array<{ url: string; description?: string | null }>;
}

/**
 * Why a checklist matched the diff, ordered from most to least specific:
 *   - `file-pattern` — one of its globs matched a changed file (most specific).
 *   - `language`     — one of its languages matched a changed file's language.
 *   - `general`      — it has no patterns/languages, so it applies broadly.
 *
 * Used to rank diff-specific checklists above broad ones in the response.
 */
export type MatchReason = 'file-pattern' | 'language' | 'general';

/** A checklist that matched the diff, plus why it matched. */
export interface MatchedChecklist extends MatchableChecklist {
  /** True when the checklist has no patterns/languages and applies broadly. */
  isGeneral: boolean;
  /** How the checklist matched — drives relevance ordering in the response. */
  matchReason: MatchReason;
}

/**
 * Maps a lowercased file extension (without the dot) to a canonical language
 * name. Kept small and explicit — checklist `languages` are author-entered
 * free text, so matching is done case-insensitively against these values and
 * the raw extension itself, which keeps the map from having to be exhaustive.
 */
const EXTENSION_LANGUAGE: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  php: 'php',
  cs: 'csharp',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  css: 'css',
  scss: 'css',
  sass: 'css',
  less: 'css',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  md: 'markdown',
  sql: 'sql',
  sh: 'shell',
  bash: 'shell',
};

/** Returns the lowercased extension of a path, or '' when there is none. */
function extensionOf(filePath: string): string {
  const base = filePath.split('/').pop() ?? filePath;
  const dot = base.lastIndexOf('.');
  // A leading dot (dotfile) or no dot at all means no usable extension.
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

/**
 * Derives the set of languages implied by a list of changed file paths.
 *
 * Each file contributes both its canonical language (when the extension is
 * known) and the raw extension, so checklists whose `languages` were entered
 * as either `"typescript"` or `"ts"` both match. All values are lowercased.
 */
export function detectLanguagesFromFiles(files: string[]): Set<string> {
  const langs = new Set<string>();
  for (const file of files) {
    const ext = extensionOf(file);
    if (!ext) continue;
    langs.add(ext);
    const mapped = EXTENSION_LANGUAGE[ext];
    if (mapped) langs.add(mapped);
  }
  return langs;
}

/**
 * Converts a simple glob pattern into an anchored regular expression.
 *
 * Supported syntax (covers the patterns checklist authors actually enter):
 *   - `**` matches any run of characters including `/`
 *   - `*`  matches any run of characters except `/`
 *   - `?`  matches a single character except `/`
 * All other characters are matched literally (regex metacharacters escaped).
 */
function globToRegExp(pattern: string): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        out += '.*';
        i += 1;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return new RegExp(`^${out}$`);
}

/**
 * Tests whether a single glob pattern matches a single file path.
 *
 * Patterns containing a `/` are matched against the full (forward-slash
 * normalized) path; bare patterns such as `*.ts` are matched against the file's
 * basename so they apply regardless of directory depth.
 */
export function globMatch(pattern: string, filePath: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  const normalizedPath = filePath.replace(/\\/g, '/');
  const target = trimmed.includes('/')
    ? normalizedPath
    : normalizedPath.split('/').pop() ?? normalizedPath;
  return globToRegExp(trimmed).test(target);
}

/**
 * Returns the subset of `checklists` relevant to the changed `files`.
 *
 * A checklist is relevant when:
 *   - any of its `filePatterns` matches any changed file, OR
 *   - any of its `languages` matches a language inferred from the files or an
 *     explicitly supplied language (case-insensitive), OR
 *   - it has neither patterns nor languages (a "general" checklist).
 *
 * Each result carries a {@link MatchReason} (`file-pattern` > `language` >
 * `general`) so callers can rank diff-specific checklists above broad ones.
 * Results otherwise preserve the input order of `checklists`; callers that need
 * a specific ordering (e.g. by severity then specificity) should sort the
 * result — see `findChecklistsForFiles`.
 */
export function matchChecklists(
  checklists: MatchableChecklist[],
  files: string[],
  explicitLanguages: string[] = []
): MatchedChecklist[] {
  const fileLangs = detectLanguagesFromFiles(files);
  for (const lang of explicitLanguages) {
    const cleaned = lang.trim().toLowerCase();
    if (cleaned) fileLangs.add(cleaned);
  }

  const matched: MatchedChecklist[] = [];
  for (const checklist of checklists) {
    const hasPatterns = checklist.filePatterns.length > 0;
    const hasLanguages = checklist.languages.length > 0;

    if (!hasPatterns && !hasLanguages) {
      matched.push({ ...checklist, isGeneral: true, matchReason: 'general' });
      continue;
    }

    const patternHit =
      hasPatterns &&
      checklist.filePatterns.some((pattern) =>
        files.some((file) => globMatch(pattern, file))
      );

    const languageHit =
      hasLanguages &&
      checklist.languages.some((lang) =>
        fileLangs.has(lang.trim().toLowerCase())
      );

    // A file-pattern hit is the most specific signal that the checklist
    // applies to *this* diff, so it takes precedence over a language hit when
    // both are true.
    if (patternHit) {
      matched.push({ ...checklist, isGeneral: false, matchReason: 'file-pattern' });
    } else if (languageHit) {
      matched.push({ ...checklist, isGeneral: false, matchReason: 'language' });
    }
  }

  return matched;
}
