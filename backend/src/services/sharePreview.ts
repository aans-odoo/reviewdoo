// Link previews for shared checklist URLs. Chat crawlers (Discord, WhatsApp,
// Slack...) do not run the SPA's JS, so the frontend's vercel.json rewrites
// their requests here to get checklist-specific Open Graph tags and a PNG card.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Token, Tokens } from 'marked' with { 'resolution-mode': 'import' };

interface PreviewItem {
  id: string;
  description: string;
  severity: string;
  scope: string;
  category: string | null;
  languages: string[];
  filePatterns: string[];
  minVersion: string | null;
  maxVersion: string | null;
}

const SEVERITY_COLORS: Record<string, string> = { critical: '#ef4444', major: '#f97316' };

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// Descriptions are markdown; previews show plain text.
const plain = (s: string) => s.replace(/[`*_#>]/g, '').replace(/\s+/g, ' ').trim();

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

const LANGUAGE_LABELS: Record<string, string> = {
  typescript: 'TypeScript', javascript: 'JavaScript', python: 'Python', xml: 'XML', css: 'CSS',
};

/**
 * "Where it applies" sentence, e.g. "Applies to JavaScript files from version 20.0 onward."
 * Port of describeApplicability in frontend/src/lib/checklistApplicability.ts; keep both in sync.
 */
export function describeApplicability(item: PreviewItem, nextRelease?: string): string {
  let text: string;
  if (item.scope === 'commit_message') text = 'Checked against the commit message';
  else if (item.scope === 'general') text = 'Applies to every change';
  else {
    const langs = item.languages.map((l) => LANGUAGE_LABELS[l] ?? l);
    const base = langs.length ? `${langs.join(', ')} files` : 'any changed file';
    const target = `${base}${item.filePatterns.length ? ` matching ${item.filePatterns.join(', ')}` : ''}`;
    text = item.scope === 'comment' ? `Checked against comments in ${target}` : `Applies to ${target}`;
  }
  const label = (v: string) => (v === nextRelease ? `master (${v})` : v);
  const min = item.minVersion && label(item.minVersion);
  const max = item.maxVersion && label(item.maxVersion);
  const versions = min && max
    ? min === max ? ` on version ${min}` : ` from version ${min} to ${max}`
    : min ? ` from version ${min} onward` : max ? ` up to version ${max}` : '';
  // Without versions, the frontend words the always-on scopes as "Always ...".
  if (!versions && (item.scope === 'commit_message' || item.scope === 'general')) text = `Always ${text[0].toLowerCase()}${text.slice(1)}`;
  return `${text}${versions}.`;
}

export function renderShareHtml(item: PreviewItem, frontendUrl: string, nextRelease?: string): string {
  const base = frontendUrl.replace(/\/+$/, '');
  const pageUrl = escapeHtml(`${base}/review-checklists/${encodeURIComponent(item.id)}`);
  const imageUrl = escapeHtml(`${base}/og/review-checklists/${encodeURIComponent(item.id)}`);
  const title = escapeHtml(clip(plain(item.description), 100));
  const meta = [item.severity.toUpperCase(), item.category].filter(Boolean).join(' · ');
  const description = escapeHtml(`${meta} · ${describeApplicability(item, nextRelease)}\n\n${clip(plain(item.description), 300)}`);
  return `<!doctype html>
<html lang="en"><head>
<meta charset="UTF-8" />
<title>${title} · Reviewdoo</title>
<meta name="description" content="${description}" />
<meta property="og:type" content="article" />
<meta property="og:site_name" content="Reviewdoo" />
<meta property="og:title" content="${title}" />
<meta property="og:description" content="${description}" />
<meta property="og:url" content="${pageUrl}" />
<meta property="og:image" content="${imageUrl}" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="theme-color" content="${SEVERITY_COLORS[item.severity] ?? '#6366f1'}" />
<meta http-equiv="refresh" content="0; url=${pageUrl}" />
</head><body><a href="${pageUrl}">${title}</a></body></html>`;
}

// Satori takes React-like element objects; plain objects avoid needing JSX here.
const el = (type: string, style: Record<string, unknown>, children?: unknown, props: Record<string, unknown> = {}) =>
  ({ type, props: { style, children, ...props } });

const BG = '#0f1117';
const TEXT = '#e5e7eb';
const DIM = '#9ca3af';
const CODE_BG = '#1f2937';
const WIDTH = 1200;
const HEIGHT = 630;
const PAD_X = 64;
// Space left for the description once the header, footer, padding and top bar are placed.
const BODY_HEIGHT = 370;
// Below 28px the card is unreadable at chat thumbnail size; longer text is faded out instead.
const FONT_SIZES = [46, 40, 34, 30, 28];

// @vercel/og only bundles regular Noto Sans; markdown needs bold, italic and mono too.
const FONT_DIR = resolve(__dirname, '../../assets/fonts');
const FONT_FILES = [
  ['NotoSans-Regular.ttf', 'Noto Sans', 400, 'normal'],
  ['NotoSans-Bold.ttf', 'Noto Sans', 700, 'normal'],
  ['NotoSans-Italic.ttf', 'Noto Sans', 400, 'italic'],
  ['NotoSansMono-Regular.ttf', 'Noto Sans Mono', 400, 'normal'],
] as const;
let fontsPromise: Promise<unknown[]> | undefined;
const loadFonts = () => (fontsPromise ??= Promise.all(
  FONT_FILES.map(async ([file, name, weight, style]) => ({ name, weight, style, data: await readFile(resolve(FONT_DIR, file)) })),
).catch((err) => { fontsPromise = undefined; throw err; }));

// lucide BadgeHelp, the icon the detail page shows next to "Where it applies?".
const APPLIES_ICON = `data:image/svg+xml;base64,${Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${DIM}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" x2="12.01" y1="17" y2="17"/></svg>`,
).toString('base64')}`;

interface Run { text: string; bold?: boolean; italic?: boolean; code?: boolean; link?: boolean; strike?: boolean; br?: boolean }
type Marks = Omit<Run, 'text' | 'br'>;

/** Flattens marked's inline tokens into styled text runs. */
function inlineRuns(tokens: Token[] = [], marks: Marks = {}): Run[] {
  return tokens.flatMap((t): Run[] => {
    const g = t as Tokens.Generic;
    switch (t.type) {
      case 'strong': return inlineRuns(g.tokens, { ...marks, bold: true });
      case 'em': return inlineRuns(g.tokens, { ...marks, italic: true });
      case 'del': return inlineRuns(g.tokens, { ...marks, strike: true });
      case 'link': return inlineRuns(g.tokens, { ...marks, link: true });
      case 'codespan': return [{ ...marks, code: true, text: g.text }];
      case 'br': return [{ text: '', br: true }];
      default: return g.tokens?.length ? inlineRuns(g.tokens, marks) : [{ ...marks, text: g.text ?? g.raw }];
    }
  });
}

/**
 * Satori cannot wrap text across differently styled spans, so each line becomes a
 * wrapping flex row of words. Pieces with no whitespace between them (e.g. "`x()`;")
 * stay glued in one group.
 */
function inlineLines(runs: Run[], fs: number) {
  const lines: Run[][] = [[]];
  for (const r of runs) r.br ? lines.push([]) : lines.at(-1)!.push(r);
  return lines.map((line) => {
    const groups: unknown[][] = [[]];
    for (const r of line) {
      const style = {
        ...(r.bold && { fontWeight: 700 }),
        ...(r.italic && { fontStyle: 'italic' }),
        ...(r.link && { color: '#818cf8' }),
        ...(r.strike && { textDecoration: 'line-through' }),
        ...(r.code && { fontFamily: 'Noto Sans Mono', fontSize: fs * 0.85, background: CODE_BG, borderRadius: 6, padding: '0 6px', whiteSpace: 'pre' }),
      };
      // Inline code stays one box; plain text breaks into words.
      for (const part of r.code ? [r.text] : r.text.split(/(\s+)/)) {
        if (/^\s+$/.test(part)) { if (groups.at(-1)!.length) groups.push([]); }
        else if (part) groups.at(-1)!.push(el('span', style, part));
      }
    }
    return el('div', { display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: fs * 0.28 },
      groups.filter((g) => g.length).map((g) => el('div', { display: 'flex', alignItems: 'center' }, g)));
  });
}

const column = (gap: number, extra: Record<string, unknown> = {}) => ({ display: 'flex', flexDirection: 'column', gap, ...extra });

function markdownBlocks(tokens: Token[], fs: number): unknown[] {
  return tokens.flatMap((t) => {
    const g = t as Tokens.Generic;
    switch (t.type) {
      case 'space':
      case 'hr':
        return [];
      case 'heading':
        return [el('div', column(0, { fontWeight: 700, fontSize: fs * 1.1 }), inlineLines(inlineRuns(g.tokens), fs * 1.1))];
      case 'code':
        return [el('div', column(0, { background: CODE_BG, borderRadius: 10, padding: '12px 18px', fontFamily: 'Noto Sans Mono', fontSize: fs * 0.75 }),
          (g.text as string).split('\n').map((l) => el('div', { display: 'flex', whiteSpace: 'pre' }, l || ' ')))];
      case 'list':
        return [el('div', column(fs * 0.25), (g.items as Tokens.ListItem[]).map((item, i) => el('div', { display: 'flex', gap: fs * 0.4 }, [
          el('div', { display: 'flex', color: DIM }, g.ordered ? `${(Number(g.start) || 1) + i}.` : '•'),
          el('div', column(fs * 0.25, { flex: 1 }), markdownBlocks(item.tokens, fs)),
        ])))];
      case 'blockquote':
        return [el('div', column(fs * 0.3, { borderLeft: '4px solid #374151', paddingLeft: 16, color: DIM }), markdownBlocks(g.tokens ?? [], fs))];
      default: // paragraph, text, and anything unsupported (tables, html) as its text
        return [el('div', column(0), inlineLines(g.tokens?.length ? inlineRuns(g.tokens) : [{ text: g.text ?? g.raw }], fs))];
    }
  });
}

/** Rough rendered height of the markdown at font size fs, from its source lines. */
function estimateHeight(markdown: string, fs: number): number {
  const width = WIDTH - 2 * PAD_X;
  let inFence = false;
  let lines = 0;
  for (const line of markdown.split('\n')) {
    if (line.trimStart().startsWith('```')) { inFence = !inFence; lines += 0.5; continue; }
    if (!line.trim()) lines += 0.5;
    else if (inFence) lines += 0.75; // code is drawn at 0.75 size and does not wrap
    else lines += Math.ceil((line.length * 0.55 * fs) / width);
  }
  return lines * fs * 1.35;
}

