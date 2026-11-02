import { getReleaseCatalog } from '../services/odooReleaseService.js';
import { validateVersionRange } from '../utils/checklistVersions.js';
import { z } from 'zod';
import { versionFromBranch } from '../utils/checklistVersions.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { MatchedChecklist } from './checklistMatcher.js';
import { formatChecklistsAsMarkdown } from './formatChecklists.js';

/**
 * Input schema for the `get_review_checklists` MCP tool.
 *
 * `files` is the list of paths touched by the diff under review — the tool
 * uses these to return only the checklists that apply. `languages` is an
 * optional hint for cases where the language can't be inferred from the file
 * extension alone. The size limits keep request payloads sane; the SDK
 * surfaces validation failures before the handler runs.
 */
export const GetChecklistsInputSchema = z.object({
  files: z
    .array(
      z
        .string()
        .trim()
        .min(1, 'file path cannot be empty')
        .max(1024, 'file path too long')
    )
    .min(1, 'at least one changed file is required')
    .max(2000, 'too many files'),
  version: z.string().trim().min(1).max(255)
    .refine(value => versionFromBranch(value) !== undefined, "Choose a numbered major release, a saas-prefixed minor release, master, or a feature branch starting with one")
    .transform(value => versionFromBranch(value)!).optional().describe(
    "Odoo branch, e.g. 19.0, saas-19.1 or master. Feature branches such as saas-19.1-fix-form-aans are also accepted. master resolves to the current next numbered release. Confirm the target with the developer first. Inclusive version ranges apply to every scope. Omit only if unknown; then all matching rules are returned and version restrictions must be verified before reporting."
  ),
  languages: z
    .array(z.string().trim().min(1).max(100))
    .max(50)
    .optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe(
      'Maximum number of checklist items to return (default 50). The most diff-specific, highest-severity items are kept; the rest are summarised as omitted.'
    ),
});

/**
 * Default cap on returned checklist items. The matcher can surface every
 * checklist that applies to the changed files; for a broad diff that can be
 * a lot, so we return the most relevant ones (ranked by specificity then
 * severity) and tell the caller how many were omitted. Keeps the IDE's
 * context window focused without silently dropping high-value items.
 */
export const DEFAULT_CHECKLIST_LIMIT = 50;

/**
 * Dependencies injected into the `get_review_checklists` handler. Keeping the
 * data fetch behind an interface lets the handler be unit-tested without a
 * live database.
 */
export interface GetChecklistsDeps {
  /** Returns the checklists relevant to the given changed files. */
  findChecklistsForFiles: (
    files: string[],
    languages?: string[],
    version?: string
  ) => Promise<MatchedChecklist[]>;
  /** Base URL of the Reviewdoo frontend, used to build links to checklist detail pages. */
  frontendUrl?: string;
  /** Optional logger used to record unexpected errors server-side. */
  logger?: { error: (msg: string, err?: unknown) => void };
}

/**
 * Builds the handler for the `get_review_checklists` MCP tool.
 *
 * On success the handler returns a single text-content block containing a
 * deterministic markdown rendering of the checklists that apply to the changed
 * files (grouped by severity). Any thrown error is logged via
 * `deps.logger?.error` and converted into an `isError: true` tool result with a
 * generic message — detailed error info stays server-side and is not leaked to
 * the MCP client.
 */
export function makeGetChecklistsHandler(deps: GetChecklistsDeps) {
  return async (
    args: z.infer<typeof GetChecklistsInputSchema>
  ): Promise<CallToolResult> => {
    try {
      const version = args.version === 'master' ? (await getReleaseCatalog()).nextRelease : args.version;
      const error = validateVersionRange({ minVersion: version });
      if (error) return { isError: true, content: [{ type: 'text', text: error }] };
      const matched = await deps.findChecklistsForFiles(
        args.files,
        args.languages,
        version
      );
      return {
        content: [
          {
            type: 'text',
            text: formatChecklistsAsMarkdown(
              matched,
              args.files,
              args.limit ?? DEFAULT_CHECKLIST_LIMIT,
              deps.frontendUrl
            ),
          },
        ],
      };
    } catch (err) {
      deps.logger?.error('get_review_checklists failed', err);
      return {
        content: [
          { type: 'text', text: 'Internal error fetching review checklists.' },
        ],
        isError: true,
      };
    }
  };
}
