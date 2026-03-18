export default () => ({
  port: parseInt(process.env.PORT, 10) || 3000,
  //setGlobalPrefix
  setGlobalPrefix: process.env.PREFIXGLOBAL,
  openaiApiKey: process.env.OPENAI_API_KEY,
  redisUrl: process.env.REDIS_URL,
  cacheSimilarityThreshold: process.env.CACHE_SIMILARITY_THRESHOLD,
  cacheTtlMs: process.env.CACHE_TTL_MS,
  baseUrl: process.env.BASE_URL,
  evalModel: process.env.EVAL_MODEL,
  defaultModel: process.env.DEFAULT_MODEL,
});
