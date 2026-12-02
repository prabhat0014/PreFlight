import { Router } from 'express';
import { pipeline } from 'node:stream/promises';
import { asyncHandler, HttpError } from '../http.js';
import { isUuid } from '../validate.js';
import { findCompletedReport } from '../models.js';
import { getReport } from '../storage.js';

const router = Router();

// Anyone with the link can open the report. The report ID is a random UUID and the S3 bucket stays
// private: the object is streamed through the API.
router.get('/r/:reportId', asyncHandler(async (req, res) => {
  const reportId = req.params.reportId.toLowerCase();
  if (!isUuid(reportId)) throw new HttpError(404, 'Report not found');

  const scan = await findCompletedReport(reportId);
  if (!scan) throw new HttpError(404, 'Report not found');

  let object;
  try {
    object = await getReport(scan.report_key);
  } catch (err) {
    if (err.name === 'NoSuchKey') throw new HttpError(404, 'Report not found');
    throw err;
  }

  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="preflight-report-${reportId.slice(0, 8)}.pdf"`,
    'Cache-Control': 'private, max-age=300'
  });
  if (object.contentLength !== undefined) res.set('Content-Length', String(object.contentLength));

  try {
    await pipeline(object.body, res);
  } catch (err) {
    // Client went away mid-download. The status line is already sent, so nothing more can be reported.
    if (!res.headersSent) throw err;
    res.destroy();
  }
}));

export default router;
