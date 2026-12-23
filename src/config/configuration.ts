function requiredProductionEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (
    !value ||
    /^(change[_-]?me|dev[_-]?secret)(?:$|[_-])/i.test(value) ||
    ['secret', 'password', 'example', 'test'].includes(value.toLowerCase())
  ) {
    throw new Error(
      `Production environment variable ${name} is missing or uses a placeholder value`,
    );
  }
  return value;
}

function validatePositiveIntegerEnv(
  name: string,
  maximum = Number.MAX_SAFE_INTEGER,
): void {
  const rawValue = process.env[name];
  if (rawValue === undefined || rawValue === '') return;
  const raw = rawValue.trim();

  if (!raw || !/^\d$/.test(raw)) {
    throw new Error(
      `Production environment variable ${name} must be a positive integer`,
    );
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new Error(
      `Production environment variable ${name} is outside the allowed positive integer range`,
    );
  }
}

function validateProductionEnvironment(): void {
  validatePositiveIntegerEnv('PORT', 65535);
  validatePositiveIntegerEnv('AGENT_RUN_STALE_SECONDS');
  validatePositiveIntegerEnv('MAX_EVIDENCE_SIZE_BYTES');
  validatePositiveIntegerEnv('LOGIN_RATE_LIMIT_TTL_SECONDS');
  validatePositiveIntegerEnv('LOGIN_RATE_LIMIT_MAX_ATTEMPTS');
  const jwtSecret = requiredProductionEnv('JWT_ACCESS_SECRET');
  const coreToAgentSecret = requiredProductionEnv('CORE_TO_AGENT_SHARED_SECRET');
  const agentToCoreSecret = requiredProductionEnv('AGENT_TO_CORE_SHARED_SECRET');

  const secrets = [
    ['JWT_ACCESS_SECRET', jwtSecret],
    ['CORE_TO_AGENT_SHARED_SECRET', coreToAgentSecret],
    ['AGENT_TO_CORE_SHARED_SECRET', agentToCoreSecret],
  ] as const;

  for (const [name, value] of secrets) {
    if (value.length < 32) {
      throw new Error(
        `Production environment variable ${name} must contain at least 32 characters`,
      );
    }
  }

  if (new Set(secrets.map(([, value]) => value)).size !== secrets.length) {
    throw new Error(
      'JWT_ACCESS_SECRET, CORE_TO_AGENT_SHARED_SECRET, and AGENT_TO_CORE_SHARED_SECRET must be different values',
    );
  }

  const databaseUrl = requiredProductionEnv('DATABASE_URL');
  try {
    const parsedDatabaseUrl = new URL(databaseUrl);
    if (!['postgres:', 'postgresql:'].includes(parsedDatabaseUrl.protocol)) {
      throw new Error();
    }
  } catch {
    throw new Error(
      'Production environment variable DATABASE_URL must be a valid PostgreSQL URL',
    );
  }

  const agentServiceBaseUrl = requiredProductionEnv('AGENT_SERVICE_BASE_URL');
  try {
    const parsedAgentUrl = new URL(agentServiceBaseUrl);
    if (!['http:', 'https:'].includes(parsedAgentUrl.protocol)) {
      throw new Error();
    }
  } catch {
    throw new Error(
      'Production environment variable AGENT_SERVICE_BASE_URL must be an absolute HTTP(S) URL',
    );
  }

  const corsOrigins = requiredProductionEnv('CORS_ORIGINS')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (corsOrigins.length === 0 || corsOrigins.includes('*')) {
    throw new Error(
      'Production environment variable CORS_ORIGINS must contain explicit allowed origins and must not contain *',
    );
  }
}

export default () => {
  const nodeEnv = process.env.NODE_ENV || 'development';
  if (nodeEnv.toLowerCase() === 'production') {
    validateProductionEnvironment();
  }

  return {
    nodeEnv,
    port: parseInt(process.env.PORT || '3000', 10),
    databaseUrl: process.env.DATABASE_URL,
    jwt: {
      secret:
        process.env.JWT_ACCESS_SECRET ||
        (nodeEnv.toLowerCase() === 'production' ? '' : 'dev_secret_change_me'),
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
  };
};