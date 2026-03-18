import {
  Controller,
  Post,
  Body,
  Res,
  Req,
  HttpCode,
  Logger,
  Get,
  Param,
} from '@nestjs/common';
import { Response, Request } from 'express';
import { StreamingService } from './streaming.service';
import { StreamRequestDto } from './stream-request.dto';
import { v4 as uuidv4 } from 'uuid';

@Controller('agent')
export class StreamingController {
  private readonly logger = new Logger(StreamingController.name);
  constructor(private readonly streamingService: StreamingService) {}

  @Post('stream')
  @HttpCode(200)
  async streamResponse(
    @Body() dto: StreamRequestDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const sessionId = uuidv4();
    const startTime = Date.now();
    this.logger.log(`[${sessionId}] Stream started`);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('X-Session-Id', sessionId);
    res.flushHeaders();

    const sendEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      (res as any).flush?.();
    };

    const cleanup = (reason: string) => {
      this.logger.log(
        `[${sessionId}] Ended reason=${reason} duration=${
          Date.now() - startTime
        }ms`,
      );
      if (!res.writableEnded) res.end();
    };

    let cancelled = false;
    req.on('close', () => {
      cancelled = true;
      this.streamingService.cancelSession(sessionId);
      cleanup('client-disconnect');
    });

    try {
      sendEvent('session', { sessionId, status: 'started', ts: startTime });

      let tokenCount = 0;
      let firstTokenSent = false;

      const streamResult = await this.streamingService.streamLLMResponse(
        sessionId,
        dto,
        (token: string) => {
          if (cancelled) return;
          if (!firstTokenSent) {
            const ttft = Date.now() - startTime;
            this.logger.log(`[${sessionId}] TTFT=${ttft}ms`);
            sendEvent('metadata', { ttft, sessionId });
            firstTokenSent = true;
          }
          tokenCount++;
          sendEvent('token', { token, index: tokenCount });
        },
      );

      if (!cancelled) {
        const totalDuration = Date.now() - startTime;

        // Build done payload — always include full cost data when available
        const donePayload: Record<string, unknown> = {
          sessionId,
          tokenCount,
          durationMs: totalDuration,
          tokensPerSecond: Math.round((tokenCount / totalDuration) * 1000),
          fromCache: streamResult.fromCache,
        };

        if (streamResult.fromCache) {
          // Cache hit — what was saved
          donePayload.cacheSimilarity = streamResult.similarity;
          donePayload.savedTokens = streamResult.savedTokens;
          donePayload.savedCostUsd = streamResult.savedCostUsd;
        } else if (streamResult.tokenUsage) {
          // Live LLM call — full usage including cost
          donePayload.tokenUsage = {
            promptTokens: streamResult.tokenUsage.promptTokens,
            completionTokens: streamResult.tokenUsage.completionTokens,
            totalTokens: streamResult.tokenUsage.totalTokens,
            estimatedCostUsd: streamResult.tokenUsage.estimatedCostUsd,
          };
        }

        this.logger.log(
          `[${sessionId}] Done fromCache=${streamResult.fromCache} ` +
            (streamResult.tokenUsage
              ? `cost=$${streamResult.tokenUsage.estimatedCostUsd?.toFixed(6)}`
              : `savedCost=$${streamResult.savedCostUsd?.toFixed(6)}`),
        );

        sendEvent('done', donePayload);
      }
    } catch (err: any) {
      this.logger.error(`[${sessionId}] Error: ${err.message}`);
      sendEvent('error', {
        sessionId,
        message: err.message ?? 'Stream error',
        code: err.code ?? 'STREAM_ERROR',
      });
    } finally {
      cleanup('stream-complete');
    }
  }

  @Post('stream/:sessionId/cancel')
  cancelStream(@Param('sessionId') sessionId: string, @Res() res: Response) {
    res.json({
      sessionId,
      cancelled: this.streamingService.cancelSession(sessionId),
    });
  }

  @Get('stream/health')
  health() {
    return this.streamingService.getHealth();
  }
}
