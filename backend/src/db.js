import fs from 'node:fs';
import pg from 'pg';
import { config } from './config.js';
import { log } from './logger.js';

function sslOption() {
  switch (config.db.ssl) {
    case 'disable':
      return false;
    case 'require': // encrypted, certificate not verified
      return { rejectUnauthorized: false };
    default: // 'verify': encrypted and verified against the RDS CA bundle baked into the image
      return { ca: fs.readFileSync(config.db.caFile, 'utf8'), rejectUnauthorized: true };
  }
}

export const pool = new pg.Pool({
  host: config.db.host,
  port: config.db.port,
  database: config.db.database,
  user: config.db.user,
  password: config.db.password,
  ssl: sslOption(),
  max: config.db.poolMax,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
  statement_timeout: 15000,
  application_name: 'preflight-api'
});

pool.on('error', (err) => log('error', 'idle database client error', { error: err.message }));

export const query = (text, params) => pool.query(text, params);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  agent_token   TEXT NOT NULL UNIQUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_email_lowercase CHECK (email = lower(email))
);

CREATE TABLE IF NOT EXISTS scans (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  upload_id  UUID NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('PROCESSING', 'COMPLETED', 'FAILED')),
  target_url TEXT NOT NULL,
  scanned_at TIMESTAMPTZ NOT NULL,
  summary    JSONB,
  report_key TEXT,
  error      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, upload_id)
);

CREATE INDEX IF NOT EXISTS scans_user_created_idx ON scans (user_id, created_at DESC);
`;

// Creates the tables when they do not exist. The advisory lock makes it safe when several tasks start together.
export async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(727001)');
    await client.query(SCHEMA);
  } finally {
    await client.query('SELECT pg_advisory_unlock(727001)').catch(() => {});
    client.release();
  }
}
