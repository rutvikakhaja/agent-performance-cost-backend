import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, RedisClientType } from 'redis';
import {
  EvalRunReport,
  ScoreTrendPoint,
  VersionComparison,
} from '../evaluation/evaluation.interface';

const RUNS_KEY      = 'eval:runs';         // Sorted set: runId → timestamp
const RUN_PREFIX    = 'eval:run:';         // String: full EvalRunReport JSON
const TREND_KEY     = 'eval:trend';        // List: ScoreTrendPoint[]
const MAX_TREND_LEN = 50;                  // Keep last 50 runs in trend

@Injectable()
export class EvalStorageService implements OnModuleDestroy {
  private readonly logger = new Logger(EvalStorageService.name);
  private redis: RedisClientType;
  private connected = false;

  // In-memory fallback when Redis unavailable
  private memoryStore: Map<string, EvalRunReport> = new Map();
  private memoryTrend: ScoreTrendPoint[] = [];

  constructor(private config: ConfigService) {
    this.initRedis();
  }

  private async initRedis() {
    const url = this.config.get<string>('redisUrl') ?? 'redis://localhost:6379';
    this.redis = createClient({ url }) as RedisClientType;
    this.redis.on('error', () => { this.connected = false; });
    this.redis.on('connect', () => { this.connected = true; });
    try {
      await this.redis.connect();
    } catch {
      this.logger.warn('Redis not available — eval storage using in-memory fallback');
    }
  }

  async onModuleDestroy() {
    if (this.connected) await this.redis.quit();
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Save
  // ────────────────────────────────────────────────────────────────────────────

  async saveRun(report: EvalRunReport): Promise<void> {
    // Always save in memory
    this.memoryStore.set(report.runId, report);

    const trendPoint: ScoreTrendPoint = {
      runId: report.runId,
      version: report.version,
      timestamp: report.completedAt,
      avgCorrectness: report.avgCorrectness,
      avgRelevance: report.avgRelevance,
      avgFaithfulness: report.avgFaithfulness,
      avgOverall: report.avgOverall,
      passRate: report.passRate,
    };
    this.memoryTrend.push(trendPoint);
    if (this.memoryTrend.length > MAX_TREND_LEN) {
      this.memoryTrend = this.memoryTrend.slice(-MAX_TREND_LEN);
    }

    if (!this.connected) return;

    try {
      // Store full report
      await this.redis.set(
        `${RUN_PREFIX}${report.runId}`,
        JSON.stringify(report),
        { EX: 90 * 24 * 3600 }, // 90-day retention
      );

      // Add to sorted set index
      await this.redis.zAdd(RUNS_KEY, {
        score: report.completedAt,
        value: report.runId,
      });

      // Add to trend list
      await this.redis.lPush(TREND_KEY, JSON.stringify(trendPoint));
      await this.redis.lTrim(TREND_KEY, 0, MAX_TREND_LEN - 1);
    } catch (err: any) {
      this.logger.error(`Failed to save eval run to Redis: ${err.message}`);
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Retrieve
  // ────────────────────────────────────────────────────────────────────────────

  async getRun(runId: string): Promise<EvalRunReport | null> {
    // Try memory first
    if (this.memoryStore.has(runId)) return this.memoryStore.get(runId)!;

    if (!this.connected) return null;
    try {
      const raw = await this.redis.get(`${RUN_PREFIX}${runId}`);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch { return null; }
  }

  async getLatestRun(): Promise<EvalRunReport | null> {
    // Memory store — get most recent by completedAt
    if (this.memoryStore.size > 0) {
      const sorted = [...this.memoryStore.values()].sort((a, b) => b.completedAt - a.completedAt);
      return sorted[0];
    }

    if (!this.connected) return null;
    try {
      const ids = await this.redis.zRange(RUNS_KEY, -1, -1);
      if (!ids.length) return null;
      return this.getRun(ids[0]);
    } catch { return null; }
  }

  async getAllRuns(limit = 20): Promise<EvalRunReport[]> {
    if (!this.connected) {
      const sorted = [...this.memoryStore.values()]
        .sort((a, b) => b.completedAt - a.completedAt)
        .slice(0, limit);
      return sorted;
    }

    try {
      const ids = await this.redis.zRange(RUNS_KEY, 0, -1, { REV: true });
      const limited = ids.slice(0, limit);
      const runs = await Promise.all(limited.map((id) => this.getRun(id)));
      return runs.filter(Boolean) as EvalRunReport[];
    } catch { return []; }
  }

  async getTrend(limit = 20): Promise<ScoreTrendPoint[]> {
    if (!this.connected) {
      return this.memoryTrend.slice(-limit).reverse();
    }
    try {
      const raw = await this.redis.lRange(TREND_KEY, 0, limit - 1);
      return raw.map((r) => JSON.parse(r));
    } catch { return []; }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Version Comparison
  // ────────────────────────────────────────────────────────────────────────────

  async compareVersions(baseRunId: string, headRunId: string): Promise<VersionComparison | null> {
    const [base, head] = await Promise.all([this.getRun(baseRunId), this.getRun(headRunId)]);
    if (!base || !head) return null;

    const baseMap = new Map(base.results.map((r) => [r.caseId, r]));
    const headMap = new Map(head.results.map((r) => [r.caseId, r]));
    const allIds = new Set([...baseMap.keys(), ...headMap.keys()]);

    const improved: string[] = [];
    const regressed: string[] = [];
    const unchanged: string[] = [];

    for (const id of allIds) {
      const b = baseMap.get(id)?.overall ?? 0;
      const h = headMap.get(id)?.overall ?? 0;
      const delta = h - b;
      if (delta > 0.05)       improved.push(id);
      else if (delta < -0.05) regressed.push(id);
      else                    unchanged.push(id);
    }

    return {
      baseRunId,
      headRunId,
      baseVersion: base.version,
      headVersion: head.version,
      deltaCorrectness: head.avgCorrectness - base.avgCorrectness,
      deltaRelevance:   head.avgRelevance   - base.avgRelevance,
      deltaFaithfulness: head.avgFaithfulness - base.avgFaithfulness,
      deltaOverall:     head.avgOverall     - base.avgOverall,
      improved,
      regressed,
      unchanged,
    };
  }
}
