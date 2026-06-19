/**
 * Qualification Gate - deterministic rule layer.
 *
 * The gate decides whether a Raw_Comment becomes a saved Review_Checklist, is
 * merged into an existing one as a Reference, or is discarded. This file
 * implements the *deterministic* layer only: a sequence of pure rules, each
 * inspecting the (already-normalized) `RawComment` and returning a discard
 * verdict on first match.
 *
 * See design doc - "Qualification Gate" - for the rule list and rationale.
 */

import type { AIProvider } from '../providers/aiProvider.js';
import type { RawComment } from '../platforms/types.js';
import type { QualificationVerdict, VerdictReason } from '../types/domain.js';
import { getConfig } from '../config/index.js';

/**
 * Bumped manually whenever rules or the classifier prompt change. Persisted
 * with every verdict so re-runs against the same gate version are idempotent.
 *
 * v2: `botAuthorRule` now also discards comments from configured known-bot
 * usernames (e.g. Odoo's `robodoo` mergebot) that run on regular GitHub User
 * accounts and therefore carry no `Bot` type or `[bot]` suffix.
 */
export const GATE_VERSION = 'gate-v2';

/**
 * Imperative verbs used by the `question_only` rule. If any of these words
 * appear in a comment that ends in `?`, we treat it as actionable rather than a
 * pure question.
 */
export const IMPERATIVE_VERBS = [
  'use',
  'prefer',
  'avoid',
  'extract',
  'rename',
  'move',
  'add',
  'remove',
  'handle',
  'validate',
  'check',
] as const;

/**
 * Approval phrases that, when they constitute the *entire* (trimmed) body, mean
 * the comment is just a thumbs-up and not a learning.
 */
export const APPROVAL_PHRASES = [
  'lgtm',
  'looks good',
  'approved',
  'ship it',
  '+1',
  ':+1:',
  '👍',
  'thanks',
  'thank you',
] as const;

/**
 * Prefixes that, when they open a `review_thread_reply`, mark the reply as an
 * acknowledgement of the original review comment rather than new feedback.
 */
export const ACKNOWLEDGEMENT_PREFIXES = [
  'thanks',
  'done',
  'fixed',
  'updated',
  'good catch',
  'will do',
  'agreed',
] as const;

export interface DeterministicMatch {
  verdictReason: VerdictReason;
  /** 0..1 */
  verdictConfidence: number;
}

type Rule = (comment: RawComment) => DeterministicMatch | null;

// --- individual rules (pure, no IO) -----------------------------------------

const botAuthorRule: Rule = (comment) => {
  if (comment.commentAuthorIsBot || /\[bot\]$/i.test(comment.commentAuthorUsername)) {
    return { verdictReason: 'bot_author', verdictConfidence: 1 };
  }
  // Bots running on a regular GitHub *User* account (e.g. Odoo's `robodoo`
  // mergebot) carry no `Bot` type and no `[bot]` suffix, so the checks above
  // miss them. Match against the configured known-bot username list instead.
  const knownBots = getConfig().ingestion.knownBotUsernames;
  if (knownBots.includes(comment.commentAuthorUsername.toLowerCase())) {
    return { verdictReason: 'bot_author', verdictConfidence: 1 };
  }
  return null;
};

const selfCommentRule: Rule = (comment) => {
  if (
    comment.commentAuthorUsername.toLowerCase() ===
    comment.prAuthorUsername.toLowerCase()
  ) {
    return { verdictReason: 'self_comment_by_pr_author', verdictConfidence: 1 };
  }
  return null;
};

const tooShortRule: Rule = (comment) => {
  if (comment.body.replace(/\s+/g, '').length < 12) {
    return { verdictReason: 'too_short', verdictConfidence: 1 };
  }
  return null;
};

const approvalOnlyRule: Rule = (comment) => {
  const trimmed = comment.body.trim().toLowerCase();
  if (APPROVAL_PHRASES.some((phrase) => phrase.toLowerCase() === trimmed)) {
    return { verdictReason: 'approval_only', verdictConfidence: 1 };
  }
  return null;
};

