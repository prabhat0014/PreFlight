# PreFlight agent

Runs on your machine in Docker. It sends a set of security test requests to your local API, records the
raw responses, and uploads them to PreFlight together with your token. It does not judge the results
and does not check the token itself.

## Run

```bash
docker run --rm <dockerhub-user>/preflight-agent \
  --token <TOKEN> \
  --endpoint http://<PREFLIGHT-ADDRESS> \
  --target http://localhost:8080/api/users
```

| Argument | Meaning |
|---|---|
| `--token` | Your PreFlight token. |
| `--endpoint` | The PreFlight address the results are sent to. |
| `--target` | The API on your machine to scan. |

- The agent rewrites `localhost`, `127.0.0.1` and `0.0.0.0` to `host.docker.internal` for its requests.
  The recorded URL stays as you typed it.
- On Linux, add `--add-host=host.docker.internal:host-gateway` to `docker run`.
- If `--endpoint` is plain HTTP on a real network, the agent warns that the token and results are sent unencrypted.

## What it does

1. Sends 36 requests to `--target` and records each response.
2. Uploads the recorded responses and the token with `POST {endpoint}/api/uploads`. Every retry of the
   same scan carries the same random `uploadId`. The agent retries up to 5 times on network errors, 5xx, 408 and 429.

### What gets recorded

One entry per request:

```json
{
  "id": "sql_get_1",
  "tests": ["SQL_INJECTION"],
  "payload": "' OR '1'='1",
  "request":  { "method": "GET", "url": "http://localhost:4000/api/user?id=..." },
  "response": { "status": 500, "statusText": "Internal Server Error",
                "headers": { "content-type": "application/json" },
                "body": "{...raw text...}", "bodyBytes": 123 },
  "durationMs": 12
}
```

- If a request got no response, the entry has `"error"` (for example `ECONNREFUSED` or `timeout`) instead of `response`.
- Bodies over 64 KB are cut and marked `bodyTruncated: true`.
- The 20 rate-limit requests keep only status and headers (`bodyOmitted: true`).
- The plain GET (`baseline_get`) is shared by the authentication, security-header and sensitive-data checks.
- Responses come from your real app and can contain real data.

## Output

| Situation | Message |
|---|---|
| Upload accepted (2xx) | `Test completed successfully. Your results have been sent to PreFlight.` |
| Token rejected (401/403) | `Invalid token. Copy your token from the PreFlight dashboard and try again.` |
| Target unreachable, or upload failed after 5 attempts | `Test failed. Please try running the test again.` |

Exit code: `0` success, `1` failure, `2` invalid arguments, `130` interrupted.

## Build and publish (Docker Hub)

Run from the project root (the folder that contains `agent/`):

```bash
docker buildx build --platform linux/amd64,linux/arm64 \
  -f agent/Dockerfile -t <dockerhub-user>/preflight-agent:latest --push .
```
