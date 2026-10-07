/**
 * Single source of truth for the embedding model and request shape.
 * To change the model, edit EMBEDDING_MODEL here; the new model must support
 * 768-dimension output. Stored vectors from another model are treated as stale
 * and re-indexed on the next startup.
 */
export const EMBEDDING_MODEL = 'gemini-embedding-001';
export const EMBEDDING_DIMENSION = 768;
/** gemini-embedding-001 accepts ~2,048 input tokens; cap chars so long diffs never error. */
export const EMBEDDING_MAX_INPUT_CHARS = 8000;
export const KEY_VALIDATION_TEXT = 'Reviewdoo key check: embed this fixed sentence.';

export type EmbedKind = 'document' | 'query';

/** Exact REST body for POST /v1beta/models/{EMBEDDING_MODEL}:embedContent */
export function buildEmbedRequest(text: string, kind: EmbedKind) {
  return {
    model: `models/${EMBEDDING_MODEL}`,
    content: { parts: [{ text: text.slice(0, EMBEDDING_MAX_INPUT_CHARS) }] },
    taskType: kind === 'document' ? 'RETRIEVAL_DOCUMENT' : 'RETRIEVAL_QUERY',
    outputDimensionality: EMBEDDING_DIMENSION,
  };
}
