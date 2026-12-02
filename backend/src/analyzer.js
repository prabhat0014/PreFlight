// Analyses the raw captures sent by the agent and decides pass / fail per security test.
// The detection rules come from the original scanner (tester.js). They now run on recorded
// responses instead of making requests. Findings never contain response excerpts, so secrets
// found in the user's app are not copied into the report.

export const TESTS = [
  { id: 'AUTH_MISSING', name: 'Missing Authentication', severity: 'HIGH',
    description: 'Tests if protected endpoints can be accessed without authentication' },
  { id: 'SQL_INJECTION', name: 'SQL Injection', severity: 'HIGH',
    description: 'Tests for SQL injection vulnerabilities by sending malicious payloads' },
  { id: 'NOSQL_INJECTION', name: 'NoSQL Injection', severity: 'HIGH',
    description: 'Tests for NoSQL injection vulnerabilities in MongoDB-style queries' },
  { id: 'RATE_LIMITING', name: 'Rate Limiting', severity: 'MEDIUM',
    description: 'Tests if the API has rate limiting protection against brute force attacks' },
  { id: 'SECURITY_HEADERS', name: 'Security Headers', severity: 'MEDIUM',
    description: 'Checks for missing or misconfigured security headers' },
  { id: 'SENSITIVE_DATA_EXPOSURE', name: 'Sensitive Data Exposure', severity: 'HIGH',
    description: 'Checks for sensitive data leakage in responses and error messages' }
];

const SQL_ERROR_BASIC = /sql|syntax|mysql|postgresql|oracle|sqlite/i;
const SQL_ERROR_EXTRA = [/error.*query|query.*error/i, /ORA-\d{5}|PLS-\d{5}/];

const REQUIRED_HEADERS = [
  { name: 'X-Content-Type-Options', expected: ['nosniff'] },
  { name: 'X-Frame-Options', expected: ['DENY', 'SAMEORIGIN'] },
  { name: 'X-XSS-Protection', expected: ['1; mode=block'] },
  { name: 'Strict-Transport-Security', expected: null },
  { name: 'Content-Security-Policy', expected: null }
];

