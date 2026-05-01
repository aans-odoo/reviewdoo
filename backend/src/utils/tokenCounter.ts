const CHARS_PER_TOKEN = 4;

export function countTokens(text: string, _model?: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function truncateToFit(text: string, budget: number, _model?: string): string {
  if (budget <= 0) return '';
  if (countTokens(text) <= budget) return text;

  const maxChars = budget * CHARS_PER_TOKEN;
  let truncated = text.slice(0, maxChars);

  const lastSpace = truncated.lastIndexOf(' ');
  if (lastSpace > 0) {
    truncated = truncated.slice(0, lastSpace);
  }

  return truncated;
}
