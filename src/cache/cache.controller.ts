import {
  Controller,
  Get,
  Delete,
  Query,
  Post,
  Body,
  Logger,
} from '@nestjs/common';
import { EmbeddingService } from './embedding.service';
import { SemanticCacheService } from './semantic-cache.service';

@Controller('cache')
export class CacheController {
  private readonly logger = new Logger(CacheController.name);

  constructor(
    private readonly cache: SemanticCacheService,
    private readonly embedding: EmbeddingService,
  ) {}

  /**
   * GET /cache/stats
   * Returns cost savings, hit rate, and reduction % over last N days
   */
  @Get('stats')
  async getStats(@Query('days') days = '7') {
    const snapshot = await this.cache.getCostSnapshot(parseInt(days));
    const indexSize = await this.cache.getIndexSize();
    return { snapshot, indexSize, timestamp: new Date().toISOString() };
  }

  /**
   * POST /cache/test-similarity
   * Test what similarity score a query would get against the cache.
   * Useful for threshold tuning without actually calling the LLM.
   */
  @Post('test-similarity')
  async testSimilarity(@Body() body: { query: string }) {
    const result = await this.cache.lookup(body.query);
    return {
      hit: result.hit,
      similarity: result.hit ? result.similarity : 0,//result.closestSimilarity,
      ...(result.hit && {
        cachedResponse: result.entry.response.slice(0, 200) + '…',
        savedTokens: result.savedTokens,
        savedCostUsd: result.savedCostUsd,
      }),
    };
  }

  /**
   * DELETE /cache/expired
   * Evict expired entries from in-memory index
   */
  @Delete('expired')
  async clearExpired() {
    const removed = await this.cache.clearExpired();
    return { removed, message: `Evicted ${removed} expired entries from memory index` };
  }
}
