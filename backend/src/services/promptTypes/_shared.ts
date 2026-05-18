/**
 * Shared markdown fragments used by every prompt type.
 *
 * The MCP-driven "discover tags → pick tags → fetch guidelines" workflow is
 * identical across review scenarios (single commit, PR, working tree, ...),
 * so it lives here. Per-type prompts compose this block with their own
 * review-type-specific intro (how to obtain the diff) and outro (how to
 * report findings).
 */

/**
 * Build the three numbered sections that walk the IDE through fetching
 * guidelines via MCP. Sections are numbered starting at `startStep`,
 * letting each prompt type slot them in after its own intro steps.
 *
 * Returns markdown with no leading or trailing blank line so callers can
 * concatenate freely.
 */
export function buildGuidelineFetchInstructions(startStep: number): string {
  const s1 = startStep;
  const s2 = startStep + 1;
  const s3 = startStep + 2;

  return `## ${s1}. Discover available guideline tags
Call the MCP tool \`list_guideline_tags\` (no arguments). It returns every tag this team has, with a count per tag.

## ${s2}. Pick relevant tags
Look at the changed files. Map file extensions and project areas to tag names from the list returned in the previous step. Heuristics:
- \`.js\`, \`.jsx\`, \`.ts\`, \`.tsx\` → \`javascript\` if it exists
- \`.css\`, \`.scss\` → \`css\` if it exists
- \`.py\` → \`python\` if it exists
- \`.html\`, \`.xml\` → \`html\` or \`xml\` if present
- Always include \`general\` if it exists — it covers cross-cutting guidance.
- If tags like \`commit-message\` exist, include them so the commit message is reviewed too.
- Skip tags that don't exist. Do not invent tag names.

## ${s3}. Fetch the guidelines
Call \`get_guidelines_by_tags\` with \`{ "tags": [<your chosen tag names>] }\`.`;
}

/** Number of sections {@link buildGuidelineFetchInstructions} emits. */
export const GUIDELINE_FETCH_STEP_COUNT = 3;
