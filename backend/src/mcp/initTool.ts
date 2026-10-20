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
 *   - chains the checklist tool, and
 *   - frames the whole thing as a self-check the developer runs *before*
 *     opening a PR — not an authoritative AI review, and
 *   - constrains the reporting step with strict anti-hallucination rules so the
 *     agent only surfaces confirmed, actionable violations on changed lines
 *     instead of waffling, self-contradicting, or listing rules that passed.
 *
 * Kept as a module constant so it's deterministic and trivially testable.
 * Exported as {@link DEFAULT_INIT_PROMPT} so it can be used both as the seed
 * value for the editable `AppSettings.initPrompt` field and as the fallback
 * when no custom prompt has been configured.
 */
const INIT_WORKFLOW = `# Reviewdoo pre-submit self-check

You are helping a developer check their own changes against the team's review
checklists **before** they open a pull request. This is a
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

**Important — commit message extraction:** \`git show\` and \`git log\` indent the
commit message body by 4 spaces. Do NOT use that indented output for line-length
measurements or commit-message rule checks. Instead, extract the raw unindented
commit message separately:
- Single commit: \`git log -1 --format=%B <sha>\`
- Range: \`git log --format=%B <base>...HEAD\`

Use this raw output (no leading whitespace added by git) when evaluating any
commit-message checklist item.

## Odoo branch version scoping
Before calling get_review_checklists, determine the Odoo branch version separately
for each selected repository and reviewed ref. Versions are strings: "18.0",
"19.0", "saas-19.1", "saas-19.2", "20.0", or "master" (unreleased development).
Never convert master to a guessed release number or drop a SaaS minor version.
Prefer the developer's explicit version, then an explicit PR target/base branch.
Otherwise inspect the reviewed branch with \`git branch --show-current\`.
Our feature branch convention is <version>-<branch-detail>-<empcode>:
- saas-19.1-fix-form-aans → saas-19.1
- 20.0-add-new-snippet-panj → 20.0
- master-new-builder-ptpu → master
Extract only a complete prefix at the START, followed by a hyphen or end of name:
\`^(master|[1-9][0-9]{0,2}\\.0|saas-[1-9][0-9]{0,2}\\.[1-9][0-9]{0,2})(?:-|$)\`.
Do not split at the first hyphen (saas itself contains one) or search for arbitrary
numbers inside a branch name. For historical commits inspect the selected ref;
never assume the current branch describes a detached or historical commit.
If the prefix is unrecognized, inspect the configured upstream with
\`git rev-parse --abbrev-ref --symbolic-full-name @{upstream}\`, removing only its
known remote prefix before checking it. Missing upstreams are normal.
If still unclear or evidence conflicts, ask using an interactive picker/input
for the base branch version (examples: 19.0, saas-19.1, master), allowing a custom
version and Unknown. Wait for the answer. Do not infer a branch from addon
manifests or release.py alone: those may not distinguish master from a release.
Pass the confirmed string, e.g. { "files": ["app.js"], "version": "saas-19.1" }.
Fetch separately for repos on different versions. If the developer chooses Unknown,
omit version; results include all ranges. Do not report a version-restricted
violation until its applicability is verified. This version step supersedes any
older numeric-version instructions in a saved workflow.

## 3. Fetch the relevant checklists
Call \`get_review_checklists\` with the changed file paths from step 2:
\`{ "files": [<changed file paths>], "version": "<confirmed branch version>" }\`. This returns only the checklist items
that apply to those files and version — verify each against the diff. Omit version only when unknown.

## 4. Review the diff against the rules
Before writing anything, evaluate the diff against every checklist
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
- Each finding maps to exactly one specific checklist item.
- Do not invent rules that were not in the fetched checklists.
- Skip vague "consider whether..." notes unless a checklist item explicitly
  calls for that judgment.

## 5. Report findings
Output only the confirmed violations from step 4, grouped by severity
(critical, then major, minor, suggestion). Omit any severity group that has no
findings. For each finding include:

- The file and exact line number/range (or "commit message" for message-level
  findings).
- The specific checklist item it violates, quoted verbatim.
- The link to the checklist item in Reviewdoo (provided as "View in Reviewdoo"
  in the fetched checklists). Include it so the developer can view the full rule
  and its references.
- A concrete suggested fix (show the corrected code/text where practical).

Do not include a per-item pass/fail walkthrough, a character-count play-by-play,
or reasoning about rules that were satisfied. Keep it to the violations plus a
one-line summary of what to fix.

If there are no confirmed violations, say so in one sentence: the developer is
clear to submit. Do not pad the response with rules that passed.`;

/**
 * The built-in workflow instructions. Used to seed the editable
 * `AppSettings.initPrompt` field and as the fallback when no custom prompt is
 * configured (or when loading the custom prompt fails).
 */
export const DEFAULT_INIT_PROMPT = INIT_WORKFLOW;

/**
 * Builds the handler for the `init` MCP tool.
 *
 * The prompt text is now admin-editable at runtime, so the handler resolves it
 * lazily via the injected {@link loadPrompt} loader on every call. This keeps
 * the tool live — an admin editing the prompt in the web app is reflected on
 * the next `init` invocation without a restart or code change. The loader is
 * expected to fall back to {@link DEFAULT_INIT_PROMPT} on any error, but the
 * handler guards against a falsy result as a final safety net.
 */
export function makeInitHandler(
  loadPrompt: () => Promise<string> = async () => INIT_WORKFLOW,
) {
  return async (): Promise<CallToolResult> => {
    let text = INIT_WORKFLOW;
    try {
      const loaded = await loadPrompt();
      if (loaded && loaded.trim()) {
        text = loaded;
      }
    } catch {
      // Fall back to the built-in workflow if loading fails.
    }
    return {
      content: [{ type: 'text', text }],
    };
  };
}
