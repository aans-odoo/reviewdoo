import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { GuidelinesByTagsResult } from '../services/tagGuidelineService.js';
import { formatGuidelinesAsMarkdown } from './formatGuidelines.js';

/**
 * Input schema for the `get_guidelines_by_tags` MCP tool.
 *
 * Accepts a non-empty array of tag names (each trimmed and bounded in
 * length). The size limits exist to keep request payloads sane; the SDK
 * surfaces validation failures back to the caller before our handler runs.
 */
export const GetByTagsInputSchema = z.object({
  tags: z
    .array(
      z
        .string()
        .trim()
        .min(1, 'tag name cannot be empty')
        .max(200, 'tag name too long')
    )
    .min(1, 'at least one tag is required')
    .max(100, 'too many tags'),
});

/**
 * Dependencies injected into the `get_guidelines_by_tags` handler. Keeping
 * the data fetch behind an interface lets the handler be unit-tested without
 * a live database.
 */
export interface GetByTagsDeps {
  /**
   * Returns the guidelines associated with the given tag names along with any
   * tag names that did not match an existing tag.
   */
  findGuidelinesByTagNames: (tags: string[]) => Promise<GuidelinesByTagsResult>;
  /** Optional logger used to record unexpected errors server-side. */
  logger?: { error: (msg: string, err?: unknown) => void };
}

/**
 * Builds the handler for the `get_guidelines_by_tags` MCP tool.
 *
 * On success the handler returns a single text-content block containing a
 * deterministic markdown rendering of the matched guidelines (grouped by
 * severity) plus a footer listing any unrecognized tags. Any thrown error is
 * logged via `deps.logger?.error` and converted into an `isError: true` tool
 * result with a generic message — detailed error info stays server-side and
 * is not leaked to the MCP client.
 */
export function makeGetByTagsHandler(deps: GetByTagsDeps) {
  return async (
    args: z.infer<typeof GetByTagsInputSchema>
  ): Promise<CallToolResult> => {
    try {
      const result = await deps.findGuidelinesByTagNames(args.tags);
      return {
        content: [
          {
            type: 'text',
            text: formatGuidelinesAsMarkdown(
              result.guidelines,
              result.unrecognizedTags
            ),
          },
        ],
      };
    } catch (err) {
      deps.logger?.error('get_guidelines_by_tags failed', err);
      return {
        content: [
          { type: 'text', text: 'Internal error fetching guidelines.' },
        ],
        isError: true,
      };
    }
  };
}
