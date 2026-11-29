import { compareVersions, ODOO_VERSION_PATTERN, setVersionMessageContext } from '../utils/checklistVersions.js';

export const RUNBOT_URL = 'https://runbot.odoo.com/runbot/json/last_batches_infos';
export function minorReleaseCount(): number {
  const count = Number(process.env.ODOO_MINOR_RELEASE_COUNT ?? 4);
  if (!Number.isInteger(count) || count < 1 || count > 999) throw new Error('ODOO_MINOR_RELEASE_COUNT must be an integer between 1 and 999');
  return count;
}
export function nextRelease(version: string, count = minorReleaseCount()): string {
  const [major, minor] = version.replace(/^saas-/, '').split('.').map(Number);
  return minor >= count ? `${major + 1}.0` : `saas-${major}.${minor + 1}`;
}
export function parseRunbot(data: unknown, count = minorReleaseCount()) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid Runbot response');
  const entries = Object.entries(data);
  const versions = entries.map(([key]) => key).filter(v => ODOO_VERSION_PATTERN.test(v)).sort(compareVersions);
  if (!versions.length) throw new Error('Runbot returned no numbered releases');
  const repositories = [...new Set(entries.flatMap(([, batch]) => {
    const commits = (batch as { commits?: unknown })?.commits;
    return Array.isArray(commits) ? commits.flatMap(c => typeof c?.repo === 'string' && /^[a-zA-Z0-9_.-]+$/.test(c.repo) ? [c.repo === 'odoo' ? 'community' : c.repo as string] : []) : [];
  }))].sort();
  return { versions, repositories, nextRelease: nextRelease(versions[versions.length - 1], count), minorReleaseCount: count };
}
export type ReleaseCatalog = ReturnType<typeof parseRunbot> & { fetchedAt: string };
// Releases change every few months, so refresh 4 times a day. Each server instance keeps its own copy.
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let cached: ReleaseCatalog | undefined;
let pending: Promise<ReleaseCatalog> | undefined;
export async function getReleaseCatalog(force = false): Promise<ReleaseCatalog> {
  if (!force && cached && Date.now() - Date.parse(cached.fetchedAt) < CACHE_TTL_MS) return cached;
  if (pending) return pending;
  pending = (async () => {
    const response = await fetch(RUNBOT_URL, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Runbot is unavailable');
    const result = { ...parseRunbot(await response.json()), fetchedAt: new Date().toISOString() };
    cached = result;
    setVersionMessageContext(result);
    return result;
  })();
  try { return await pending; } finally { pending = undefined; }
}
