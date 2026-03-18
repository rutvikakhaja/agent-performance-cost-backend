import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { StreamRequestDto } from './stream-request.dto';
import { SemanticCacheService } from '../cache/semantic-cache.service';
import { TokenUsage } from '../cache/cache-entry.interface';

import fetch, { Headers, Request, Response } from 'node-fetch';
// main.ts — add this at the very top, before all other imports
import { FormData, File, Blob } from 'formdata-node';

Object.assign(global, {
  fetch,
  Headers,
  Request,
  Response,
  FormData,
  File,
  Blob,
});
// globalThis.fetch = fetch as any;

// Cost per 1K tokens — kept here so the done-event always has cost data
const COST_PER_1K_PROMPT     = 0.00015;  // gpt-4o-mini input
const COST_PER_1K_COMPLETION = 0.0006;   // gpt-4o-mini output

interface ActiveSession {
  sessionId: string;
  startTime: number;
  cancelled: boolean;
  tokenCount: number;
}

export interface StreamResult {
  fromCache: boolean;
  similarity?: number;
  savedTokens?: number;
  savedCostUsd?: number;
  tokenUsage?: TokenUsage;      // full TokenUsage including estimatedCostUsd
}

@Injectable()
export class StreamingService {
  private readonly logger = new Logger(StreamingService.name);
  private readonly openai: OpenAI;
  private readonly activeSessions = new Map<string, ActiveSession>();

  constructor(
    private config: ConfigService,
    private semanticCache: SemanticCacheService,
  ) {
    this.openai = new OpenAI({
      baseURL: this.config.get<string>('baseUrl'),
      apiKey: this.config.get<string>('openaiApiKey'),
    });
  }

  async streamLLMResponse(
    sessionId: string,
    dto: StreamRequestDto,
    onToken: (token: string) => void,
  ): Promise<StreamResult> {
    const session: ActiveSession = {
      sessionId, startTime: Date.now(), cancelled: false, tokenCount: 0,
    };
    this.activeSessions.set(sessionId, session);

    try {
      const cacheResult = await this.semanticCache.lookup(dto.prompt, dto.history);

      if (cacheResult.hit) {
        this.logger.log(
          `[${sessionId}] CACHE HIT sim=${cacheResult.similarity.toFixed(4)} savedTokens=${cacheResult.savedTokens}`,
        );
        await this.streamCachedResponse(session, cacheResult.entry.response, onToken);
        return {
          fromCache: true,
          similarity: cacheResult.similarity,
          savedTokens: cacheResult.savedTokens,
          savedCostUsd: cacheResult.savedCostUsd,
        };
      }

      this.logger.log(`[${sessionId}] CACHE MISS → live LLM`);

      const { fullResponse, tokenUsage } = await this.streamFromLLM(session, dto, onToken);

      if (fullResponse && tokenUsage) {
        // Pass the raw (no estimatedCost) usage to cache store — it recalculates internally
        this.semanticCache
          .store(
            dto.prompt, fullResponse,
            { promptTokens: tokenUsage.promptTokens, completionTokens: tokenUsage.completionTokens, totalTokens: tokenUsage.totalTokens },
            dto.model ?? 'gpt-4o-mini',
            dto.history,
          )
          .catch((err) => this.logger.warn(`Cache store failed: ${err.message}`));
      }

      return { fromCache: false, tokenUsage: tokenUsage ?? undefined };
    } finally {
      this.activeSessions.delete(sessionId);
    }
  }

  // ── FIX 1: usage chunk arrives AFTER finish_reason='stop' chunk ─────────────
  // The OpenAI streaming protocol sends usage on a separate final chunk where
  // choices=[] and finish_reason is absent. We must NOT break on finish_reason
  // before reading that chunk. Instead: iterate until the stream is fully done,
  // collecting usage whenever it appears on any chunk.
  private async streamFromLLM(
    session: ActiveSession,
    dto: StreamRequestDto,
    onToken: (token: string) => void,
  ): Promise<{ fullResponse: string; tokenUsage: TokenUsage | null }> {
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      { role: 'system', content: dto.systemPrompt ?? 'You are a helpful, concise AI assistant.' },
      ...(dto.history ?? []),
      { role: 'user', content: dto.prompt },
    ];