export async function renderShareImage(item: PreviewItem, nextRelease?: string): Promise<Buffer> {
  // @vercel/og and marked are ESM-only; this backend compiles to CommonJS.
  const [{ ImageResponse }, { lexer }, fonts] = await Promise.all([import('@vercel/og'), import('marked'), loadFonts()]);
  const color = SEVERITY_COLORS[item.severity] ?? '#6366f1';
  const description = item.description.trim();
  const fs = FONT_SIZES.find((size) => estimateHeight(description, size) <= BODY_HEIGHT) ?? FONT_SIZES.at(-1)!;
  // Too long even at the smallest size: top-align and fade out the cut-off text.
  const overflows = estimateHeight(description, fs) > BODY_HEIGHT * 0.9;

  const tree = el('div', {
    width: '100%', height: '100%', display: 'flex', flexDirection: 'column', gap: 28,
    padding: `40px ${PAD_X}px 44px`, background: BG, color: TEXT, borderTop: `12px solid ${color}`, fontFamily: 'Noto Sans',
  }, [
    el('div', { display: 'flex', alignItems: 'center', justifyContent: 'space-between' }, [
      el('div', { display: 'flex', alignItems: 'center', gap: 18, fontSize: 30 }, [
        el('span', { color: '#fff' }, 'Reviewdoo'),
        el('span', { color: '#4b5563' }, '|'),
        el('span', { color: DIM }, 'Review Checklist'),
      ]),
      el('div', {
        display: 'flex', padding: '6px 20px', borderRadius: 999, background: color, color: '#fff', fontSize: 26, fontWeight: 700,
      }, item.severity.toUpperCase()),
    ]),
    el('div', {
      display: 'flex', flexDirection: 'column', flexGrow: 1, flexBasis: 0, overflow: 'hidden', position: 'relative',
      justifyContent: overflows ? 'flex-start' : 'center', gap: fs * 0.5, fontSize: fs, lineHeight: 1.35,
    }, [
      ...markdownBlocks(lexer(description, { gfm: true, breaks: true }), fs),
      overflows && el('div', {
        position: 'absolute', left: 0, right: 0, bottom: 0, height: 140,
        backgroundImage: `linear-gradient(to bottom, rgba(15, 17, 23, 0), ${BG})`,
      }),
    ].filter(Boolean)),
    el('div', { display: 'flex', alignItems: 'center', gap: 14, fontSize: 24, color: DIM }, [
      el('img', { width: 30, height: 30, flexShrink: 0 }, undefined, { src: APPLIES_ICON, width: 30, height: 30 }),
      // Long file-pattern lists wrap to a second line rather than being cut.
      el('span', { flex: 1 }, clip(describeApplicability(item, nextRelease), 160)),
    ]),
  ]);

  return Buffer.from(await new ImageResponse(tree as never, { width: WIDTH, height: HEIGHT, fonts: fonts as never }).arrayBuffer());
}
