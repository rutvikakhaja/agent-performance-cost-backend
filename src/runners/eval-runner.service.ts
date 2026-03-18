import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { v4 as uuidv4 } from 'uuid';
import {
  EvalCase,
  EvalResult,
  EvalRunReport,
  CategoryScore,
  EvalCategory,
  ScoreDimension,
  RegressionInfo,
} from '../evaluation/evaluation.interface';
import { EvalStorageService } from './eval-storage.service';
import { GEvalScorer } from '../scorers/geval.scorer';
import { RAGASScorer } from '../scorers/ragas.scorer';

// ── Config ────────────────────────────────────────────────────────────────────

const SCORE_WEIGHTS = {
  correctness: 0.40,
  relevance:   0.25,
  faithfulness: 0.20,
  coherence:   0.15,
};

const PASS_THRESHOLD        = 0.85;  // Q1 target
const REGRESSION_THRESHOLD  = 0.03;  // 3% drop = regression
const MAX_CONCURRENCY       = 3;     // parallel eval cases

@Injectable()
export class EvalRunner {
  private readonly logger = new Logger(EvalRunner.name);
  private readonly openai: OpenAI;

  constructor(
    private config: ConfigService,
    private geval: GEvalScorer,
    private ragas: RAGASScorer,
    private storage: EvalStorageService,
  ) {
    this.openai = new OpenAI({ 
      baseURL: this.config.get<string>('baseUrl'),
      apiKey: this.config.get<string>('openaiApiKey'),
    });
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Run a full evaluation suite
  // ────────────────────────────────────────────────────────────────────────────

  async runEvaluation(
    cases: EvalCase[],
    options: { version?: string; model?: string; onProgress?: (done: number, total: number) => void },
  ): Promise<EvalRunReport> {
    const runId   = uuidv4();
    const version = options.version ?? `run-${Date.now()}`;
    const model   = options.model ?? this.config.get('defaultModel') ?? 'openrouter/hunter-alpha';
    const startedAt = Date.now();

    this.logger.log(`[${runId}] Starting eval run: ${cases.length} cases, model=${model}, version=${version}`);

    // ── Run cases with concurrency limit ─────────────────────────────────────
    const results: EvalResult[] = [];
    let completed = 0;

    for (let i = 0; i < cases.length; i += MAX_CONCURRENCY) {
      const batch = cases.slice(i, i + MAX_CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map((c) => this.runSingleCase(c, runId, model)),
      );
      results.push(...batchResults);
      completed += batch.length;
      options.onProgress?.(completed, cases.length);
      this.logger.log(`[${runId}] Progress: ${completed}/${cases.length}`);
    }

    // ── Aggregate ─────────────────────────────────────────────────────────────
    const report = this.aggregateResults(runId, version, startedAt, results);

    // ── Regression check vs prior run ─────────────────────────────────────────
    const priorRun = await this.storage.getLatestRun();
    if (priorRun && priorRun.runId !== runId) {
      report.regression = this.detectRegression(report, priorRun);
      if (report.regression.isRegression) {
        this.logger.warn(
          `[${runId}] ⚠️ REGRESSION DETECTED: ${report.regression.delta.toFixed(3)} drop in avgOverall vs ${priorRun.version}`,
        );
      }
    }

    // ── Persist ───────────────────────────────────────────────────────────────
    await this.storage.saveRun(report);

    this.logger.log(
      `[${runId}] Eval complete: passRate=${(report.passRate * 100).toFixed(1)}% avgOverall=${report.avgOverall.toFixed(3)}`,
    );

    return report;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Run a single eval case
  // ────────────────────────────────────────────────────────────────────────────

  private async runSingleCase(
    evalCase: EvalCase,
    runId: string,
    model: string,
  ): Promise<EvalResult> {
    const t0 = Date.now();
    this.logger.debug(`[${runId}] Evaluating case: ${evalCase.id}`);

    // ── 1. Get LLM response ──────────────────────────────────────────────────
    let actualOutput = '';
    let fromCache = false;

    try {
      const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
        { role: 'system', content: 'You are a helpful, accurate, and concise AI assistant.' },
        { role: 'user', content: evalCase.input },
      ];

      // Inject context for retrieval cases
      if (evalCase.context?.length) {
        messages[0].content +=
          `\n\nContext:\n${evalCase.context.map((c, i) => `[${i + 1}] ${c}`).join('\n')}`;
      }

      const completion = await this.openai.chat.completions.create({
        model,
        messages,
        temperature: 0.1,   // low temp for eval consistency
        max_tokens: 512,
      });

      actualOutput = completion.choices[0]?.message?.content ?? '';
    } catch (err: any) {
      this.logger.error(`Case ${evalCase.id} LLM call failed: ${err.message}`);
      actualOutput = '[LLM call failed]';
    }

    const latencyMs = Date.now() - t0;

    // ── 2. Score with G-Eval ─────────────────────────────────────────────────
    const gevalScores = await this.geval.score({
      input: evalCase.input,
      actualOutput,
      expectedOutput: evalCase.expectedOutput,
    });

    // ── 3. Score with RAGAS (only for retrieval cases with context) ───────────
    let faithfulness = 0;
    const dimensions: ScoreDimension[] = [
      gevalScores.correctness,
      gevalScores.relevance,
      gevalScores.coherence,
    ];

    if (evalCase.context?.length) {
      const ragasScores = await this.ragas.score({
        input: evalCase.input,
        actualOutput,
        context: evalCase.context,
      });
      faithfulness = ragasScores.faithfulness.score;
      dimensions.push(ragasScores.faithfulness, ragasScores.contextPrecision);
    } else {
      // For non-retrieval cases, faithfulness = correctness (proxy)
      faithfulness = gevalScores.correctness.score;
    }

    // ── 4. Weighted overall score ─────────────────────────────────────────────
    const overall =
      gevalScores.correctness.score * SCORE_WEIGHTS.correctness +
      gevalScores.relevance.score   * SCORE_WEIGHTS.relevance +
      faithfulness                  * SCORE_WEIGHTS.faithfulness +
      gevalScores.coherence.score   * SCORE_WEIGHTS.coherence;

    return {
      caseId: evalCase.id,
      runId,
      timestamp: Date.now(),
      input: evalCase.input,
      actualOutput,
      expectedOutput: evalCase.expectedOutput,
      context: evalCase.context,
      correctness: gevalScores.correctness.score,
      relevance: gevalScores.relevance.score,
      faithfulness,
      coherence: gevalScores.coherence.score,
      overall,
      dimensions,
      passed: overall >= PASS_THRESHOLD,
      latencyMs,
      fromCache,
      model,
      evaluatorModel: this.geval.getEvaluatorModel(),
    };
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Aggregate results into a run report
  // ────────────────────────────────────────────────────────────────────────────

  private aggregateResults(
    runId: string,
    version: string,
    startedAt: number,
    results: EvalResult[],
  ): EvalRunReport {
    const n = results.length;
    const passed = results.filter((r) => r.passed).length;

    const avg = (key: keyof EvalResult) =>
      results.reduce((sum, r) => sum + (r[key] as number), 0) / n;

    // Per-category breakdown
    const categories = [...new Set(results.map((r) => {
      // Map caseId prefix back to category (e.g. factual-001 → factual)
      return r.caseId.split('-')[0] as EvalCategory;
    }))];

    const categoryBreakdown: Record<EvalCategory, CategoryScore> = {} as any;
    for (const cat of categories) {
      const catResults = results.filter((r) => r.caseId.startsWith(cat));
      categoryBreakdown[cat] = {
        category: cat,
        total: catResults.length,
        passed: catResults.filter((r) => r.passed).length,
        avgOverall: catResults.reduce((s, r) => s + r.overall, 0) / catResults.length,
      };
    }

    return {
      runId,
      version,
      startedAt,
      completedAt: Date.now(),
      durationMs: Date.now() - startedAt,
      totalCases: n,
      passedCases: passed,
      failedCases: n - passed,
      passRate: passed / n,
      avgCorrectness: avg('correctness'),
      avgRelevance: avg('relevance'),
      avgFaithfulness: avg('faithfulness'),
      avgCoherence: avg('coherence'),
      avgOverall: avg('overall'),
      categoryBreakdown,
      results,
    };
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Regression detection
  // ────────────────────────────────────────────────────────────────────────────

  private detectRegression(current: EvalRunReport, prior: EvalRunReport): RegressionInfo {
    const delta = current.avgOverall - prior.avgOverall;
    return {
      priorRunId: prior.runId,
      priorVersion: prior.version,
      priorAvgOverall: prior.avgOverall,
      currentAvgOverall: current.avgOverall,
      delta,
      isRegression: delta < -REGRESSION_THRESHOLD,
      regressionThreshold: REGRESSION_THRESHOLD,
    };
  }
}