    const stream = await this.openai.chat.completions.create({
      model: dto.model ?? 'gpt-4o-mini',
      messages,
      stream: true,
      stream_options: { include_usage: true },
      temperature: dto.temperature ?? 0.7,
      max_tokens: dto.maxTokens ?? 2048,
    });

    let fullResponse = '';
    let rawUsage: OpenAI.CompletionUsage | null = null;

    for await (const chunk of stream) {
      // Cancellation check
      if (session.cancelled) { stream.controller.abort(); break; }

      // Accumulate token deltas
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) {
        session.tokenCount++;
        fullResponse += delta;
        onToken(delta);
      }

      // FIX: collect usage from ANY chunk (it arrives on the last chunk
      // which has choices=[] — do NOT break early on finish_reason)
      if (chunk.usage) {
        rawUsage = chunk.usage;
        this.logger.debug(
          `[${session.sessionId}] Usage chunk received: prompt=${rawUsage.prompt_tokens} completion=${rawUsage.completion_tokens}`,
        );
      }

      // NOTE: we do NOT break on finish_reason here — let the async iterator
      // run to natural completion so the usage chunk is never skipped.
    }

    // FIX 2: calculate estimatedCostUsd here so it's available in StreamResult
    // and gets included in the SSE 'done' event sent to the frontend.
    let tokenUsage: TokenUsage | null = null;
    if (rawUsage) {
      const estimatedCostUsd =
        (rawUsage.prompt_tokens     / 1000) * COST_PER_1K_PROMPT +
        (rawUsage.completion_tokens / 1000) * COST_PER_1K_COMPLETION;

      tokenUsage = {
        promptTokens: rawUsage.prompt_tokens,
        completionTokens: rawUsage.completion_tokens,
        totalTokens: rawUsage.total_tokens,
        estimatedCostUsd,
      };

      this.logger.log(
        `[${session.sessionId}] Token usage: prompt=${tokenUsage.promptTokens} ` +
        `completion=${tokenUsage.completionTokens} total=${tokenUsage.totalTokens} ` +
        `cost=$${tokenUsage.estimatedCostUsd.toFixed(6)}`,
      );
    } else {
      // Fallback: estimate from streamed token count when OpenAI doesn't return usage
      // (e.g. when stream was cancelled mid-way)
      this.logger.warn(`[${session.sessionId}] No usage chunk received — estimating from token count`);
      const estimated = session.tokenCount;
      const estimatedCostUsd = (estimated / 1000) * COST_PER_1K_COMPLETION;
      tokenUsage = {
        promptTokens: 0,
        completionTokens: estimated,
        totalTokens: estimated,
        estimatedCostUsd,
      };
    }

    return { fullResponse, tokenUsage };
  }

  private async streamCachedResponse(
    session: ActiveSession,
    response: string,
    onToken: (token: string) => void,
  ): Promise<void> {
    const chunks = response.match(/\S+\s*/g) ?? [];
    for (const chunk of chunks) {
      if (session.cancelled) break;
      session.tokenCount++;
      onToken(chunk);
      await new Promise((r) => setTimeout(r, 8));
    }
  }

  cancelSession(sessionId: string): boolean {
    const s = this.activeSessions.get(sessionId);
    if (!s) return false;
    s.cancelled = true;
    return true;
  }

  getHealth() {
    return {
      status: 'ok',
      activeSessions: this.activeSessions.size,
      sessions: Array.from(this.activeSessions.values()).map((s) => ({
        sessionId: s.sessionId, durationMs: Date.now() - s.startTime, tokenCount: s.tokenCount,
      })),
    };
  }
}
