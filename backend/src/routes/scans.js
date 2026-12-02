import { Router } from 'express';
import { asyncHandler, HttpError } from '../http.js';
import { requireUser } from '../auth.js';
import { listScans } from '../models.js';
import { reportUrl } from '../links.js';

const router = Router();

// The signed-in user's scans, newest first. Page with ?limit= (default 50, max 100) and
// ?before=<createdAt of the last scan on the previous page>.
router.get('/scans', requireUser(), asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 100);

  let before = null;
  if (req.query.before !== undefined) {
    before = new Date(String(req.query.before));
    if (Number.isNaN(before.getTime())) throw new HttpError(400, 'before must be an ISO date');
  }

  const rows = await listScans(req.user.id, limit, before);
  res.json({
    scans: rows.map((r) => ({
      reportId: r.id,
      uploadId: r.upload_id,
      status: r.status,
      targetUrl: r.target_url,
      scannedAt: r.scanned_at,
      createdAt: r.created_at,
      summary: r.summary,
      reportUrl: r.status === 'COMPLETED' ? reportUrl(req, r.id) : null
    })),
    nextBefore: rows.length === limit ? rows[rows.length - 1].created_at : null
  });
}));

export default router;
