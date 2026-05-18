import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { TagWithCount } from '../services/tagGuidelineService.js';
import { formatTagListAsMarkdown } from './formatGuidelines.js';

/**
 * Input schema for the `list_guideline_tags` MCP tool.
 *
 * The tool takes no input parameters — it returns every tag in the system
 * with a count of guidelines per tag.
 */
export const ListTagsInputSchema = z.object({});

/**
 * Dependencies injected into the `list_guideline_tags` handler. Keeping the
 * data fetch behind an interface lets the handler be unit-tested without a
 * live database.
 */
export interface ListTagsDeps {
  /** Returns every tag in the system with a count of guidelines per tag. */
  listTags: () => Promise<TagWithCount[]>;
  /** Optional logger used to record unexpected errors server-side. */
  logger?: { error: (msg: string, err?: unknown) => void };
}

/**
 * Builds the handler for the `list_guideline_tags` MCP tool.
 *
 * On success the handler returns a single text-content block containing a
 * deterministic markdown rendering of the tag list. Any thrown error is
 * logged via `deps.logger?.error` and converted into an `isError: true`
 * tool result with a generic message — detailed error info stays
 * server-side and is not leaked to the MCP client.
 */
export function makeListTagsHandler(deps: ListTagsDeps) {
  return async (): Promise<CallToolResult> => {
    try {
      const tags = await deps.listTags();
      return {
        content: [
          { type: 'text', text: formatTagListAsMarkdown(tags) },
        ],
      };
    } catch (err) {
      deps.logger?.error('list_guideline_tags failed', err);
      return {
        content: [
          { type: 'text', text: 'Internal error listing guideline tags.' },
        ],
        isError: true,
      };
    }
  };
}
