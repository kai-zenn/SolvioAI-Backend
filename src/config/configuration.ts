export default () => ({
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '3000', 10),
  databaseUrl: process.env.DATABASE_URL,
  jwt: {
    secret: process.env.JWT_ACCESS_SECRET || 'dev_secret_change_me',
    expiresIn: process.env.JWT_ACCESS_TTL || '2h',
  },
  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim()),
  agent: {
    coreToAgentSecret: process.env.CORE_TO_AGENT_SHARED_SECRET || '',
    agentToCoreSecret: process.env.AGENT_TO_CORE_SHARED_SECRET || '',
    baseUrl: process.env.AGENT_SERVICE_BASE_URL || 'http://localhost:8000',
    staleSeconds: parseInt(process.env.AGENT_RUN_STALE_SECONDS || '240', 10),
  },
  storage: {
    driver: process.env.EVIDENCE_STORAGE_DRIVER || 'local',
    path: process.env.EVIDENCE_STORAGE_PATH || './storage/evidence',
    maxBytes: parseInt(process.env.MAX_EVIDENCE_SIZE_BYTES || '10485760', 10),
  },
  rateLimit: {
    ttlSeconds: parseInt(process.env.LOGIN_RATE_LIMIT_TTL_SECONDS || '60', 10),
    maxAttempts: parseInt(process.env.LOGIN_RATE_LIMIT_MAX_ATTEMPTS || '5', 10),
  },
});
