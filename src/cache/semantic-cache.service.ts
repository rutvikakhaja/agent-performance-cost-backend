import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, RedisClientType } from 'redis';
import { v4 as uuidv4 } from 'uuid';
import { EmbeddingService } from './embedding.service';
import {
  CacheEntry,
  CacheLookupResult,
  TokenUsage,
  CostSnapshot,
} from './cache-entry.interface';

const CACHE_KEY_PREFIX = 'sem_cache:entry:';
const COST_KEY_PREFIX = 'sem_cache:cost:';
const INDEX_KEY = 'sem_cache:index';

const COST_PER_1K_PROMPT = 0.00015;
const COST_PER_1K_COMPLETION = 0.0006;

// Similarity threshold for context-compatibility guard (looser than main threshold)
const CONTEXT_COMPAT_THRESHOLD = 0.7;

interface HistoryMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

@Injectable()
export class SemanticCacheService implements OnModuleDestroy {
  private readonly logger = new Logger(SemanticCacheService.name);
  private redis: RedisClientType;
  private connected = false;
  private memoryIndex = new Map<
    string,
    {
      id: string;
      embedding: number[];
      expiresAt: number;
      // Store the query that was cached (for context guard)
      query: string;
    }
  >();

  constructor(
    private config: ConfigService,
    private embedding: EmbeddingService,
  ) {
    this.initRedis();
  }

  private async initRedis() {
    const url = this.config.get<string>('redisUrl') ?? 'redis://localhost:6379';
    this.redis = createClient({ url }) as RedisClientType;
    this.redis.on('error', (err) => {
      this.connected = false;
      this.logger.warn(`Redis error: ${err.message}`);
    });
    this.redis.on('connect', () => {
      this.connected = true;
      this.logger.log('✅ Redis connected — semantic cache active');
    });
    try {
      await this.redis.connect();
      // connected flag set by event, but also set here as a safety net
      this.connected = true;
      await this.loadMemoryIndex();
    } catch (err: any) {
      this.logger.warn(`Redis unavailable — cache disabled: ${err.message}`);
    }
  }

