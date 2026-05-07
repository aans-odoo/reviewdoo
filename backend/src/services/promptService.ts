import { retrieve } from './retrievalService.js';
import { countTokens, truncateToFit } from '../utils/tokenCounter.js';
import { ValidationError } from '../utils/errors.js';
import type {
  PromptRequest,
  PromptResponse,
  RankedChecklistItem,
  RankedGuideline,
} from '../types/api.js';

const DEFAULT_TOKEN_BUDGET = 6000;

const SEVERITY_PRIORITY: Record<string, number> = {
  critical: 0,
  major: 1,
  minor: 2,
  suggestion: 3,
};

function severityRank(severity: string): number {
  return SEVERITY_PRIORITY[severity] ?? 4;
}

function buildInstructionHeader(request: PromptRequest): string {
  const lines: string[] = [
    'You are reviewing a pull request. Follow the review checklists and guidelines below to provide a thorough code review.',
    '',
    '## Instructions',
    'First, fetch the PR diff using git commands:',
  ];

  if (request.prNumber) {
    lines.push(`- Run: \`git fetch origin pull/${request.prNumber}/head:pr-${request.prNumber} && git diff main...pr-${request.prNumber}\``);
  } else if (request.branchName) {
    lines.push(`- Run: \`git fetch origin ${request.branchName} && git diff main...origin/${request.branchName}\``);
  }

  lines.push(
    '',
    'Then review the diff against each review checklist and guideline below. Flag any violations with their severity level.',
    '',
  );

  return lines.join('\n');
}

function buildChecklistSection(items: RankedChecklistItem[]): string {
  if (items.length === 0) return '';

  const lines: string[] = ['## Review Checklists', ''];

  for (const item of items) {
    lines.push(`- **[${item.severity.toUpperCase()}]** ${item.description}`);
  }

  lines.push('');
  return lines.join('\n');
}

function buildGuidelinesSection(guidelines: RankedGuideline[]): string {
  if (guidelines.length === 0) return '';

  const lines: string[] = ['## Guidelines', ''];

  for (const g of guidelines) {
    const tagStr = g.tags.length > 0 ? ` [${g.tags.join(', ')}]` : '';
    lines.push(`- **[${g.severity.toUpperCase()}]**${tagStr} ${g.content}`);
  }

  lines.push('');
  return lines.join('\n');
}

export async function generatePrompt(
  request: PromptRequest,
  userId: string,
): Promise<PromptResponse> {
  if (!request.prNumber && !request.branchName) {
    throw new ValidationError('Either prNumber or branchName must be provided');
  }

  const tokenBudget = request.tokenBudget ?? DEFAULT_TOKEN_BUDGET;

  const diffContext = request.prNumber
    ? `Pull request #${request.prNumber}`
    : `Branch: ${request.branchName}`;

  const retrievalResult = await retrieve(
    {
      diff: diffContext,
      files: request.files ?? [],
      language: undefined,
      repository: request.repository,
      tokenBudget: tokenBudget,
    },
    userId,
  );

  const allChecklist = [...retrievalResult.reviewChecklists]
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity));

  const allGuidelines = [...retrievalResult.guidelines]
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity));

  const header = buildInstructionHeader(request);
  const headerTokens = countTokens(header);

  let remainingBudget = tokenBudget - headerTokens;
  if (remainingBudget < 0) remainingBudget = 0;

  const includedChecklist: RankedChecklistItem[] = [];
  const includedGuidelines: RankedGuideline[] = [];
  let truncated = false;
  let bodyTokens = 0;

  for (const item of allChecklist) {
    const text = `- **[${item.severity.toUpperCase()}]** ${item.description}`;
    const tokens = countTokens(text);
    if (bodyTokens + tokens > remainingBudget) {
      truncated = true;
      break;
    }
    bodyTokens += tokens;
    includedChecklist.push(item);
  }

  for (const g of allGuidelines) {
    const text = `- **[${g.severity.toUpperCase()}]** ${g.content}`;
    const tokens = countTokens(text);
    if (bodyTokens + tokens > remainingBudget) {
      truncated = true;
      break;
    }
    bodyTokens += tokens;
    includedGuidelines.push(g);
  }

  const checklistSection = buildChecklistSection(includedChecklist);
  const guidelinesSection = buildGuidelinesSection(includedGuidelines);

  let prompt = header + checklistSection + guidelinesSection;

  const totalTokens = countTokens(prompt);
  if (totalTokens > tokenBudget) {
    prompt = truncateToFit(prompt, tokenBudget);
    truncated = true;
  }

  return {
    prompt,
    metadata: {
      reviewChecklistCount: includedChecklist.length,
      guidelineCount: includedGuidelines.length,
      tokenCount: countTokens(prompt),
      truncated,
    },
  };
}
