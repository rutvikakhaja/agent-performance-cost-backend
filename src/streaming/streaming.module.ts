import { Module } from '@nestjs/common';
import { StreamingService } from './streaming.service';
import { StreamingController } from './streaming.controller';
import { SemanticCacheService } from 'src/cache/semantic-cache.service';
import { EmbeddingService } from 'src/cache/embedding.service';

@Module({
  exports: [StreamingService],
  controllers: [StreamingController],
  providers: [StreamingService,SemanticCacheService,EmbeddingService],
})
export class StreamingModule {}
