import { ExtractedInsight } from '../types/domain.js';

export interface AIProvider {
  generateEmbedding(text: string): Promise<number[]>;
  extractInsight(comment: string): Promise<ExtractedInsight>;
}
