import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Query,
  Res,
  Logger,
  HttpCode,
} from '@nestjs/common';
import { Response } from 'express';
import { EvalRunner } from '../runners/eval-runner.service';
import { EvalStorageService } from '../runners/eval-storage.service';
import { DEFAULT_EVAL_DATASET, getDatasetByCategory } from '../datasets/default-dataset';
import { RunEvalDto } from './run-eval.dto';

@Controller('eval')
export class EvaluationController {
  private readonly logger = new Logger(EvaluationController.name);

  // Track active runs for SSE progress streaming
  private activeRuns = new Map<string, { done: number; total: number; status: string }>();

  constructor(
    private readonly runner: EvalRunner,
    private readonly storage: EvalStorageService,
  ) {}

  // ── POST /eval/run ─────────────────────────────────────────────────────────
  /**
   * Start a new evaluation run.
   * Optionally filter by category or case IDs.
   * Returns the full EvalRunReport when complete.
   */
  @Post('run')
  @HttpCode(200)
  async runEval(@Body() dto: RunEvalDto) {
    let cases = DEFAULT_EVAL_DATASET;

    if (dto.category) {
      cases = getDatasetByCategory(dto.category);
    }
    if (dto.caseIds?.length) {
      cases = cases.filter((c) => dto.caseIds!.includes(c.id));
    }
    if (dto.limit) {
      cases = cases.slice(0, dto.limit);
    }

    this.logger.log(`Running eval: ${cases.length} cases, version=${dto.version ?? 'untagged'}`);

    const report = await this.runner.runEvaluation(cases, {
      version: dto.version,
      model: dto.model,
      onProgress: (done, total) => {
        // Could emit to SSE here for live progress
        this.logger.debug(`Eval progress: ${done}/${total}`);
      },
    });

    return report;
  }

  // ── GET /eval/run/:runId ───────────────────────────────────────────────────
  @Get('run/:runId')
  async getRun(@Param('runId') runId: string) {
    const run = await this.storage.getRun(runId);
    if (!run) return { error: 'Run not found', runId };
    return run;
  }

  // ── GET /eval/runs ─────────────────────────────────────────────────────────
  @Get('runs')
  async getAllRuns(@Query('limit') limit = '20') {
    const runs = await this.storage.getAllRuns(parseInt(limit));
    // Return summary (no results array for list view)
    return runs.map(({ results: _, ...summary }) => summary);
  }

  // ── GET /eval/latest ───────────────────────────────────────────────────────
  @Get('latest')
  async getLatest() {
    const run = await this.storage.getLatestRun();
    if (!run) return { message: 'No runs found. POST /eval/run to start.' };
    return run;
  }

  // ── GET /eval/trend ────────────────────────────────────────────────────────
  /**
   * Score trend over time — used for the chart in the frontend.
   */
  @Get('trend')
  async getTrend(@Query('limit') limit = '20') {
    return this.storage.getTrend(parseInt(limit));
  }

  // ── GET /eval/compare ─────────────────────────────────────────────────────
  /**
   * Compare two run versions side-by-side.
   * GET /eval/compare?base=<runId>&head=<runId>
   */
  @Get('compare')
  async compare(@Query('base') baseRunId: string, @Query('head') headRunId: string) {
    if (!baseRunId || !headRunId) {
      return { error: 'Provide both ?base=<runId>&head=<runId>' };
    }
    const comparison = await this.storage.compareVersions(baseRunId, headRunId);
    if (!comparison) return { error: 'One or both runs not found' };
    return comparison;
  }

  // ── GET /eval/ci-report ────────────────────────────────────────────────────
  /**
   * CI-friendly plain-text report for the latest run.
   * Returns non-zero exit text if regression detected.
   * Usage: curl /eval/ci-report | grep "PASS\|FAIL"
   */
  @Get('ci-report')
  async ciReport(@Res() res: Response) {
    const run = await this.storage.getLatestRun();

    if (!run) {
      res.status(404).send('NO_RUNS_FOUND\nRun POST /eval/run first.');
      return;
    }

    const passed = run.passRate >= 0.85;
    const regression = run.regression?.isRegression ?? false;

    const lines = [
      '═'.repeat(60),
      `EVAL RUN: ${run.runId.slice(0, 8)} | VERSION: ${run.version}`,
      '═'.repeat(60),
      `STATUS:      ${passed && !regression ? '✅ PASS' : '❌ FAIL'}`,
      `Pass Rate:   ${(run.passRate * 100).toFixed(1)}% (${run.passedCases}/${run.totalCases}) [target ≥ 85%]`,
      `Correctness: ${(run.avgCorrectness * 100).toFixed(1)}%`,
      `Relevance:   ${(run.avgRelevance * 100).toFixed(1)}%`,
      `Faithfulness:${(run.avgFaithfulness * 100).toFixed(1)}%`,
      `Coherence:   ${(run.avgCoherence * 100).toFixed(1)}%`,
      `Overall:     ${(run.avgOverall * 100).toFixed(1)}%`,
      `Duration:    ${(run.durationMs / 1000).toFixed(1)}s`,
      '',
      '── Category Breakdown ──────────────────────────────────',
      ...Object.values(run.categoryBreakdown).map(
        (c) => `  ${c.category.padEnd(16)} ${c.passed}/${c.total} passed  avg=${(c.avgOverall * 100).toFixed(1)}%`,
      ),
    ];

    if (regression) {
      lines.push('');
      lines.push(`⚠️  REGRESSION: ${(run.regression!.delta * 100).toFixed(2)}% drop vs ${run.regression!.priorVersion}`);
    }

    if (!passed) {
      lines.push('');
      lines.push('── Failed Cases ─────────────────────────────────────────');
      run.results
        .filter((r) => !r.passed)
        .forEach((r) => {
          lines.push(`  [FAIL] ${r.caseId} overall=${(r.overall * 100).toFixed(1)}%`);
        });
    }

    lines.push('═'.repeat(60));

    const statusCode = passed && !regression ? 200 : 422;
    res.status(statusCode).type('text/plain').send(lines.join('\n'));
  }

  // ── GET /eval/dataset ──────────────────────────────────────────────────────
  @Get('dataset')
  getDataset(@Query('category') category?: string) {
    const cases = category ? getDatasetByCategory(category) : DEFAULT_EVAL_DATASET;
    return {
      total: cases.length,
      categories: [...new Set(cases.map((c) => c.category))],
      cases,
    };
  }
}
