#!/usr/bin/env node
// PreFlight agent:
//   1. sends test requests to the user's local API and records the raw responses
//   2. uploads the raw responses together with the token; the backend validates the
//      token, analyses the responses and builds the report
import { randomUUID } from 'node:crypto';
import { captureProbes, AGENT_VERSION, USER_AGENT } from './probes.js';

const USAGE = `Usage: docker run --rm <image> --token <TOKEN> --endpoint <URL> --target <URL>

  --token     your PreFlight token (sent to the PreFlight backend with the results)
  --endpoint  the PreFlight backend URL (where the results are sent)
  --target    the API on your machine to scan, e.g. http://localhost:8080/api/users`;

const UPLOAD_PATH = '/api/uploads';
const UPLOAD_ATTEMPTS = 5;

const log = (...a) => console.error(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class UsageError extends Error {}

function parseArgs(argv) {
  const out = {};
  const allowed = { '--token': 'token', '--endpoint': 'endpoint', '--target': 'target' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = allowed[argv[i]];
    if (!key) throw new UsageError(`Unknown argument: ${argv[i]}`);
    if (i + 1 >= argv.length) throw new UsageError(`Missing value for ${argv[i]}`);
    out[key] = argv[i + 1];
  }
  for (const [flag, key] of Object.entries(allowed)) {
    if (!out[key]) throw new UsageError(`${flag} is required`);
  }
  try { new URL(out.target); } catch { throw new UsageError(`Invalid --target URL: ${out.target}`); }
  try { new URL(out.endpoint); } catch { throw new UsageError(`Invalid --endpoint URL: ${out.endpoint}`); }
  out.endpoint = out.endpoint.replace(/\/+$/, '');
  return out;
}

// Inside the container "localhost" is the container itself, so point at the host.
function toScanUrl(url) {
  const u = new URL(url);
  if (['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(u.hostname)) {
    u.hostname = 'host.docker.internal';
  }
  return u.toString();
}

// POST JSON. Retries network errors, 5xx, 408 and 429 with backoff.
// Returns { status, data } for any other response; throws when all attempts fail.
async function post(url, body, maxAttempts) {
  let delay = 1000;
  let lastError = 'unknown error';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000)
      });
      const text = await res.text();
      let data = {};
      try { data = JSON.parse(text); } catch { /* non-JSON body */ }

      const retryable = res.status >= 500 || res.status === 408 || res.status === 429;
      if (!retryable) return { status: res.status, data };
      lastError = `HTTP ${res.status}`;
    } catch (e) {
      lastError = e.cause?.code ? `${e.message} (${e.cause.code})` : e.message;
    }
    if (attempt < maxAttempts) {
      await sleep(delay);
      delay = Math.min(delay * 2, 30000);
    }
  }
  throw new Error(lastError);
}

// Ctrl+C and `docker stop` must end the agent even though it runs as PID 1 in the container.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    log('\nInterrupted.');
    process.exit(130);
  });
}

// The token and the scan results travel to the endpoint. Warn when that is plain HTTP over a real network.
function warnIfInsecure(endpoint) {
  const { protocol, hostname } = new URL(endpoint);
  const local = ['localhost', '127.0.0.1', '[::1]', 'host.docker.internal'].includes(hostname);
  if (protocol === 'http:' && !local) {
    log('Warning: --endpoint is not HTTPS. Your token and scan results are sent unencrypted.');
  }
}

const failAndAskToRetry = () => {
  log('\nTest failed. Please try running the test again.');
  process.exitCode = 1;
};

async function main() {
  const { token, endpoint, target } = parseArgs(process.argv.slice(2));
  warnIfInsecure(endpoint);

  // Step 1: capture raw responses from the local app. No judgement is made here.
  log(`Scanning ${target} ...`);
  const captures = await captureProbes(target, toScanUrl);

  // No request got any response: the target could not be reached, so there is nothing to send.
  if (captures.every((c) => c.error)) {
    return failAndAskToRetry();
  }

  // Step 2: send the raw responses and the token; the backend validates the token. Every attempt
  // carries the same uploadId, so the backend's
  // INSERT ... ON CONFLICT (user_id, upload_id) DO NOTHING treats a retry as the same scan, not a duplicate.
  const payload = {
    uploadId: randomUUID(),
    agentVersion: AGENT_VERSION,
    token,
    targetUrl: target, // the URL the user typed, not the Docker alias
    scannedAt: new Date().toISOString(),
    captures
  };

  try {
    const { status } = await post(`${endpoint}${UPLOAD_PATH}`, payload, UPLOAD_ATTEMPTS);
    if (status === 401 || status === 403) {
      log('\nInvalid token. Copy your token from the PreFlight dashboard and try again.');
      process.exitCode = 1;
      return;
    }
    if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
    console.log('\nTest completed successfully. Your results have been sent to PreFlight.');
  } catch {
    failAndAskToRetry();
  }
}

main().catch((e) => {
  if (e instanceof UsageError) {
    log(`Error: ${e.message}\n\n${USAGE}`);
    process.exit(2);
  }
  log('\nTest failed. Please try running the test again.');
  process.exit(1);
});
