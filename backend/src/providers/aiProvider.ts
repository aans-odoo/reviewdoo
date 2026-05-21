import { ExtractedInsight } from '../types/domain.js';

export interface ClassifyCommentResult {
  classification: string;
  confidence: number;
  reason: string;
}

export interface AIProvider {
  generateEmbedding(text: string): Promise<number[]>;
  extractInsight(comment: string): Promise<ExtractedInsight>;
  classifyComment(prompt: string): Promise<ClassifyCommentResult>;
}
