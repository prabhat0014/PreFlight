import { config } from './config.js';

// Report links are never stored: the ALB address can change between deployments.
// They are built from PUBLIC_BASE_URL when set, otherwise from the address the request came in on.
export function reportUrl(req, reportId) {
  const base = config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
  return `${base}/r/${reportId}`;
}
