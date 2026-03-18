// ── Eval Dataset ─────────────────────────────────────────────────────────────

export interface EvalCase {
  id: string;
  category: EvalCategory;
  input: string;                    // User query
  expectedOutput?: string;          // Ground-truth reference answer
  context?: string[];               // Retrieved docs (for RAGAS faithfulness)
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export type EvalCategory =
  | 'factual'
  | 'reasoning'
  | 'retrieval'
  | 'summarization'
  | 'code'
  | 'general';

// ── Individual Scores ─────────────────────────────────────────────────────────

export interface ScoreDimension {
  name: string;
  score: number;           // 0.0 – 1.0
  rationale: string;       // LLM-generated explanation
  passed: boolean;         // score >= threshold for this dimension
}

export interface EvalResult {
  caseId: string;
  runId: string;
  timestamp: number;
  input: string;
  actualOutput: string;
  expectedOutput?: string;
  context?: string[];

  // Scores
  correctness: number;     // G-Eval: factual accuracy
  relevance: number;       // G-Eval: stays on topic
  faithfulness: number;    // RAGAS: grounded in context (0–1)
  coherence: number;       // G-Eval: logical flow
  overall: number;         // Weighted composite

  dimensions: ScoreDimension[];
  passed: boolean;         // overall >= PASS_THRESHOLD (0.85)

  // Meta
  latencyMs: number;
  fromCache: boolean;
  model: string;
  evaluatorModel: string;
}

// ── Run-level Aggregates ──────────────────────────────────────────────────────

export interface EvalRunReport {
  runId: string;
  version: string;          // Git SHA or semver tag
  startedAt: number;
  completedAt: number;
  durationMs: number;

  totalCases: number;
  passedCases: number;
  failedCases: number;
  passRate: number;         // 0–1

  // Aggregate scores
  avgCorrectness: number;
  avgRelevance: number;
  avgFaithfulness: number;
  avgCoherence: number;
  avgOverall: number;

  // Per-category breakdown
  categoryBreakdown: Record<EvalCategory, CategoryScore>;

  // Individual results
  results: EvalResult[];

  // Regression vs prior run
  regression?: RegressionInfo;
}

export interface CategoryScore {
  category: EvalCategory;
  total: number;
  passed: number;
  avgOverall: number;
}

export interface RegressionInfo {
  priorRunId: string;
  priorVersion: string;
  priorAvgOverall: number;
  currentAvgOverall: number;
  delta: number;           // positive = improvement
  isRegression: boolean;   // delta < -REGRESSION_THRESHOLD
  regressionThreshold: number;
}

// ── Version Comparison ────────────────────────────────────────────────────────

export interface VersionComparison {
  baseRunId: string;
  headRunId: string;
  baseVersion: string;
  headVersion: string;
  deltaCorrectness: number;
  deltaRelevance: number;
  deltaFaithfulness: number;
  deltaOverall: number;
  improved: string[];      // case IDs that improved
  regressed: string[];     // case IDs that regressed
  unchanged: string[];
}

// ── Score Trend ───────────────────────────────────────────────────────────────

export interface ScoreTrendPoint {
  runId: string;
  version: string;
  timestamp: number;
  avgCorrectness: number;
  avgRelevance: number;
  avgFaithfulness: number;
  avgOverall: number;
  passRate: number;
}
