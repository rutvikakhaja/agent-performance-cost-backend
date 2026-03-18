import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { ScoreDimension } from '../evaluation/evaluation.interface';

export interface RAGASInput {
  input: string;
  actualOutput: string;
  context: string[];          // Retrieved document chunks
}

export interface RAGASScores {
  faithfulness: ScoreDimension;
  contextPrecision: ScoreDimension;
}

/**
 * RAGAS-inspired Scorer
 *
 * Implements two key RAGAS metrics:
 *
 * 1. FAITHFULNESS — Are all claims in the answer supported by the context?
 *    Method: Extract claims from answer → verify each claim against context.
 *    Score = verified_claims / total_claims
 *
 * 2. CONTEXT PRECISION — Is the retrieved context actually useful for the answer?
 *    Method: Score how relevant each context chunk is to the question.
 *    Score = relevant_chunks / total_chunks
 *
 * Reference: "RAGAS: Automated Evaluation of Retrieval Augmented Generation"
 * (Es et al., 2023)
 */
@Injectable()
export class RAGASScorer {
  private readonly logger = new Logger(RAGASScorer.name);
  private readonly openai: OpenAI;
  private readonly evaluatorModel: string;

  static readonly PASS_THRESHOLD = 0.85;

  constructor(private config: ConfigService) {
    this.openai = new OpenAI({ 
      baseURL: this.config.get<string>('baseUrl'),
      apiKey: this.config.get<string>('openaiApiKey'),
    });
    this.evaluatorModel = config.get('EVAL_MODEL') ?? 'openrouter/hunter-alpha';
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Public: Score all RAGAS dimensions
  // ────────────────────────────────────────────────────────────────────────────

  async score(input: RAGASInput): Promise<RAGASScores> {
    const [faithfulness, contextPrecision] = await Promise.all([
      this.scoreFaithfulness(input),
      this.scoreContextPrecision(input),
    ]);

    return { faithfulness, contextPrecision };
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Faithfulness
  // Every claim in the answer must be entailed by the context
  // ────────────────────────────────────────────────────────────────────────────

  private async scoreFaithfulness(input: RAGASInput): Promise<ScoreDimension> {
    const contextStr = input.context.map((c, i) => `[${i + 1}] ${c}`).join('\n');

    const prompt = `You are an expert evaluator measuring FAITHFULNESS of an AI response.

FAITHFULNESS measures: Are ALL claims in the answer supported by the given context?
A claim is faithful if it can be directly inferred from the context. Do NOT use outside knowledge.

Question: ${input.input}

Context:
${contextStr}

Answer to evaluate: ${input.actualOutput}

Instructions:
1. Extract every factual claim from the answer
2. For each claim, check if it is supported by the context above
3. Count: total_claims and verified_claims (supported by context)
4. Score = verified_claims / total_claims

Output ONLY a JSON object (no markdown):
{
  "total_claims": <number>,
  "verified_claims": <number>,
  "score": <number 0.0-1.0>,
  "rationale": "<brief explanation of any unsupported claims>"
}`;

    return this.callEvaluator('faithfulness', prompt);
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Context Precision
  // Is the retrieved context relevant and useful for answering the question?
  // ────────────────────────────────────────────────────────────────────────────

  private async scoreContextPrecision(input: RAGASInput): Promise<ScoreDimension> {
    const contextStr = input.context.map((c, i) => `[${i + 1}] ${c}`).join('\n');

    const prompt = `You are an expert evaluator measuring CONTEXT PRECISION for a RAG system.

CONTEXT PRECISION measures: How much of the retrieved context is actually useful for answering the question?
High precision = the retrieved chunks are all relevant. Low precision = lots of irrelevant noise.

Question: ${input.input}

Retrieved Context Chunks:
${contextStr}

Instructions:
1. For each context chunk [1], [2], ... assess if it is useful for answering the question
2. Count: total_chunks and relevant_chunks
3. Score = relevant_chunks / total_chunks

Output ONLY a JSON object (no markdown):
{
  "total_chunks": <number>,
  "relevant_chunks": <number>,
  "score": <number 0.0-1.0>,
  "rationale": "<brief explanation>"
}`;

    return this.callEvaluator('context_precision', prompt);
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Internal
  // ────────────────────────────────────────────────────────────────────────────

  private async callEvaluator(dimension: string, prompt: string): Promise<ScoreDimension> {
    try {
      const response = await this.openai.chat.completions.create({
        model: this.evaluatorModel,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0,
        max_tokens: 300,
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
        passed: score >= RAGASScorer.PASS_THRESHOLD,
      };
    } catch (err: any) {
      this.logger.error(`RAGAS ${dimension} scoring failed: ${err.message}`);
      return {
        name: dimension,
        score: 0,
        rationale: `Scoring failed: ${err.message}`,
        passed: false,
      };
    }
  }
}
