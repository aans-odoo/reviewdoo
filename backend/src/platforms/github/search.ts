/**
 * GitHub Search API integration - list pull requests opened by a given
 * username.
 *
 * The Historical_Fetcher (and the Polling_Fetcher, once wired up) drive their
 * per-author work off this search rather than a per-repo crawl: GitHub's
 * `/search/issues?q=author:X+type:pr` returns *every* PR the user has opened
 * across every repository the credential can read in one indexed query, so we
 * don't have to enumerate repositories ourselves.
 *
 * Pagination is page-number based here (not opaque cursor based) because the
 * Search endpoint exposes `page` / `per_page` query params rather than
 * `since` / `until`. We treat the `nextCursor` returned to callers as a stable
 * decimal string, so the rest of the pipeline can stay platform-agnostic.
 */

import { getConfig } from '../../config/index.js';
import type {
  AdapterRequestContext,
  PRSearchPage,
  PullRequestRef,
  SearchPullRequestsOptions,
} from '../types.js';
import { request } from './client.js';

/**
 * Subset of the GitHub Search API result item we actually consume. The full
 * payload is much larger; narrowing here keeps the type surface honest about
 * which fields the adapter is allowed to depend on.
 */
interface GitHubSearchItem {
  number: number;
  html_url: string;
  /** e.g. `https://api.github.com/repos/octocat/hello-world` */
  repository_url: string;
  user: {
    login: string;
    type: string;
  } | null;
}

interface GitHubSearchResponse {
  total_count: number;
  incomplete_results: boolean;
  items: GitHubSearchItem[];
}

/**
 * `GET /search/issues?q=author:{username}+type:pr` - paginated.
 *
 * - Cursor encoding: a decimal page number string. Undefined / empty cursor
 *   means start from page 1. Malformed cursors clamp to page 1 rather than
 *   throwing, so a corrupted `IngestionLog.cursor` doesn't permanently wedge an
 *   author.
 * - Per-page size comes from `INGESTION_HISTORICAL_PAGE_SIZE`.
 * - `nextCursor` is set by trusting the upstream `Link: rel="next"` header
 *   (parsed by the underlying `request()` helper). We prefer that over guessing
 *   from `items.length === pageSize` because GitHub's Search API stops
 *   paginating at 1000 results regardless of `total_count`, and the `Link`
 *   header reflects that cap correctly.
 * - Allowed-scope filtering is applied client-side: when `ctx.allowedScopes` is
 *   non-empty, items whose `owner/repo` (case insensitive) isn't in the set are
 *   dropped before we hand the page back.
 *   GitHub's `q=` syntax doesn't support an "in this list of repos" filter so a
 *   client-side pass is the simplest correct thing.
 */
export async function searchPullRequestsByAuthor(
  ctx: AdapterRequestContext,
  username: string,
  cursor?: string,
  opts?: SearchPullRequestsOptions,
): Promise<PRSearchPage> {
  const page = decodeCursor(cursor);
  const pageSize = getConfig().ingestion.historicalPageSize;

  // Build the q value with literal spaces; encodeURIComponent will turn them
  // into %20, which the GitHub Search API treats identically to '+'.
  const qParts = [`author:${username}`, 'type:pr'];
  if (opts?.updatedSince) {
    qParts.push(`updated:>=${opts.updatedSince.toISOString()}`);
  }
  const q = qParts.join(' ');

  const url = `/search/issues?q=${encodeURIComponent(q)}&per_page=${pageSize}&page=${page}`;

  const response = await request<GitHubSearchResponse>(ctx, 'GET', url);

  const allowedScopes = normalizeAllowedScopes(ctx.allowedScopes);

  const pullRequests: PullRequestRef[] = [];
  for (const item of response.data?.items ?? []) {
    const ownerRepo = parseOwnerRepo(item.repository_url);
    if (!ownerRepo) continue;

    if (allowedScopes && !allowedScopes.has(`${ownerRepo.owner}/${ownerRepo.repo}`.toLowerCase())) {
      continue;
    }

    pullRequests.push({
      owner: ownerRepo.owner,
      repo: ownerRepo.repo,
      number: item.number,
      // Search items always include the author of the PR; fall back to the
      // requested username if GitHub ever omits `user` (deleted account).
      prAuthorUsername: item.user?.login ?? username,
      prUrl: item.html_url,
    });
  }

  // Trust the upstream pagination signal over a length-based heuristic.
  const nextCursor = response.nextLink ? String(page + 1) : undefined;

  return { pullRequests, nextCursor };
}

function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 1;
  const parsed = parseInt(cursor, 10);
  return Math.max(1, Number.isFinite(parsed) ? parsed : 1);
}

/**
 * Pulls `owner` and `repo` out of the `repository_url` field GitHub returns on
 * Search items, e.g. `https://api.github.com/repos/octocat/hello-world` →
 * `{ owner: 'octocat', repo: 'hello-world' }`. Returns null if the URL doesn't
 * have the trailing two segments we expect - defensive against the (rare) case
 * where GitHub returns an unfamiliar shape.
 */
function parseOwnerRepo(repositoryUrl: string): { owner: string; repo: string } | null {
  if (!repositoryUrl) return null;
  // Strip query/hash if present, then split on '/'.
  const cleaned = repositoryUrl.split('?')[0]?.split('#')[0] ?? '';
  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length < 2) return null;

  const repo = segments[segments.length - 1];
  const owner = segments[segments.length - 2];
  if (!owner || !repo) return null;

  return { owner, repo };
}

/**
 * Returns a lowercase Set of `owner/repo` strings, or `null` when the scope
 * list is empty (meaning "all repos accessible to the credential"). Using a Set
 * keeps the per-item check O(1) regardless of how many scopes are configured.
 */
function normalizeAllowedScopes(allowedScopes: string[]): Set<string> | null {
  if (!allowedScopes || allowedScopes.length === 0) return null;
  return new Set(
    allowedScopes
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0),
  );
}
