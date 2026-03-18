import { Module } from '@nestjs/common';
import { SemanticCacheService } from './semantic-cache.service';
import { EmbeddingService } from './embedding.service';
import { CacheController } from './cache.controller';

@Module({
  controllers: [CacheController],
  providers: [SemanticCacheService, EmbeddingService],
  exports: [SemanticCacheService, EmbeddingService],
})
export class CacheModule {}
