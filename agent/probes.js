// PreFlight probes: sends the test requests to the user's API and records the raw responses.
// No pass/fail logic lives here. The backend (backend/analyzer.js) decides what the responses mean.

// Version sent to the backend with every upload and in the User-Agent of every request.
export const AGENT_VERSION = '1.0.0';
export const USER_AGENT = `PreFlight-Agent/${AGENT_VERSION}`;

const TIMEOUT_MS = 10000;
const MAX_BODY_CHARS = 64 * 1024; // longer bodies are cut and flagged with bodyTruncated
const RATE_LIMIT_REQUESTS = 20;

const SQL_PAYLOADS = [
  "' OR '1'='1",
  "'; SELECT 1;--", // harmless stand-in for a destructive payload: this runs against the user's real app
  "' UNION SELECT * FROM users--",
  "1' AND '1'='1",
  "admin'--"
];

const NOSQL_PAYLOADS = [
  '{"$gt": ""}',
  '{"$ne": null}',
  '{"$where": "1==1"}',
  '{"$regex": ".*"}'
];

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// Sends one request and returns what happened: the response, or the error if there was none.
async function send(spec, resolveUrl) {
  const request = { method: spec.method, url: spec.url };
  if (spec.headers) request.headers = spec.headers;
  if (spec.body !== undefined) request.body = spec.body;

  const capture = { id: spec.id, tests: spec.tests, request };
  if (spec.payload !== undefined) capture.payload = spec.payload;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const started = Date.now();

  try {
    const res = await fetch(resolveUrl(spec.url), {
      method: spec.method,
      headers: { 'User-Agent': USER_AGENT, ...spec.headers },
      body: spec.body,
      signal: controller.signal
    });

    const headers = {};
    res.headers.forEach((value, key) => { headers[key] = value; });
    const text = await res.text();

    const response = { status: res.status, statusText: res.statusText, headers, bodyBytes: Buffer.byteLength(text) };
    if (spec.keepBody === false) {
      response.bodyOmitted = true;
    } else if (text.length > MAX_BODY_CHARS) {
      response.body = text.slice(0, MAX_BODY_CHARS);
      response.bodyTruncated = true;
    } else {
      response.body = text;
    }
    capture.response = response;
  } catch (e) {
    capture.error = e.name === 'AbortError' ? 'timeout' : (e.cause?.code || e.message);
  } finally {
    clearTimeout(timer);
    capture.durationMs = Date.now() - started;
  }
  return capture;
}

// target:      the URL the user typed (recorded in the capture)
// resolveUrl:  maps that URL to the one actually fetched (localhost -> host.docker.internal)
export async function captureProbes(target, resolveUrl = (u) => u) {
  const captures = [];
  const run = async (spec) => { captures.push(await send(spec, resolveUrl)); };

  // One plain GET, shared by the authentication, security-header and sensitive-data checks.
  await run({
    id: 'baseline_get',
    tests: ['AUTH_MISSING', 'SECURITY_HEADERS', 'SENSITIVE_DATA_EXPOSURE'],
    method: 'GET',
    url: target
  });

  // SQL injection: payload in the query string, then in a JSON body.
  for (const [i, payload] of SQL_PAYLOADS.entries()) {
    const u = new URL(target);
    u.searchParams.set('id', payload);
    u.searchParams.set('search', payload);
    await run({
      id: `sql_get_${i + 1}`, tests: ['SQL_INJECTION'], payload,
      method: 'GET', url: u.toString()
    });
    await run({
      id: `sql_post_${i + 1}`, tests: ['SQL_INJECTION'], payload,
      method: 'POST', url: target, headers: JSON_HEADERS,
      body: JSON.stringify({ username: payload, password: payload, id: payload })
    });
  }

  // NoSQL injection: operator objects in a JSON body.
  for (const [i, payload] of NOSQL_PAYLOADS.entries()) {
    await run({
      id: `nosql_post_${i + 1}`, tests: ['NOSQL_INJECTION'], payload,
      method: 'POST', url: target, headers: JSON_HEADERS,
      body: JSON.stringify({ username: JSON.parse(payload), password: JSON.parse(payload) })
    });
  }

  // Rate limiting: a burst of rapid requests. Only the status and headers are kept.
  const burst = await Promise.all(
    Array.from({ length: RATE_LIMIT_REQUESTS }, (_, i) => send({
      id: `rate_${i + 1}`, tests: ['RATE_LIMITING'],
      method: 'GET', url: target, keepBody: false
    }, resolveUrl))
  );
  captures.push(...burst);

  // Error handling: a malformed JSON body, to see how verbose the error is.
  await run({
    id: 'malformed_json_post',
    tests: ['SENSITIVE_DATA_EXPOSURE'],
    method: 'POST', url: target, headers: JSON_HEADERS,
    body: 'invalid json{'
  });

  return captures;
}
