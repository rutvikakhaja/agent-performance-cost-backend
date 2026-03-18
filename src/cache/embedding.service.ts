import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';

@Injectable()
export class EmbeddingService {
  private readonly logger = new Logger(EmbeddingService.name);
  private readonly openai: OpenAI;

  // In-memory embedding cache to avoid re-embedding the same string
  // (e.g. for repeated queries within a session)
  private readonly localCache = new Map<string, number[]>();

  constructor(private config: ConfigService) {
    this.openai = new OpenAI({
      baseURL: this.config.get<string>('baseUrl'),
      apiKey: this.config.get<string>('openaiApiKey'),
    });
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Public API
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Generate a normalized embedding vector for a given text.
   * Uses text-embedding-3-small: fast, cheap, 1536 dimensions.
   */
  async embed(text: string): Promise<number[]> {
    const normalizedText = this.normalize(text);

    // Local dedup hit
    if (this.localCache.has(normalizedText)) {
      return this.localCache.get(normalizedText)!;
    }

    try {
      const response = await this.openai.embeddings.create({
        model: 'nvidia/llama-nemotron-embed-vl-1b-v2:free',
        input: normalizedText,
        encoding_format: 'float',
      });

      const embedding = response.data[0].embedding;
      this.localCache.set(normalizedText, embedding);

      // Limit local cache size (LRU-lite: just clear when large)
      if (this.localCache.size > 500) {
        const firstKey = this.localCache.keys().next().value;
        this.localCache.delete(firstKey);
      }
      return embedding;
    } catch (err: any) {
      this.logger.error(`Embedding generation failed: ${err.message}`);
      throw err;
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Similarity
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Cosine similarity between two vectors. Returns value in [0, 1].
   * 1.0 = identical, 0.0 = orthogonal.
   */
  cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length) return 0;

    let dot = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }

    if (normA === 0 || normB === 0) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Helpers
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Normalize query text before embedding:
   * lowercase, collapse whitespace, trim
   */
  private normalize(text: string): string {
    return text.toLowerCase().replace(/\s+/g, ' ').trim();
  }
}
