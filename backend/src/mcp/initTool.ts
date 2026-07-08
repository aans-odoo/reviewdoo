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
 *     opening a PR — not an authoritative AI review, and
 *   - constrains the reporting step with strict anti-hallucination rules so the
 *     agent only surfaces confirmed, actionable violations on changed lines
 *     instead of waffling, self-contradicting, or listing rules that passed.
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

## 1. Ask the developer what to check (two-step)

### Step 1a — Review scope
Present an **interactive selection** (use your IDE's picker/options UI) asking
which changes to review. Offer these options:

1. **Latest commit** — the most recent commit (\`HEAD\`).
2. **A specific commit** — ask for the commit SHA.
3. **A range of commits** — ask for the base (e.g. commits since \`main\`, or a
   \`<base>..<head>\` range).
4. **Uncommitted changes** — staged and unstaged working-tree changes.
5. **Changes vs a base branch** — everything that would land in the PR (ask for
   the base branch, default \`main\`).

Wait for the developer's response before continuing to step 1b.

### Step 1b — Which repository/repositories
The workspace is a multi-repo structure (e.g. community, enterprise,
design-theme, upgrade, etc.). After the developer answers step 1a, ask them
**which repository (or repositories)** the review should target. Present the
question clearly, for example:

> Which repo(s) should I check? (e.g. community, enterprise, design-theme,
> upgrade — you can pick one or several)

Wait for the developer's response before continuing. Then run git commands
**only inside the selected repo folder(s)**. Do not guess or default to a repo
the developer did not choose.

## 2. Collect the diff and the list of changed files
Run the matching git command **inside each repository folder the developer
selected in step 1b**. Use the \`cwd\` parameter (or \`cd\` into the repo) so the
commands execute in the correct repo root. If multiple repos were selected,
collect diffs from each one separately.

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

## 5. Review the diff against the rules
Before writing anything, evaluate the diff against every guideline and checklist
item you fetched. Follow these rules strictly to keep the output clean and
trustworthy:

**Only report confirmed violations.**
- Report an item only if you can point to the exact added/changed line that
  breaks a specific rule. If you are not certain it is a violation, do not report
  it. There is no "borderline", "possibly", or "worth noting" category; when in
  doubt, leave it out.
- Never list something that passes. Do not write a checkmark, "this is fine",
  "this actually passes", or explain why a rule was not violated. The report
  contains violations only.
- Do not contradict yourself. If your analysis of an item concludes it passes,
  it must not appear in the report at all.

**Only judge what you can verify.**
- Only evaluate lines that are added or modified in the diff. Never flag
  pre-existing or unchanged code, even if it violates a rule.
- Do not eyeball things you cannot measure reliably. For length rules (e.g. max
  line length, commit-title length), actually count the characters or run a
  command before claiming a violation. If you cannot verify it precisely, do not
  report it.
- Do not speculate about intent, runtime behavior, or files you did not read.

**Every finding must be actionable.**
- Each finding maps to exactly one specific guideline or checklist item.
- Do not invent rules that were not in the fetched guidelines or checklists.
- Skip vague "consider whether..." notes unless a checklist item explicitly
  calls for that judgment.

## 6. Report findings
Output only the confirmed violations from step 5, grouped by severity
(critical, then major, minor, suggestion). Omit any severity group that has no
findings. For each finding include:

- The file and exact line number/range (or "commit message" for message-level
  findings).
- The specific guideline or checklist item it violates, quoted verbatim.
- A concrete suggested fix (show the corrected code/text where practical).

Do not include a per-item pass/fail walkthrough, a character-count play-by-play,
or reasoning about rules that were satisfied. Keep it to the violations plus a
one-line summary of what to fix.

If there are no confirmed violations, say so in one sentence: the developer is
clear to submit. Do not pad the response with rules that passed.`;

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
