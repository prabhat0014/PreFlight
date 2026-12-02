const env = process.env;

const required = (name) => {
  const value = env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
};

const int = (name, fallback) => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
};

const jwtSecret = required('JWT_SECRET');
if (jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');

const dbSsl = env.DB_SSL || 'verify';
if (!['verify', 'require', 'disable'].includes(dbSsl)) {
  throw new Error('DB_SSL must be one of: verify, require, disable');
}

export const config = {
  port: int('PORT', 3000),
  region: env.AWS_REGION || env.AWS_DEFAULT_REGION || 'us-east-1',
  bucket: required('S3_BUCKET'),
  jwtSecret,
  jwtTtl: env.JWT_TTL || '12h',
  // Optional. When unset, report links are built from the Host header of the request (the ALB address).
  publicBaseUrl: (env.PUBLIC_BASE_URL || '').replace(/\/+$/, '') || null,
  uploadLimit: env.UPLOAD_LIMIT || '10mb',
  authRateLimit: int('AUTH_RATE_LIMIT', 30), // requests per IP per 15 minutes
  uploadRateLimit: int('UPLOAD_RATE_LIMIT', 60), // requests per IP per 15 minutes
  // A scan stuck in PROCESSING longer than this (for example a task that died) can be taken over by a retry.
  processingTimeoutMinutes: int('PROCESSING_TIMEOUT_MINUTES', 5),
  db: {
    host: required('DB_HOST'),
    port: int('DB_PORT', 5432),
    database: env.DB_NAME || 'preflight',
    user: required('DB_USER'),
    password: required('DB_PASSWORD'),
    ssl: dbSsl,
    caFile: env.DB_SSL_CA_FILE || '/etc/ssl/rds-global-bundle.pem',
    poolMax: int('DB_POOL_MAX', 10)
  }
};
