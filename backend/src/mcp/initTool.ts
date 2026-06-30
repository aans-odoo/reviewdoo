import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/**
 * Input schema for the `init` MCP tool. It takes no parameters — it's the
 * single entry point a developer triggers (e.g. `@reviewdoo init`) to start a
 * pre-submit self-check.
 */
export const InitInputSchema = z.object({});

/**
 * The workflow instructions returned by `init`.
 *
 * This is the heart of the simplified UX: instead of the developer manually
 * choosing a prompt type in the Reviewdoo web app, copying the generated
 * prompt, and pasting it into their IDE, they trigger one tool and the IDE
 * agent is handed the entire workflow. The text deliberately:
 *
 *   - instructs the agent to ask the developer for the review scope using an
 *     interactive selection (the agent maps this to whatever picker its host
 *     IDE provides),
 *   - gives the exact git command for each scope so the agent can produce the
 *     diff and the list of changed files without guessing,
 *   - chains the existing guideline tools and the new checklist tool, and
 *   - frames the whole thing as a self-check the developer runs *before*
 *     opening a PR — not an authoritative AI review.
 *
 * Kept as a module constant so it's deterministic and trivially testable.
 */
const INIT_WORKFLOW = `# Reviewdoo pre-submit self-check

You are helping a developer check their own changes against the team's coding
guidelines and review checklists **before** they open a pull request. This is a
self-check to catch issues the team has flagged before — it is not an
authoritative AI code review, and it does not replace human review. Be concise
and practical.

Work through the steps in order. Do not skip the scope question in step 1.

## 1. Ask the developer what to check
Present an **interactive selection** (use your IDE's picker/options UI) asking
which changes to review. Offer these options:

1. **Latest commit** — the most recent commit (\`HEAD\`).
2. **A specific commit** — ask for the commit SHA.
3. **A range of commits** — ask for the base (e.g. commits since \`main\`, or a
   \`<base>..<head>\` range).
4. **Uncommitted changes** — staged and unstaged working-tree changes.
5. **Changes vs a base branch** — everything that would land in the PR (ask for
   the base branch, default \`main\`).

Wait for the developer's choice before continuing.

## 2. Collect the diff and the list of changed files
Based on the choice, run the matching git command:

- Latest commit: \`git show HEAD\`
- Specific commit \`<sha>\`: \`git show <sha>\`
- Range / since base \`<base>\`: \`git diff <base>...HEAD\`
- Uncommitted changes: \`git diff HEAD\` (add \`git diff --staged\` for staged-only)
- Vs base branch \`<base>\`: \`git diff <base>...HEAD\`

Also capture the changed file paths (e.g. \`git diff --name-only <range>\`). You
need this exact list of paths for step 4.

## 3. Fetch the relevant guidelines
1. Call \`list_guideline_tags\` (no arguments) to see the available tags.
2. Map the changed files to tag names (by extension and project area). Always
   include a \`general\` tag if it exists. Skip tags that don't exist; never
   invent tag names.
3. Call \`get_guidelines_by_tags\` with \`{ "tags": [<chosen tag names>] }\`.

## 4. Fetch the relevant checklists
Call \`get_review_checklists\` with the changed file paths from step 2:
\`{ "files": [<changed file paths>] }\`. This returns only the checklist items
that apply to those files — verify each against the diff.

## 5. Report findings
Check the diff against both the guidelines and the checklists. Group findings by
severity (critical → major → minor → suggestion). For each finding include:

- The file and line range (or "commit message" for message-level findings).
- The specific guideline or checklist item it relates to (quote it).
- A concrete suggested fix.

If nothing applies or there are no issues, say so plainly so the developer knows
they're clear to submit.`;

/**
 * Builds the handler for the `init` MCP tool. The handler is pure: it always
 * returns the same workflow instructions, so there is no error path to guard.
 */
export function makeInitHandler() {
  return async (): Promise<CallToolResult> => {
    return {
      content: [{ type: 'text', text: INIT_WORKFLOW }],
    };
  };
}