  async onModuleDestroy() {
    if (this.connected) await this.redis.quit();
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Lookup
  //
  // Two-level strategy:
  //   1. Embed query ONLY (no history) → find best cosine match
  //   2. Context guard: if best candidate's cached query is context-sensitive
  //      (e.g. "tell me more", "what else"), verify the current conversation
  //      context is compatible before returning a hit.
  //
  // This ensures:
  //   - "What is React?" always hits its cache entry regardless of prior turns
  //   - "Tell me more" only hits if the conversation context is similar
  // ────────────────────────────────────────────────────────────────────────────
  async lookup(
    query: string,
    history?: HistoryMessage[],
  ): Promise<CacheLookupResult> {
    if (!this.connected) return { hit: false, closestSimilarity: 0 };

    const threshold = parseFloat(
      this.config.get('cacheSimilarityThreshold') ?? '0.92',
    );

    try {
      // Step 1: embed the query alone (no history)
      const queryEmbedding = await this.embedding.embed(query);

      let bestId: string | null = null;
      let bestScore = 0;
      const now = Date.now();

      for (const [id, meta] of this.memoryIndex.entries()) {
        if (meta.expiresAt < now) {
          this.memoryIndex.delete(id);
          continue;
        }
        const score = this.embedding.cosineSimilarity(
          queryEmbedding,
          meta.embedding,
        );
        if (score > bestScore) {
          bestScore = score;
          bestId = id;
        }
      }

      this.logger.debug(
        `Cache lookup: query="${query.slice(
          0,
          60,
        )}" bestScore=${bestScore.toFixed(4)} threshold=${threshold}`,
      );

      if (bestScore < threshold || !bestId) {
        return { hit: false, closestSimilarity: bestScore };
      }

      // Step 2: context guard for short/ambiguous queries
      const candidate = this.memoryIndex.get(bestId)!;
      if (this.isContextSensitive(query) && history && history.length > 0) {
        const compatible = await this.isContextCompatible(
          query,
          history,
          candidate.query,
        );
        if (!compatible) {
          this.logger.debug(
            `Cache context guard rejected id=${bestId.slice(
              0,
              8,
            )} — context mismatch`,
          );
          return { hit: false, closestSimilarity: bestScore };
        }
      }

      // Fetch full entry from Redis
      const raw = await this.redis.get(`${CACHE_KEY_PREFIX}${bestId}`);
      if (!raw) {
        this.memoryIndex.delete(bestId);
        return { hit: false, closestSimilarity: bestScore };
      }

      const entry: CacheEntry = JSON.parse(raw);
      entry.metadata.hitCount++;
      entry.metadata.similarityScore = bestScore;

      // Update hit count (fire-and-forget)
      this.redis
        .set(`${CACHE_KEY_PREFIX}${bestId}`, JSON.stringify(entry), {
          PXAT: entry.metadata.expiresAt,
        })
        .catch(() => {});

      await this.recordHit(entry.metadata.tokenUsage);

      this.logger.log(
        `Cache HIT id=${bestId.slice(0, 8)} sim=${bestScore.toFixed(
          4,
        )} query="${query.slice(0, 60)}"`,
      );

      return {
        hit: true,
        entry,
        similarity: bestScore,
        savedTokens: entry.metadata.tokenUsage.totalTokens,
        savedCostUsd: entry.metadata.tokenUsage.estimatedCostUsd,
      };
    } catch (err: any) {
      this.logger.error(`Cache lookup error: ${err.message}`);
      return { hit: false, closestSimilarity: 0 };
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Store — key is the query ALONE (not mixed with history)
  // ────────────────────────────────────────────────────────────────────────────
  async store(
    query: string,
    response: string,
    tokenUsage: Omit<TokenUsage, 'estimatedCostUsd'>,
    model: string,
    _history?: HistoryMessage[], // kept in signature for API compat, not used for key
  ): Promise<CacheEntry> {
    if (!this.connected) return null as any;

    const ttlMs = parseInt(
      this.config.get('cacheTtlMs') ?? String(24 * 60 * 60 * 1000),
    );

    try {
      // Embed query alone — matches how lookup embeds
      const queryEmbedding = await this.embedding.embed(query);
      const now = Date.now();
      const id = uuidv4();

      const estimatedCostUsd =
        (tokenUsage.promptTokens / 1000) * COST_PER_1K_PROMPT +
        (tokenUsage.completionTokens / 1000) * COST_PER_1K_COMPLETION;

      const fullUsage: TokenUsage = { ...tokenUsage, estimatedCostUsd };

      const entry: CacheEntry = {
        id,
        query,
        embedding: queryEmbedding,
        response,
        metadata: {
          createdAt: now,
          expiresAt: now + ttlMs,
          tokenUsage: fullUsage,
          model,
          hitCount: 0,
        },
      };

      // Persist to Redis
      await this.redis.set(`${CACHE_KEY_PREFIX}${id}`, JSON.stringify(entry), {
        PX: ttlMs,
      });
      await this.redis.zAdd(INDEX_KEY, { score: now, value: id });

      // Update in-memory index (includes query for context guard)
      this.memoryIndex.set(id, {
        id,
        embedding: queryEmbedding,
        expiresAt: now + ttlMs,
        query,
      });

      await this.recordMiss(fullUsage);

      this.logger.log(
        `Cache STORE id=${id.slice(0, 8)} tokens=${tokenUsage.totalTokens} ` +
          `cost=$${estimatedCostUsd.toFixed(6)} query="${query.slice(0, 60)}"`,
      );

      return entry;
    } catch (err: any) {
      this.logger.error(`Cache store error: ${err.message}`);
      return null as any;
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Context helpers
  // ────────────────────────────────────────────────────────────────────────────

  /**
   * Detect queries that are ambiguous without conversation context.
   * These need the context guard before returning a cache hit.
   */
  private isContextSensitive(query: string): boolean {
    const q = query.toLowerCase().trim();
    const patterns = [
      /^(tell|show|give|explain|describe)\s+me\s+more/,
      /^(what|how)\s+(else|more|about that|about this)/,
      /^(can you|could you)\s+(elaborate|expand|continue|go on)/,
      /^(and|but|also|so)\s+\w/,
      /^(why|how)\s+(is|does|do|did|was|were)\s+(it|that|this|they|he|she)\b/,
      /^(what|who|where|when|which)\s+(is|are|was|were)\s+(it|that|this|they)\b/,
      /^(more|next|continue|go on|keep going)\b/,
    ];
    return patterns.some((p) => p.test(q)) || q.length < 15;
  }

  /**
   * Check if current conversation context is compatible with the cached query's context.
   * Uses embedding similarity of the recent conversation summary.
   */
  private async isContextCompatible(
    currentQuery: string,
    history: HistoryMessage[],
    cachedQuery: string,
  ): Promise<boolean> {
    try {
      // Build a context summary: last 2 turns + current query
      const recent = history.slice(-4);
      const contextStr = [
        ...recent.map((m) => `${m.role}: ${m.content.slice(0, 150)}`),
        `user: ${currentQuery}`,
      ].join('\n');

      const contextEmbed = await this.embedding.embed(contextStr);
      const cachedEmbed = await this.embedding.embed(cachedQuery);
      const sim = this.embedding.cosineSimilarity(contextEmbed, cachedEmbed);

      this.logger.debug(
        `Context guard sim=${sim.toFixed(
          4,
        )} threshold=${CONTEXT_COMPAT_THRESHOLD}`,
      );
      return sim >= CONTEXT_COMPAT_THRESHOLD;
    } catch {
      // If context check fails, allow cache hit (fail open)
      return true;
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Cost tracking
  // ────────────────────────────────────────────────────────────────────────────

  private async recordHit(usage: TokenUsage) {
    const key = this.costKey();
    await this.redis.hIncrBy(key, 'hits', 1);
    await this.redis.hIncrBy(key, 'tokensSaved', usage.totalTokens);
    await this.redis.hIncrByFloat(key, 'savedUsd', usage.estimatedCostUsd);
    await this.redis.expire(key, 90 * 24 * 3600);
  }

  private async recordMiss(usage: TokenUsage) {
    const key = this.costKey();
    await this.redis.hIncrBy(key, 'misses', 1);
    await this.redis.hIncrBy(key, 'tokensCost', usage.totalTokens);
    await this.redis.hIncrByFloat(key, 'spendUsd', usage.estimatedCostUsd);
    await this.redis.expire(key, 90 * 24 * 3600);
  }

  private costKey(): string {
    const d = new Date();
    return `${COST_KEY_PREFIX}${d.getFullYear()}-${String(
      d.getMonth() + 1,
    ).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Stats / Admin
  // ────────────────────────────────────────────────────────────────────────────

  async getCostSnapshot(days = 7): Promise<CostSnapshot> {
    if (!this.connected) return this.emptySnapshot();
    let hits = 0,
      misses = 0,
      tokensSaved = 0,
      tokensCost = 0,
      savedUsd = 0,
      spendUsd = 0;
    const now = new Date();
    for (let i = 0; i < days; i++) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const key = `${COST_KEY_PREFIX}${d.getFullYear()}-${String(
        d.getMonth() + 1,
      ).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const data: any = await this.redis.hGetAll(key).catch(() => ({}));
      hits += parseInt(data.hits ?? '0');
      misses += parseInt(data.misses ?? '0');
      tokensSaved += parseInt(data.tokensSaved ?? '0');
      tokensCost += parseInt(data.tokensCost ?? '0');
      savedUsd += parseFloat(data.savedUsd ?? '0');
      spendUsd += parseFloat(data.spendUsd ?? '0');
    }
    const total = hits + misses;
    const pot = savedUsd + spendUsd;
    return {
      windowStart: Date.now() - days * 86400000,
      windowEnd: Date.now(),
      totalRequests: total,
      cacheHits: hits,
      cacheMisses: misses,
      hitRate: total > 0 ? hits / total : 0,
      tokensSaved,
      tokensCost,
      estimatedSavingsUsd: savedUsd,
      estimatedSpendUsd: spendUsd,
      reductionPercent: pot > 0 ? (savedUsd / pot) * 100 : 0,
    };
  }

  async getIndexSize() {
    return this.memoryIndex.size;
  }

  async clearExpired() {
    const now = Date.now();
    let n = 0;
    for (const [id, m] of this.memoryIndex.entries()) {
      if (m.expiresAt < now) {
        this.memoryIndex.delete(id);
        n++;
      }
    }
    return n;
  }

  private async loadMemoryIndex() {
    try {
      const ids = await this.redis.zRange(INDEX_KEY, 0, -1);
      let loaded = 0;
      for (const id of ids) {
        const raw = await this.redis.get(`${CACHE_KEY_PREFIX}${id}`);
        if (!raw) continue;
        const entry: CacheEntry = JSON.parse(raw);
        if (entry.metadata.expiresAt > Date.now()) {
          this.memoryIndex.set(id, {
            id,
            embedding: entry.embedding,
            expiresAt: entry.metadata.expiresAt,
            query: entry.query,
          });
          loaded++;
        }
      }
      this.logger.log(`Memory index loaded: ${loaded} entries`);
    } catch (err: any) {
      this.logger.warn(`Index load failed: ${err.message}`);
    }
  }

  private emptySnapshot(): CostSnapshot {
    return {
      windowStart: 0,
      windowEnd: Date.now(),
      totalRequests: 0,
      cacheHits: 0,
      cacheMisses: 0,
      hitRate: 0,
      tokensSaved: 0,
      tokensCost: 0,
      estimatedSavingsUsd: 0,
      estimatedSpendUsd: 0,
      reductionPercent: 0,
    };
  }
}
