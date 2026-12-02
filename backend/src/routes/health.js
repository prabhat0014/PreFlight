import { Router } from 'express';
import { query } from '../db.js';
import { checkBucket } from '../storage.js';
import { asyncHandler } from '../http.js';

const router = Router();

// Liveness: used by the ALB target group. Does not touch RDS or S3, so a dependency outage
// does not make the load balancer kill healthy tasks.
router.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

const withTimeout = (promise, ms) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

async function timed(fn) {
  const started = Date.now();
  try {
    await fn();
    return { ok: true, latencyMs: Date.now() - started };
  } catch {
    return { ok: false, latencyMs: Date.now() - started, error: 'unreachable' };
  }
}

// Dependency check: called every 5 minutes by the health-checker Lambda through the ALB.
router.get('/health/deep', asyncHandler(async (req, res) => {
  const [database, storage] = await Promise.all([
    timed(() => withTimeout(query('SELECT 1'), 3000)),
    timed(() => checkBucket(3000))
  ]);
  const healthy = database.ok && storage.ok;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    checkedAt: new Date().toISOString(),
    checks: { database, storage }
  });
}));

export default router;
