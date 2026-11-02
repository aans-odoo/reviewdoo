import { getReleaseCatalog } from './odooReleaseService.js';

import { BRANCH_CONFIRMATION } from '../prompts/defaultInitPrompt.js';
export { BRANCH_CONFIRMATION } from '../prompts/defaultInitPrompt.js';

export const PROMPT_TOKENS = [
  { token: '{{active_versions}}', description: 'Active targets, including master and its next release' },
  { token: '{{next_release}}', description: 'Stable release currently represented by master' },
  { token: '{{repositories}}', description: 'Repository names from Runbot' },
  { token: '{{minor_release_count}}', description: 'Configured SaaS minor release count' },
  { token: '{{branch_confirmation}}', description: 'Required branch detection, confirmation and mismatch workflow' },
  { token: '{{fetched_at}}', description: 'Runbot metadata retrieval time (UTC)' },
];
export async function renderInitPrompt(template: string, force = false) {
  const knownTokens = new Set(PROMPT_TOKENS.map(({ token }) => token));
  const matches = [...template.matchAll(/\{\{([a-z_]+)\}\}/g)].filter(match => knownTokens.has(match[0]));
  // Plain custom prompts need neither network access nor additional instructions.
  if (!matches.length) return { text: template, parts: [{ text: template }] };
  const catalog = await getReleaseCatalog(force);
  const values: Record<string, string> = {
    active_versions: [`master (${catalog.nextRelease})`, ...catalog.versions.slice().reverse()].join(', '),
    next_release: catalog.nextRelease,
    repositories: catalog.repositories.join(', '),
    minor_release_count: String(catalog.minorReleaseCount),
    fetched_at: catalog.fetchedAt,
  };
  values.branch_confirmation = BRANCH_CONFIRMATION.replace(/\{\{([a-z_]+)\}\}/g, (token, key) => values[key] ?? token);
  const parts: Array<{ text: string; token?: string }> = [];
  let cursor = 0;
  for (const match of matches) {
    const index = match.index!;
    if (index > cursor) parts.push({ text: template.slice(cursor, index) });
    parts.push({ text: values[match[1]], token: match[0] });
    cursor = index + match[0].length;
  }
  if (cursor < template.length) parts.push({ text: template.slice(cursor) });
  return { text: parts.map(part => part.text).join(''), parts, catalog };
}