// `^(thanks|done|...)([\s.,!?:;]|$)`, case-insensitive - the prefix word
// followed by a word boundary that's either whitespace, punctuation, or EOL.
// Longer prefixes (e.g. "good catch") are listed first so they match before
// any single-word prefix that's a substring.
const ACKNOWLEDGEMENT_REGEX = new RegExp(
  `^(?:${[...ACKNOWLEDGEMENT_PREFIXES]
    .sort((a, b) => b.length - a.length)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})(?:[\\s.,!?:;]|$)`,
  'i',
);

const acknowledgementReplyRule: Rule = (comment) => {
  if (comment.commentKind !== 'review_thread_reply') return null;
  if (ACKNOWLEDGEMENT_REGEX.test(comment.body.trimStart())) {
    return { verdictReason: 'acknowledgement_reply', verdictConfidence: 0.9 };
  }
  return null;
};

const questionOnlyRule: Rule = (comment) => {
  const trimmed = comment.body.trim();
  if (!trimmed.endsWith('?')) return null;
  const hasImperative = IMPERATIVE_VERBS.some((verb) =>
    new RegExp(`\\b${verb}\\b`, 'i').test(comment.body),
  );
  if (hasImperative) return null;
  return { verdictReason: 'question_only', verdictConfidence: 0.85 };
};

const emptyAfterNormalizationRule: Rule = (comment) => {
  if (comment.body.trim() === '') {
    return { verdictReason: 'empty_after_normalization', verdictConfidence: 1 };
  }
  return null;
};

/**
 * Ordered list of deterministic rules. First match wins. The order matters:
 * cheaper / more obviously-discardable signals are checked first so we can
 * short-circuit before the more nuanced rules.
 */
const RULES: readonly Rule[] = [
  botAuthorRule,
  selfCommentRule,
  tooShortRule,
  approvalOnlyRule,
  acknowledgementReplyRule,
  questionOnlyRule,
  emptyAfterNormalizationRule,
];

/**
 * Apply the deterministic rule layer to a normalized `RawComment`. Returns the
 * matching discard reason on first hit, or `null` if no rule fired (in which
 * case the caller falls through to the AI classifier).
 *
 * The body is expected to already be normalized (whitespace collapsed, bot
 * markers stripped) by the pipeline's normalize stage; rules treat
 * `comment.body` as authoritative.
 */
export function applyDeterministicRules(
  comment: RawComment,
): DeterministicMatch | null {
  for (const rule of RULES) {
    const match = rule(comment);
    if (match) return match;
  }
  return null;
}

// --- AI classifier fallback --------------------------------------

/**
 * Verbatim from design doc - "AI classifier" subsection of "Qualification
 * Gate". Two placeholders are substituted at call time:
 *   `<COMMENT_KIND>` - the comment's `commentKind` (e.g. `review_comment`).
 *   `<BODY>`         - the normalized comment body.
 *
 * The prompt asks for `temperature=0` JSON output. Providers enforce that.
 */
export const CLASSIFIER_PROMPT_TEMPLATE = `You are a code review comment classifier. Decide whether the following PR review comment is a generalizable team learning that's worth saving as a reusable review checklist, or whether it's PR-specific noise.

Return ONLY a single JSON object with these fields, no surrounding text:
{
  "classification": "generalizable_insight" | "pr_specific_nit" | "question" | "acknowledgement" | "other",
  "confidence": <number between 0 and 1>,
  "reason": "<one short sentence>"
}

Definitions:
- generalizable_insight: an actionable rule, principle, or coding-standard correction that would apply on future PRs (e.g., "always validate user input on the server side", "this should use the existing Logger utility instead of console.log", "extract this duplicated logic into a helper").
- pr_specific_nit: tied to this exact change and not transferable (e.g., "rename this variable from x to y", "you forgot a comma here").
- question: the reviewer is asking for clarification.
- acknowledgement: agreement, thanks, or status update.
- other: anything else.

Comment kind: <COMMENT_KIND>
Comment body:
<BODY>`;

/**
 * Confidence threshold below which a `generalizable_insight` classification is
 * downgraded to a discard.
 */
