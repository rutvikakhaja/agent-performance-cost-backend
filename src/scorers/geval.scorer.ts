import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { ScoreDimension } from '../evaluation/evaluation.interface';

export interface GEvalInput {
  input: string;
  actualOutput: string;
  expectedOutput?: string;
}

export interface GEvalScores {
  correctness: ScoreDimension;
  relevance: ScoreDimension;
  coherence: ScoreDimension;
}

/**
 * G-Eval Scorer
 *
 * Uses an LLM-as-judge pattern with chain-of-thought reasoning.
 * Each dimension is scored independently using a structured prompt
 * that asks the evaluator to: reason step-by-step, then output a score.
 *
 * Reference: "G-Eval: NLG Evaluation using GPT-4 with Better Human Alignment"
 * (Liu et al., 2023)
 */
@Injectable()
export class GEvalScorer {
  private readonly logger = new Logger(GEvalScorer.name);
  private readonly openai: OpenAI;
  private readonly evaluatorModel: string;

  // Pass threshold per dimension
  static readonly PASS_THRESHOLD = 0.85;

  constructor(private config: ConfigService) {
    this.openai = new OpenAI({ 
      baseURL: this.config.get<string>('baseUrl'),
      apiKey: this.config.get<string>('openaiApiKey'),
    });
    this.evaluatorModel = this.config.get('evalModel') ?? 'openrouter/hunter-alpha';
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Public: Score all G-Eval dimensions
  // ────────────────────────────────────────────────────────────────────────────

  async score(input: GEvalInput): Promise<GEvalScores> {
    const [correctness, relevance, coherence] = await Promise.all([
      this.scoreCorrectness(input),
      this.scoreRelevance(input),
      this.scoreCoherence(input),
    ]);

    return { correctness, relevance, coherence };
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Correctness
  // Measures factual accuracy vs expected output (or internal knowledge)
  // ────────────────────────────────────────────────────────────────────────────

  private async scoreCorrectness(input: GEvalInput): Promise<ScoreDimension> {
    const referenceClause = input.expectedOutput
      ? `Reference Answer: ${input.expectedOutput}`
      : `(No reference answer provided — evaluate based on factual correctness alone)`;

    const prompt = `You are an expert evaluator assessing the factual correctness of an AI assistant's response.

Task: Score the CORRECTNESS of the actual output compared to the reference answer.

Question: ${input.input}
${referenceClause}
Actual Output: ${input.actualOutput}

Evaluation Criteria:
- Does the actual output contain factually accurate information?
- Does it align with the reference answer (if provided)?
- Are there any factual errors, hallucinations, or misleading statements?

Instructions:
1. Think step-by-step about each factual claim in the actual output
2. Compare each claim to the reference answer or your knowledge
3. Identify any errors or missing critical information
4. Output ONLY a JSON object in this exact format (no markdown, no explanation after):

{"score": <number 0.0-1.0>, "rationale": "<one sentence explanation>"}

Score meaning: 1.0 = perfectly correct, 0.85 = mostly correct with minor gaps, 0.5 = partially correct, 0.0 = factually wrong`;

    return this.callEvaluator('correctness', prompt);
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Relevance
  // Measures whether the response addresses the actual question asked
  // ────────────────────────────────────────────────────────────────────────────

  private async scoreRelevance(input: GEvalInput): Promise<ScoreDimension> {
    const prompt = `You are an expert evaluator assessing the relevance of an AI assistant's response.

Task: Score the RELEVANCE of the actual output to the input question.

Question: ${input.input}
Actual Output: ${input.actualOutput}

Evaluation Criteria:
- Does the response directly address what was asked?
- Is the content on-topic and useful?
- Does it avoid unnecessary tangents or irrelevant information?
- Is the level of detail appropriate for the question?

Instructions:
1. Identify the core intent of the question
2. Assess how directly the response addresses that intent
3. Check for off-topic content or missing key points
4. Output ONLY a JSON object in this exact format (no markdown):

{"score": <number 0.0-1.0>, "rationale": "<one sentence explanation>"}

Score meaning: 1.0 = perfectly relevant and complete, 0.85 = relevant with minor gaps, 0.5 = partially relevant, 0.0 = completely off-topic`;

    return this.callEvaluator('relevance', prompt);
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Coherence
  // Measures logical structure, clarity, and flow of the response
  // ────────────────────────────────────────────────────────────────────────────

  private async scoreCoherence(input: GEvalInput): Promise<ScoreDimension> {
    const prompt = `You are an expert evaluator assessing the coherence of an AI assistant's response.

Task: Score the COHERENCE of the actual output.

Question: ${input.input}
Actual Output: ${input.actualOutput}

Evaluation Criteria:
- Is the response logically structured and easy to follow?
- Are ideas presented in a clear, organized manner?
- Is there good flow between sentences and paragraphs?
- Is the language clear and unambiguous?

Instructions:
1. Read the response as a whole
2. Assess the logical flow and structure
3. Identify any confusing or contradictory parts
4. Output ONLY a JSON object in this exact format (no markdown):

{"score": <number 0.0-1.0>, "rationale": "<one sentence explanation>"}

Score meaning: 1.0 = exceptionally clear and well-structured, 0.85 = clear with minor issues, 0.5 = somewhat unclear, 0.0 = incoherent`;

    return this.callEvaluator('coherence', prompt);
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Internal: Call evaluator LLM and parse JSON score
  // ────────────────────────────────────────────────────────────────────────────

  private async callEvaluator(dimension: string, prompt: string): Promise<ScoreDimension> {
    try {
      const response = await this.openai.chat.completions.create({
        model: this.evaluatorModel,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0,          // deterministic scoring
        max_tokens: 200,
        response_format: { type: 'json_object' },
      });

      const content = response.choices[0]?.message?.content ?? '{}';
      const parsed = JSON.parse(content);

      const score = Math.max(0, Math.min(1, parseFloat(parsed.score ?? '0')));
      const rationale = parsed.rationale ?? 'No rationale provided';

      return {
        name: dimension,
        score,
        rationale,
        passed: score >= GEvalScorer.PASS_THRESHOLD,
      };
    } catch (err: any) {
      this.logger.error(`G-Eval ${dimension} scoring failed: ${err.message}`);
      return {
        name: dimension,
        score: 0,
        rationale: `Scoring failed: ${err.message}`,
        passed: false,
      };
    }
  }

  getEvaluatorModel(): string {
    return this.evaluatorModel;
  }
}
