/**
 * Pure, deterministic matching of review checklists against the set of files
 * touched by a diff.
 *
 * The point of the self-check flow is to surface only the checklists that
 * actually apply to what the developer changed — not the whole library. A
 * A `code`- or `comment`-scoped checklist is matched by language and then
 * narrowed by file pattern: its `languages` must match a changed file's
 * language, AND — if it defines any `filePatterns` — at least one pattern must
 * match a changed file. A pattern therefore restricts a language rule to a
 * subset of files rather than widening it (a `*_plugin.js` rule is dropped from
 * a diff that only touches `form_interaction.js`). A checklist with no
 * languages counts as "any language"; with no patterns it is not narrowed.
 *
 * A `commit_message`- or `general`-scoped checklist is file-independent, so it
 * always applies regardless of the changed files — see {@link matchChecklists}.
 *
 * This module is intentionally side-effect free: no Prisma, no MCP SDK, no
 * embedding calls. Same input always produces the same output, so it can be
 * unit-tested in isolation and runs without any AI model configuration.
 */

/**
 * Where a checklist applies. `code` items are matched to a diff via
 * `languages`/`filePatterns`; every other scope is a file-independent review
 * context that always surfaces. Mirrors the Prisma `ChecklistScope` enum, but
 * declared locally so this module stays free of any Prisma dependency.
 */
import { compareVersions } from '../utils/checklistVersions.js';

export type ChecklistScope = 'code' | 'commit_message' | 'comment' | 'general';

/** A checklist as needed for matching. Mirrors the persisted shape loosely. */
export interface MatchableChecklist {
  id: string;
  description: string;
  severity: string;
  category: string;
  scope: ChecklistScope;
  languages: string[];
  filePatterns: string[];
  minVersion?: string | null;
  maxVersion?: string | null;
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
 * Converts a simple glob pattern into a regular-expression *body* (no `^`/`$`
 * anchors — callers add whichever anchoring they need).
 *
 * Supported syntax (covers the patterns checklist authors actually enter):
 *   - `**\/` (a globstar segment) matches zero or more directory segments, so
 *     `interaction/**\/*.js` matches both `interaction/a.js` and
 *     `interaction/sub/a.js`.
 *   - `**` elsewhere matches any run of characters including `/`
 *   - `*`  matches any run of characters except `/`
 *   - `?`  matches a single character except `/`
 * All other characters are matched literally (regex metacharacters escaped).
 */
function globToRegExpBody(pattern: string): string {
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '*' && pattern[i + 1] === '*') {
      const prevIsSlash = i === 0 || pattern[i - 1] === '/';
      const nextIsSlash = pattern[i + 2] === '/';
      // A `**/` segment on directory boundaries matches zero or more dirs.
      if (prevIsSlash && nextIsSlash) {
        out += '(?:.*/)?';
        i += 3; // consume `**/`
        continue;
      }
      out += '.*';
      i += 2; // consume `**`
      continue;
    }
    if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
    i += 1;
  }
  return out;
}

/**
 * Tests whether a single glob pattern matches a single file path.
 *
 * Matching favours recall, because the diffs under review come from arbitrary
 * subfolders of a (often multi-repo) workspace while checklist authors write
 * patterns relative to a package root:
 *
 *   - Bare patterns (`*.ts`, `*plugin.js`) match the file's basename at any
 *     depth.
 *   - Path patterns (`interaction/**\/*.js`) match at any directory depth by
 *     default — `interaction/**\/*.js` matches `a/b/interaction/x.js` — so a
 *     rule scoped to a package subtree still fires when that subtree is nested
 *     inside a monorepo checkout.
 *   - A leading `/` anchors a pattern to the path root (`/src/*.ts` only
 *     matches top-level `src`), for authors who need the stricter behaviour.
 */
export function globMatch(pattern: string, filePath: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  const normalizedPath = filePath.replace(/\\/g, '/');

  if (!trimmed.includes('/')) {
    const base = normalizedPath.split('/').pop() ?? normalizedPath;
    return new RegExp(`^${globToRegExpBody(trimmed)}$`).test(base);
  }

  const rootAnchored = trimmed.startsWith('/');
  const core = rootAnchored ? trimmed.slice(1) : trimmed;
  const body = globToRegExpBody(core);
  // Root-anchored patterns must match from the start; otherwise the pattern
  // may match any whole-segment suffix of the path (depth-agnostic).
  const prefix = rootAnchored ? '^' : '(?:^|/)';
  return new RegExp(`${prefix}${body}$`).test(normalizedPath);
}

/**
 * Returns the subset of `checklists` relevant to the changed `files`.
 *
 * For a `code`/`comment` checklist, relevance is language AND pattern:
 *   - its `languages` must match a language inferred from the files or an
 *     explicitly supplied language (case-insensitive), and
 *   - if it has `filePatterns`, at least one must match a changed file (so a
 *     pattern narrows the rule to a subset of that language's files).
 * A checklist with no languages counts as "any language"; with no patterns it
 * is not narrowed. `commit_message`/`general` checklists always match.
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
  explicitLanguages: string[] = [],
  version?: string
): MatchedChecklist[] {
  const fileLangs = detectLanguagesFromFiles(files);
  for (const lang of explicitLanguages) {
    const cleaned = lang.trim().toLowerCase();
    if (cleaned) fileLangs.add(cleaned);
  }

  const matched: MatchedChecklist[] = [];
  for (const checklist of checklists) {
    if (version !== undefined && (
      (checklist.minVersion != null && compareVersions(version, checklist.minVersion) < 0) ||
      (checklist.maxVersion != null && compareVersions(version, checklist.maxVersion) > 0)
    )) continue;
    // `commit_message` and `general` are genuinely file-independent: a commit
    // message exists for every review, and a general rule applies broadly. They
    // always surface regardless of the changed files.
    if (checklist.scope === 'commit_message' || checklist.scope === 'general') {
      matched.push({ ...checklist, isGeneral: true, matchReason: 'general' });
      continue;
    }

    // `code` and `comment` are matched by language, then *narrowed* by file
    // pattern:
    //   - the checklist's language must match a changed file's language, AND
    //   - if the checklist has file patterns, at least one must match a changed
    //     file.
    // So a pattern restricts a language rule to a subset of files rather than
    // widening it: a `*_plugin.js` rule is dropped from a diff that only
    // touches `form_interaction.js`, even though both are JavaScript. A
    // checklist with no languages counts as "any language"; with no patterns it
    // is not narrowed.
    const hasPatterns = checklist.filePatterns.length > 0;
    const hasLanguages = checklist.languages.length > 0;

    const languageOk =
      !hasLanguages ||
      checklist.languages.some((lang) => fileLangs.has(lang.trim().toLowerCase()));

    const patternOk =
      !hasPatterns ||
      checklist.filePatterns.some((pattern) =>
        files.some((file) => globMatch(pattern, file))
      );

    if (!languageOk || !patternOk) continue;

    if (hasPatterns) {
      // Narrowed to a specific file pattern — the most precise signal.
      matched.push({ ...checklist, isGeneral: false, matchReason: 'file-pattern' });
    } else if (hasLanguages) {
      matched.push({ ...checklist, isGeneral: false, matchReason: 'language' });
    } else {
      // No language and no pattern: applies to any changed file.
      matched.push({ ...checklist, isGeneral: true, matchReason: 'general' });
    }
  }

  return matched;
}
