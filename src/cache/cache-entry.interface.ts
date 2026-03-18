export interface CacheEntry {
  id: string;                  // UUID
  query: string;               // Original user query
  embedding: number[];         // Vector representation (1536-dim for text-embedding-3-small)
  response: string;            // Cached LLM response
  metadata: CacheMetadata;
}

export interface CacheMetadata {
  createdAt: number;           // Unix ms timestamp
  expiresAt: number;           // Unix ms timestamp (TTL-based)
  tokenUsage: TokenUsage;
  model: string;
  similarityScore?: number;    // Populated on cache hits
  hitCount: number;            // How many times this entry was served
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd?: number;
}

export interface CacheHitResult {
  hit: true;
  entry: CacheEntry;
  similarity: number;
  savedTokens: number;
  savedCostUsd: number;
  closestSimilarity?: number;
}

export interface CacheMissResult {
  hit: false;
  closestSimilarity: number;   // For diagnostics/threshold tuning
}

export type CacheLookupResult = CacheHitResult | CacheMissResult;

// Cost tracking snapshot
export interface CostSnapshot {
  windowStart: number;
  windowEnd: number;
  totalRequests: number;
  cacheHits: number;
  cacheMisses: number;
  hitRate: number;             // 0–1
  tokensSaved: number;
  tokensCost: number;          // Live LLM calls
  estimatedSavingsUsd: number;
  estimatedSpendUsd: number;
  reductionPercent: number;    // Target: 30%
}