const SENSITIVE_PATTERNS = [
  { pattern: /password/i, type: 'Password field exposed' },
  { pattern: /api[_-]?key/i, type: 'API key exposed' },
  { pattern: /secret/i, type: 'Secret field exposed' },
  { pattern: /stack.*trace/i, type: 'Stack trace exposed' },
  { pattern: /exception|error.*at\s+\w+/i, type: 'Detailed error exposed' },
  { pattern: /mongodb:\/\//i, type: 'Database connection string exposed' },
  { pattern: /mysql:\/\//i, type: 'Database connection string exposed' }
];

const newResult = (def) => ({
  id: def.id,
  name: def.name,
  description: def.description,
  status: 'PASS',
  severity: def.severity,
  findings: [],
  details: ''
});

const errorResult = (def, message) => ({ ...newResult(def), status: 'ERROR', details: `Could not complete test: ${message}` });

const byId = (captures, id) => captures.find((c) => c.id === id);
const byPrefix = (captures, prefix) => captures.filter((c) => c.id.startsWith(prefix));
const answered = (captures) => captures.filter((c) => c.response);
const bodyOf = (c) => c.response?.body ?? '';

const parseJson = (c) => {
  try { return JSON.parse(bodyOf(c)); } catch { return undefined; }
};

// A response that returns several records (a list of users, for example) to an injection payload.
function hasMultipleRecords(value, depth = 0) {
  if (Array.isArray(value)) return value.length > 1;
  if (value && typeof value === 'object' && depth < 3) {
    return Object.values(value).some((v) => hasMultipleRecords(v, depth + 1));
  }
  return false;
}

const def = (id) => TESTS.find((t) => t.id === id);

function testMissingAuth(captures) {
  const d = def('AUTH_MISSING');
  const baseline = byId(captures, 'baseline_get');
  if (!baseline) return errorResult(d, 'no baseline request recorded');
  if (baseline.error) return errorResult(d, baseline.error);

  const result = newResult(d);
  const { status } = baseline.response;
  if (status === 200) {
    if (bodyOf(baseline).length > 50) {
      result.status = 'WARNING';
      result.findings.push({
        issue: 'Endpoint accessible without authentication',
        evidence: `Received ${status} response with data`
      });
      result.details = 'The endpoint returns data without requiring authentication. Verify if this is intentional.';
    }
  } else if (status === 401 || status === 403) {
    result.details = 'Endpoint properly requires authentication.';
  }
  return result;
}

function testSqlInjection(captures) {
  const d = def('SQL_INJECTION');
  const sent = byPrefix(captures, 'sql_');
  if (answered(sent).length === 0) return errorResult(d, 'no responses received');

  const result = newResult(d);
  for (const c of answered(sent)) {
    const body = bodyOf(c);
    if (c.id.startsWith('sql_get_')) {
      if (SQL_ERROR_BASIC.test(body) || SQL_ERROR_EXTRA.some((re) => re.test(body))) {
        result.status = 'FAIL';
        result.findings.push({
          issue: 'Potential SQL injection vulnerability',
          payload: c.payload,
          evidence: 'SQL-related error message detected in response'
        });
      }
    } else if (SQL_ERROR_BASIC.test(body)) {
      result.status = 'FAIL';
      result.findings.push({
        issue: 'Potential SQL injection in POST body',
        payload: c.payload,
        evidence: 'SQL-related error message detected in response'
      });
    }
  }
  result.details = result.findings.length === 0
    ? 'No SQL injection vulnerabilities detected with tested payloads.'
    : `Found ${result.findings.length} potential SQL injection issue(s).`;
  return result;
}

function testNosqlInjection(captures) {
  const d = def('NOSQL_INJECTION');
  const sent = byPrefix(captures, 'nosql_');
  if (answered(sent).length === 0) return errorResult(d, 'no responses received');

  const result = newResult(d);
  for (const c of answered(sent)) {
    if (c.response.status !== 200 || !bodyOf(c)) continue;
    if (/mongodb|mongoose|mongo/i.test(bodyOf(c)) || hasMultipleRecords(parseJson(c))) {
      result.status = 'FAIL';
      result.findings.push({
        issue: 'Potential NoSQL injection vulnerability',
        payload: c.payload,
        evidence: 'Unexpected data returned or MongoDB error detected'
      });
    }
  }
  result.details = result.findings.length === 0
    ? 'No NoSQL injection vulnerabilities detected with tested payloads.'
    : `Found ${result.findings.length} potential NoSQL injection issue(s).`;
  return result;
}

function testRateLimiting(captures) {
  const d = def('RATE_LIMITING');
  const sent = byPrefix(captures, 'rate_');
  const replies = answered(sent);
  if (replies.length === 0) return errorResult(d, 'no responses received');

  const result = newResult(d);
  const total = sent.length;
  const ok = replies.filter((c) => c.response.status === 200).length;
  const limited = replies.filter((c) => c.response.status === 429).length;

  if (limited === 0 && ok === total) {
    result.status = 'FAIL';
    result.findings.push({
      issue: 'No rate limiting detected',
      evidence: `All ${total} rapid requests succeeded without rate limiting`
    });
    result.details = `The API does not appear to have rate limiting. ${total} requests were sent and all succeeded.`;
  } else if (limited > 0) {
    result.details = `Rate limiting is active. ${limited} out of ${total} requests were rate limited.`;
  } else {
    result.status = 'WARNING';
    result.details = `Inconclusive results. ${ok} succeeded, ${limited} rate limited.`;
  }
  return result;
}

const shorten = (v) => String(v).slice(0, 120);

function testSecurityHeaders(captures) {
  const d = def('SECURITY_HEADERS');
  const baseline = byId(captures, 'baseline_get');
  if (!baseline) return errorResult(d, 'no baseline request recorded');
  if (baseline.error) return errorResult(d, baseline.error);

  const result = newResult(d);
  const headers = baseline.response.headers;

  for (const required of REQUIRED_HEADERS) {
    const value = headers[required.name.toLowerCase()];
    if (!value) {
      result.findings.push({
        issue: `Missing security header: ${required.name}`,
        recommendation: `Add the ${required.name} header to responses`
      });
    } else if (required.expected && !required.expected.some((exp) => value.includes(exp))) {
      result.findings.push({
        issue: `Misconfigured header: ${required.name}`,
        current: shorten(value),
        expected: required.expected.join(' or ')
      });
    }
  }

  if (headers.server) {
    result.findings.push({
      issue: 'Server header exposes technology information',
      evidence: `Server: ${shorten(headers.server)}`,
      recommendation: 'Consider removing or obfuscating the Server header'
    });
  }
  if (headers['x-powered-by']) {
    result.findings.push({
      issue: 'X-Powered-By header exposes technology information',
      evidence: `X-Powered-By: ${shorten(headers['x-powered-by'])}`,
      recommendation: 'Remove the X-Powered-By header'
    });
  }

  if (result.findings.length > 0) {
    result.status = 'FAIL';
    result.details = `Found ${result.findings.length} security header issue(s).`;
  } else {
    result.details = 'All recommended security headers are properly configured.';
  }
  return result;
}

function testSensitiveData(captures) {
  const d = def('SENSITIVE_DATA_EXPOSURE');
  const baseline = byId(captures, 'baseline_get');
  if (!baseline) return errorResult(d, 'no baseline request recorded');
  if (baseline.error) return errorResult(d, baseline.error);

  const result = newResult(d);
  for (const check of SENSITIVE_PATTERNS) {
    if (check.pattern.test(bodyOf(baseline))) {
      result.findings.push({ issue: check.type, evidence: 'Sensitive pattern found in response body' });
    }
  }

  const malformed = byId(captures, 'malformed_json_post');
  if (malformed?.response) {
    const body = bodyOf(malformed);
    for (const check of SENSITIVE_PATTERNS) {
      if (check.pattern.test(body)) {
        result.findings.push({
          issue: `${check.type} in error response`,
          evidence: 'Sensitive pattern found in error response'
        });
      }
    }
    if (body.length > 500) {
      result.findings.push({
        issue: 'Verbose error message',
        evidence: `Error response is ${body.length} characters long`,
        recommendation: 'Reduce error message verbosity in production'
      });
    }
  }

  if (result.findings.length > 0) {
    result.status = 'FAIL';
    result.details = `Found ${result.findings.length} sensitive data exposure issue(s).`;
  } else {
    result.details = 'No sensitive data exposure detected.';
  }
  return result;
}

export function analyze(captures) {
  const results = [
    testMissingAuth(captures),
    testSqlInjection(captures),
    testNosqlInjection(captures),
    testRateLimiting(captures),
    testSecurityHeaders(captures),
    testSensitiveData(captures)
  ];
  const count = (status) => results.filter((r) => r.status === status).length;
  return {
    results,
    summary: {
      totalTests: results.length,
      passed: count('PASS'),
      failed: count('FAIL'),
      warnings: count('WARNING'),
      errors: count('ERROR')
    }
  };
}