export const MIN_INSIGHT_CONFIDENCE = 0.6;

/**
 * The set of AI classifications that map cleanly onto our `VerdictReason`
 * union. Anything outside this set falls back to `'other'`.
 */
const KNOWN_AI_CLASSIFICATIONS = new Set<VerdictReason>([
  'generalizable_insight',
  'pr_specific_nit',
  'question',
  'acknowledgement',
  'other',
]);

function mapClassificationToReason(classification: string): VerdictReason {
  return (KNOWN_AI_CLASSIFICATIONS as Set<string>).has(classification)
    ? (classification as VerdictReason)
    : 'other';
}

/**
 * Build the classifier prompt for a given comment by substituting the comment
 * kind and body into the template. Pure - no IO.
 */
export function buildClassifierPrompt(comment: RawComment): string {
  return CLASSIFIER_PROMPT_TEMPLATE
    .replace('<COMMENT_KIND>', comment.commentKind)
    .replace('<BODY>', comment.body);
}

/**
 * Convert a deterministic-rule match into a fully-populated
 * `QualificationVerdict`. Deterministic rules only ever produce discards; the
 * `save` path is reserved for the AI classifier.
 */
export function deterministicToVerdict(
  match: DeterministicMatch,
): QualificationVerdict {
  return {
    verdict: 'discard',
    verdictReason: match.verdictReason,
    verdictConfidence: match.verdictConfidence,
    gateVersion: GATE_VERSION,
    source: 'deterministic',
  };
}

/**
 * Run the AI classifier on a comment that no deterministic rule matched.
 * The provider is responsible for parsing/validating the JSON response and
 * throwing `AIProviderError` on schema mismatch - see the provider
 * implementations.
 *
 * Mapping (per design doc):
 *   classification === 'generalizable_insight' AND confidence ≥ 0.6
 *     → save, reason = 'generalizable_insight'
 *   anything else (or low confidence)
 *     → discard, reason = the classification (or 'other' if unknown)
 *
 * `verdictConfidence` always carries the provider's reported confidence so
 * downstream tooling can audit borderline calls.
 */
export async function classifyWithAI(
  comment: RawComment,
  processingProvider: AIProvider,
): Promise<QualificationVerdict> {
  const prompt = buildClassifierPrompt(comment);
  const { classification, confidence } = await processingProvider.classifyComment(prompt);

  if (
    classification === 'generalizable_insight' &&
    confidence >= MIN_INSIGHT_CONFIDENCE
  ) {
    return {
      verdict: 'save',
      verdictReason: 'generalizable_insight',
      verdictConfidence: confidence,
      gateVersion: GATE_VERSION,
      source: 'ai',
    };
  }

  return {
    verdict: 'discard',
    verdictReason: mapClassificationToReason(classification),
    verdictConfidence: confidence,
    gateVersion: GATE_VERSION,
    source: 'ai',
  };
}

// --- factory -----------------------------------------------------

export interface QualificationGateDeps {
  /** Returns the AI provider to use for the classifier fallback. */
  processingProvider: () => Promise<AIProvider>;
}

export type QualificationGate = (
  comment: RawComment,
) => Promise<QualificationVerdict>;

/**
 * Build a Qualification_Gate function bound to the given dependencies.
 *
 * The returned function:
 *   1. Applies the deterministic rule layer (synchronous, pure).
 *   2. If a rule matches, returns its verdict immediately (no AI call).
 *   3. Otherwise resolves the AI provider via `deps.processingProvider()` and
 *      runs the AI classifier fallback.
 *
 * Decoupling the provider lookup behind a thunk lets the pipeline (and tests)
 * inject providers without `qualificationGate` reaching into
 * `ingestionAIConfigService` directly.
 */
export function makeQualificationGate(
  deps: QualificationGateDeps,
): QualificationGate {
  return async (comment) => {
    const match = applyDeterministicRules(comment);
    if (match) return deterministicToVerdict(match);

    const provider = await deps.processingProvider();
    return classifyWithAI(comment, provider);
  };
}
