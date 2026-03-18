import { EvalCase } from '../evaluation/evaluation.interface';

/**
 * Default evaluation dataset.
 * Covers: factual, reasoning, retrieval, summarization, code, general.
 * Extend this file or load from external JSON for production workloads.
 */
export const DEFAULT_EVAL_DATASET: EvalCase[] = [
  // ── Factual ───────────────────────────────────────────────────────────────
  {
    id: 'factual-001',
    category: 'factual',
    input: 'What is the capital of France?',
    expectedOutput: 'The capital of France is Paris.',
    tags: ['geography', 'basic'],
  },
  {
    id: 'factual-002',
    category: 'factual',
    input: 'What is the speed of light in a vacuum?',
    expectedOutput: 'The speed of light in a vacuum is approximately 299,792,458 meters per second (about 3 × 10^8 m/s).',
    tags: ['physics', 'constants'],
  },
  {
    id: 'factual-003',
    category: 'factual',
    input: 'Who wrote the play Hamlet?',
    expectedOutput: 'Hamlet was written by William Shakespeare, likely around 1600–1601.',
    tags: ['literature', 'history'],
  },
  {
    id: 'factual-004',
    category: 'factual',
    input: 'What does HTTP stand for?',
    expectedOutput: 'HTTP stands for HyperText Transfer Protocol.',
    tags: ['tech', 'networking'],
  },

  // ── Reasoning ────────────────────────────────────────────────────────────
  {
    id: 'reasoning-001',
    category: 'reasoning',
    input: 'If a train travels 120 km in 2 hours, what is its average speed?',
    expectedOutput: 'The average speed is 60 km/h (120 km ÷ 2 hours = 60 km/h).',
    tags: ['math', 'arithmetic'],
  },
  {
    id: 'reasoning-002',
    category: 'reasoning',
    input: 'All cats are animals. Whiskers is a cat. What can we conclude about Whiskers?',
    expectedOutput: 'We can conclude that Whiskers is an animal. This follows from the syllogism: all cats are animals, Whiskers is a cat, therefore Whiskers is an animal.',
    tags: ['logic', 'syllogism'],
  },
  {
    id: 'reasoning-003',
    category: 'reasoning',
    input: 'A store sells apples for $0.50 each. How much would 8 apples cost?',
    expectedOutput: '8 apples would cost $4.00 (8 × $0.50 = $4.00).',
    tags: ['math', 'word-problem'],
  },
  {
    id: 'reasoning-004',
    category: 'reasoning',
    input: 'What comes next in the sequence: 2, 4, 8, 16, ?',
    expectedOutput: 'The next number is 32. The sequence doubles each time (multiply by 2), so 16 × 2 = 32.',
    tags: ['patterns', 'sequences'],
  },

  // ── Retrieval / Faithfulness ──────────────────────────────────────────────
  {
    id: 'retrieval-001',
    category: 'retrieval',
    input: 'Based on the provided context, what is semantic caching?',
    expectedOutput: 'Semantic caching stores LLM responses indexed by embedding vectors. When a new query arrives, its embedding is compared to cached embeddings using cosine similarity. If similarity exceeds a threshold, the cached response is returned instead of calling the LLM.',
    context: [
      'Semantic caching is a technique that stores LLM responses alongside their vector embeddings.',
      'When a new query arrives, the system generates an embedding and compares it to cached embeddings using cosine similarity.',
      'If the similarity score exceeds a configured threshold (e.g. 0.92), the cached response is returned directly without calling the LLM API.',
      'This reduces API costs and improves latency for repeated or semantically similar queries.',
    ],
    tags: ['rag', 'faithfulness'],
  },
  {
    id: 'retrieval-002',
    category: 'retrieval',
    input: 'According to the context, what is the target TTFT for streaming responses?',
    expectedOutput: 'According to the context, the target Time to First Token (TTFT) is less than 1 second.',
    context: [
      'The streaming architecture uses Server-Sent Events (SSE) to deliver tokens incrementally.',
      'Key performance target: Time to First Token (TTFT) must be under 1 second.',
      'This is achieved by flushing SSE headers immediately and disabling Nginx buffering.',
      'The first token is streamed as soon as the LLM begins generating output.',
    ],
    tags: ['rag', 'faithfulness'],
  },
  {
    id: 'retrieval-003',
    category: 'retrieval',
    input: 'What Redis data structures are used in the semantic cache according to the context?',
    expectedOutput: 'The semantic cache uses three Redis structures: Strings (for storing serialized cache entries with TTL), a Sorted Set for the cache index (indexed by creation timestamp), and Hashes for daily cost tracking.',
    context: [
      'Cache entries are stored as Redis Strings with key pattern sem_cache:entry:{uuid}.',
      'Each entry has a TTL set via the PXAT option for automatic expiry.',
      'A Redis Sorted Set with key sem_cache:index tracks all entry IDs, scored by creation timestamp.',
      'Cost tracking uses Redis Hashes with key pattern sem_cache:cost:YYYY-MM-DD, one per day.',
    ],
    tags: ['rag', 'faithfulness'],
  },

  // ── Summarization ─────────────────────────────────────────────────────────
  {
    id: 'summarization-001',
    category: 'summarization',
    input: 'Summarize the following in one sentence: Server-Sent Events (SSE) is a server push technology enabling a client to receive automatic updates from a server via an HTTP connection. SSE is standardized as part of HTML5 and uses a simple text-based protocol.',
    expectedOutput: 'SSE is a standardized HTML5 technology that allows servers to push automatic updates to clients over a simple HTTP text-based connection.',
    tags: ['summarization', 'concise'],
  },
  {
    id: 'summarization-002',
    category: 'summarization',
    input: 'Summarize: NestJS is a framework for building efficient, scalable Node.js server-side applications. It uses TypeScript by default and combines elements of OOP, FP, and FRP. It leverages Express under the hood.',
    expectedOutput: 'NestJS is a TypeScript-first Node.js framework for building scalable server-side applications, combining OOP, FP, and FRP patterns on top of Express.',
    tags: ['summarization', 'tech'],
  },

  // ── Code ──────────────────────────────────────────────────────────────────
  {
    id: 'code-001',
    category: 'code',
    input: 'Write a JavaScript function that reverses a string.',
    expectedOutput: `function reverseString(str) {
  return str.split('').reverse().join('');
}`,
    tags: ['javascript', 'strings'],
  },
  {
    id: 'code-002',
    category: 'code',
    input: 'Write a TypeScript function that returns the maximum number in an array.',
    expectedOutput: `function getMax(numbers: number[]): number {
  return Math.max(...numbers);
}`,
    tags: ['typescript', 'arrays'],
  },
  {
    id: 'code-003',
    category: 'code',
    input: 'How do you check if a number is even in Python?',
    expectedOutput: 'Use the modulo operator: `num % 2 == 0` returns True if the number is even. Example: `def is_even(n): return n % 2 == 0`',
    tags: ['python', 'basics'],
  },

  // ── General ───────────────────────────────────────────────────────────────
  {
    id: 'general-001',
    category: 'general',
    input: 'What are three benefits of using TypeScript over JavaScript?',
    expectedOutput: 'Three benefits of TypeScript: 1) Static type checking catches errors at compile time rather than runtime. 2) Better IDE support with autocomplete and refactoring tools. 3) Improved code readability and maintainability via explicit types and interfaces.',
    tags: ['typescript', 'comparison'],
  },
  {
    id: 'general-002',
    category: 'general',
    input: 'What is the difference between REST and GraphQL?',
    expectedOutput: 'REST uses fixed endpoints that return predetermined data shapes; clients may over-fetch or under-fetch. GraphQL uses a single endpoint where clients specify exactly what data they need, reducing over-fetching and enabling flexible queries.',
    tags: ['api', 'architecture'],
  },
  {
    id: 'general-003',
    category: 'general',
    input: 'Explain what a database index is and why it is useful.',
    expectedOutput: 'A database index is a data structure that improves query speed by allowing the database engine to find rows without scanning the full table. It works like a book index — instead of reading every page, you jump directly to the relevant location. The trade-off is slightly slower writes and additional storage.',
    tags: ['database', 'performance'],
  },
];

export function getDatasetByCategory(category: string): EvalCase[] {
  return DEFAULT_EVAL_DATASET.filter((c) => c.category === category);
}

export function getDatasetByIds(ids: string[]): EvalCase[] {
  return DEFAULT_EVAL_DATASET.filter((c) => ids.includes(c.id));
}
