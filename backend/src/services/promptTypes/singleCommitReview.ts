import { z } from 'zod';
import type { PromptFieldDescriptor, PromptType } from '../promptService.js';
import {
  GUIDELINE_FETCH_STEP_COUNT,
  buildGuidelineFetchInstructions,
} from './_shared.js';

/**
 * Zod schema validating the user-supplied input for the single-commit-review
 * prompt type. `commitSha` is optional; when omitted the prompt falls back to
 * reviewing `HEAD`.
 */
export const SingleCommitReviewInputSchema = z.object({
  commitSha: z.string().trim().min(1).max(200).optional(),
});

/** Inferred input type matching {@link SingleCommitReviewInputSchema}. */
export type SingleCommitReviewInput = z.infer<typeof SingleCommitReviewInputSchema>;

/**
 * Build the markdown prompt body for the single-commit-review prompt type.
 *
 * The function substitutes the literal SHA when supplied, otherwise `HEAD`.
 * It is pure and deterministic — same input, byte-identical output.
 *
 * @param commitSha Optional commit SHA. When undefined, the prompt targets `HEAD`.
 */
export function buildSingleCommitReviewPrompt(commitSha?: string): string {
  const sha = commitSha ?? 'HEAD';
  // The shared MCP block occupies steps 2..4; review/report follow at 5/6.
  const fetchSteps = buildGuidelineFetchInstructions(2);
  const reviewStep = 2 + GUIDELINE_FETCH_STEP_COUNT;
  const reportStep = reviewStep + 1;

  return `You are reviewing a single commit. Follow the steps below.

## 1. Read the commit in community folder
Run: \`git show ${sha}\`.

This shows you:
- The commit message (read it — commit-message guidelines may apply)
- The full diff for the commit
- The list of changed files

${fetchSteps}

## ${reviewStep}. Review the commit
For each guideline returned:
- Compare it against the commit's diff and message.
- Flag violations with the guideline's severity.
- Cite the guideline content in each finding.

## ${reportStep}. Report findings
Group findings by severity (critical → major → minor → suggestion). For each finding include:
- File and line range (or "commit message" for message-level findings)
- The guideline that was violated (quote it)
- A suggested fix

If there are no findings, say so explicitly.`;
}

/**
 * The single-commit-review prompt type. Registered into the prompt-service
 * registry by `promptTypes/index.ts`.
 */
export const singleCommitReview: PromptType<SingleCommitReviewInput> = {
  id: 'single-commit-review',
  name: 'Single Commit Review',
  description:
    'Review the changes introduced by a single commit. Use this for small, focused PRs or for reviewing your own commit before pushing.',
  inputSchema: SingleCommitReviewInputSchema,
  build: ({ commitSha }) => buildSingleCommitReviewPrompt(commitSha),
};

/**
 * Form-field descriptors for the single-commit-review prompt type. The
 * frontend uses these to render a dynamic form for the registry-driven UI.
 */
export const singleCommitReviewFields: PromptFieldDescriptor[] = [
  {
    name: 'commitSha',
    label: 'Commit SHA',
    placeholder: 'leave blank for HEAD',
    required: false,
    helpText: 'Optional. Leave blank to review the most recent commit (HEAD).',
  },
];
