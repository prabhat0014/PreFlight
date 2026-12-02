import express, { Router } from 'express';
import { config } from '../config.js';
import { asyncHandler, HttpError } from '../http.js';
import { log } from '../logger.js';
import { uploadLimiter } from '../limits.js';
import { requireUser } from '../auth.js';
import { validateUpload, isUuid } from '../validate.js';
import { analyze } from '../analyzer.js';
import { buildReport } from '../report.js';
import { putReport } from '../storage.js';
import {
  findUserByAgentToken, claimScan, completeScan, failScan, getScanByUploadId
} from '../models.js';
import { reportUrl } from '../links.js';

const router = Router();

const completed = (req, uploadId, reportId) => ({
  uploadId,
  status: 'COMPLETED',
  reportId,
  reportUrl: reportUrl(req, reportId)
});

// Called by the agent. The token is in the JSON body (or an Authorization header).
//   201  report built; 200  same uploadId already done (a retry): the stored link is returned
//   202  same uploadId still being processed;  401  token does not match a user
//   5xx  the agent retries with the same uploadId
router.post('/', uploadLimiter, express.json({ limit: config.uploadLimit }), asyncHandler(async (req, res) => {
  const body = req.body;
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
  const token = bearer ? bearer[1] : (typeof body?.token === 'string' ? body.token : '');

  // Authenticate before looking at the payload.
  const user = token.length > 0 && token.length <= 200 ? await findUserByAgentToken(token) : null;
  if (!user) throw new HttpError(401, 'Invalid token');

  const upload = validateUpload(body);

  const claim = await claimScan(user.id, upload.uploadId, upload.targetUrl, upload.scannedAt);
  if (!claim.claimed) {
    if (claim.scan.status === 'COMPLETED') return res.status(200).json(completed(req, upload.uploadId, claim.scan.id));
    if (claim.scan.status === 'PROCESSING') return res.status(202).json({ uploadId: upload.uploadId, status: 'PROCESSING' });
    throw new HttpError(503, 'Please retry');
  }

  try {
    const { results, summary } = analyze(upload.captures);
    const pdf = await buildReport({
      reportId: claim.id,
      targetUrl: upload.targetUrl,
      scannedAt: upload.scannedAt,
      agentVersion: upload.agentVersion,
      results,
      summary
    });
    const key = `reports/${user.id}/${claim.id}.pdf`;
    await putReport(key, pdf);
    await completeScan(claim.id, summary, key);
  } catch (err) {
    log('error', 'report generation failed', { scanId: claim.id, error: err.message });
    await failScan(claim.id, 'Report generation failed').catch(() => {});
    throw new HttpError(500, 'Report generation failed');
  }

  res.status(claim.created ? 201 : 200).json(completed(req, upload.uploadId, claim.id));
}));

// Status of one upload, for a user whose agent printed no link. Accepts the agent token or a session token
// as `Authorization: Bearer <credential>`. Only the owner's uploads are visible.
router.get('/:uploadId', requireUser({ allowAgentToken: true }), asyncHandler(async (req, res) => {
  if (!isUuid(req.params.uploadId)) throw new HttpError(404, 'Not found');
  const scan = await getScanByUploadId(req.user.id, req.params.uploadId.toLowerCase());
  if (!scan) throw new HttpError(404, 'Not found');

  const out = { uploadId: scan.upload_id, status: scan.status };
  if (scan.status === 'COMPLETED') {
    out.reportId = scan.id;
    out.reportUrl = reportUrl(req, scan.id);
  }
  res.json(out);
}));

export default router;
