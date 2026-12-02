import { query } from './db.js';
import { config } from './config.js';
import { HttpError } from './http.js';

// ---- users ----

export async function createUser(email, passwordHash, agentToken) {
  const { rows } = await query(
    `INSERT INTO users (email, password_hash, agent_token)
     VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, email, created_at`,
    [email, passwordHash, agentToken]
  );
  return rows[0] || null;
}

export async function findUserByEmail(email) {
  const { rows } = await query(
    'SELECT id, email, password_hash, agent_token, created_at FROM users WHERE email = $1',
    [email]
  );
  return rows[0] || null;
}

export async function findUserById(id) {
  const { rows } = await query(
    'SELECT id, email, agent_token, created_at FROM users WHERE id = $1',
    [id]
  );
  return rows[0] || null;
}

export async function findUserByAgentToken(token) {
  const { rows } = await query(
    'SELECT id, email, agent_token, created_at FROM users WHERE agent_token = $1',
    [token]
  );
  return rows[0] || null;
}

// The old token matches no row afterwards.
export async function replaceAgentToken(userId, newToken) {
  const { rows } = await query(
    'UPDATE users SET agent_token = $2 WHERE id = $1 RETURNING agent_token',
    [userId, newToken]
  );
  return rows[0].agent_token;
}

// ---- scans ----

// Idempotent ingest. Returns { claimed: true, id } when this request must build the report, or
// { claimed: false, scan } when the same (user, uploadId) already exists and is done or in progress.
// A FAILED scan, or one stuck in PROCESSING (for example the task died), is taken over by the retry.
export async function claimScan(userId, uploadId, targetUrl, scannedAt) {
  const inserted = await query(
    `INSERT INTO scans (user_id, upload_id, status, target_url, scanned_at)
     VALUES ($1, $2, 'PROCESSING', $3, $4)
     ON CONFLICT (user_id, upload_id) DO NOTHING
     RETURNING id`,
    [userId, uploadId, targetUrl, scannedAt]
  );
  if (inserted.rowCount) return { claimed: true, id: inserted.rows[0].id, created: true };

  const taken = await query(
    `UPDATE scans
        SET status = 'PROCESSING', error = NULL, target_url = $3, scanned_at = $4, updated_at = now()
      WHERE user_id = $1 AND upload_id = $2
        AND (status = 'FAILED'
             OR (status = 'PROCESSING' AND updated_at < now() - make_interval(mins => $5)))
      RETURNING id`,
    [userId, uploadId, targetUrl, scannedAt, config.processingTimeoutMinutes]
  );
  if (taken.rowCount) return { claimed: true, id: taken.rows[0].id, created: false };

  const current = await getScanByUploadId(userId, uploadId);
  if (!current) throw new HttpError(503, 'Please retry');
  return { claimed: false, scan: current };
}

export async function completeScan(id, summary, reportKey) {
  await query(
    `UPDATE scans SET status = 'COMPLETED', summary = $2, report_key = $3, error = NULL, updated_at = now()
      WHERE id = $1`,
    [id, JSON.stringify(summary), reportKey]
  );
}

export async function failScan(id, message) {
  await query(
    `UPDATE scans SET status = 'FAILED', error = $2, updated_at = now() WHERE id = $1`,
    [id, String(message).slice(0, 500)]
  );
}

export async function getScanByUploadId(userId, uploadId) {
  const { rows } = await query(
    'SELECT id, upload_id, status FROM scans WHERE user_id = $1 AND upload_id = $2',
    [userId, uploadId]
  );
  return rows[0] || null;
}

export async function findCompletedReport(id) {
  const { rows } = await query(
    `SELECT report_key FROM scans WHERE id = $1 AND status = 'COMPLETED' AND report_key IS NOT NULL`,
    [id]
  );
  return rows[0] || null;
}

// Newest first. `before` is the created_at of the last row of the previous page.
export async function listScans(userId, limit, before) {
  const { rows } = await query(
    `SELECT id, upload_id, status, target_url, scanned_at, created_at, summary
       FROM scans
      WHERE user_id = $1 AND ($2::timestamptz IS NULL OR created_at < $2)
      ORDER BY created_at DESC
      LIMIT $3`,
    [userId, before, limit]
  );
  return rows;
}
