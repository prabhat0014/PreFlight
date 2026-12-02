import { HttpError } from './http.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const MAX_CAPTURES = 100;
const MAX_BODY_CHARS = 70000; // the agent cuts bodies at 64 KB

const bad = (message) => {
  throw new HttpError(400, message);
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isString = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;

export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);

export function parseEmail(value) {
  if (!isString(value, 254)) bad('A valid email is required');
  const email = value.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) bad('A valid email is required');
  return email;
}

export function parsePassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) {
    bad('Password must be between 8 and 128 characters');
  }
  return value;
}

function validateCapture(c, i) {
  const at = `captures[${i}]`;
  if (!isObject(c)) bad(`${at} must be an object`);
  if (!isString(c.id, 64) || !/^[a-z0-9_]+$/i.test(c.id)) bad(`${at}.id is invalid`);
  if (!Array.isArray(c.tests) || c.tests.length > 10 || !c.tests.every((t) => isString(t, 64))) {
    bad(`${at}.tests is invalid`);
  }

  const out = {
    id: c.id,
    tests: c.tests,
    payload: typeof c.payload === 'string' ? c.payload.slice(0, 500) : undefined
  };

  if (c.error !== undefined) {
    if (!isString(c.error, 200)) bad(`${at}.error is invalid`);
    out.error = c.error;
    return out;
  }

  const r = c.response;
  if (!isObject(r)) bad(`${at}.response is required`);
  if (!Number.isInteger(r.status) || r.status < 100 || r.status > 599) bad(`${at}.response.status is invalid`);
  if (!isObject(r.headers)) bad(`${at}.response.headers is invalid`);

  const entries = Object.entries(r.headers);
  if (entries.length > 200) bad(`${at}.response.headers has too many entries`);
  const headers = {};
  for (const [k, v] of entries) {
    if (k.length > 256 || typeof v !== 'string' || v.length > 16384) bad(`${at}.response.headers is invalid`);
    headers[k.toLowerCase()] = v;
  }

  let body = '';
  if (r.body !== undefined) {
    if (typeof r.body !== 'string' || r.body.length > MAX_BODY_CHARS) bad(`${at}.response.body is invalid`);
    body = r.body;
  }

  out.response = { status: r.status, headers, body };
  return out;
}

// Checks the agent upload and returns only the fields the analyzer needs.
export function validateUpload(body) {
  if (!isObject(body)) bad('Request body must be a JSON object');
  if (!isUuid(body.uploadId)) bad('uploadId must be a UUID');

  if (!isString(body.targetUrl, 2048)) bad('targetUrl is required');
  let url;
  try {
    url = new URL(body.targetUrl);
  } catch {
    bad('targetUrl is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') bad('targetUrl must be http or https');

  const scannedAt = new Date(body.scannedAt);
  if (typeof body.scannedAt !== 'string' || Number.isNaN(scannedAt.getTime())) {
    bad('scannedAt must be an ISO date');
  }

  let agentVersion = null;
  if (body.agentVersion !== undefined) {
    if (!isString(body.agentVersion, 32)) bad('agentVersion is invalid');
    agentVersion = body.agentVersion;
  }

  if (!Array.isArray(body.captures) || body.captures.length === 0 || body.captures.length > MAX_CAPTURES) {
    bad(`captures must be an array of 1 to ${MAX_CAPTURES} entries`);
  }

  return {
    uploadId: body.uploadId.toLowerCase(),
    targetUrl: body.targetUrl,
    scannedAt,
    agentVersion,
    captures: body.captures.map(validateCapture)
  };
}
