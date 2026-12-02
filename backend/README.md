# PreFlight backend API

Node.js (Express) service that runs on Fargate behind the ALB. It owns accounts and agent tokens, receives
the agent's captured responses, analyses them, builds the PDF report in S3, and records scans in RDS PostgreSQL.

## Build and push

Fargate runs `linux/amd64`, so build for that platform (needed on Apple Silicon):

```bash
docker buildx build --platform linux/amd64 \
  -t <dockerhub-user>/preflight-api:1.0.0 \
  -t <dockerhub-user>/preflight-api:latest --push .
```

The build downloads the RDS CA bundle from AWS, so it needs internet access.

## Configuration (environment variables)

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `DB_HOST` | yes | | RDS endpoint |
| `DB_USER` | yes | | Database user |
| `DB_PASSWORD` | yes | | Database password (inject from Secrets Manager) |
| `DB_NAME` | no | `preflight` | Database name |
| `DB_PORT` | no | `5432` | |
| `DB_SSL` | no | `verify` | `verify` (checks the RDS certificate), `require` (encrypted, unverified), `disable` |
| `DB_POOL_MAX` | no | `10` | Connection pool size |
| `S3_BUCKET` | yes | | Bucket for PDF reports (private) |
| `AWS_REGION` | no | `us-east-1` | Region of the bucket |
| `JWT_SECRET` | yes | | Session signing key, at least 32 characters (inject from Secrets Manager) |
| `JWT_TTL` | no | `12h` | Session lifetime |
| `PUBLIC_BASE_URL` | no | request host | Base of report links, for example `https://preflight.example.com` |
| `PORT` | no | `3000` | |
| `UPLOAD_LIMIT` | no | `10mb` | Maximum agent upload size |
| `AUTH_RATE_LIMIT` | no | `30` | Sign-in / sign-up requests per IP per 15 minutes, per task |
| `UPLOAD_RATE_LIMIT` | no | `60` | Uploads per IP per 15 minutes, per task |
| `PROCESSING_TIMEOUT_MINUTES` | no | `5` | A scan stuck in `PROCESSING` longer than this can be taken over by a retry |

The service creates its tables on startup (`users`, `scans`). The task role needs `s3:PutObject`,
`s3:GetObject` and `s3:ListBucket` on the reports bucket.

ALB target group: port `3000`, health check path `/api/health`.
Route `/api/*` and `/r/*` to this service.

## API

| Method and path | Auth | Purpose |
|---|---|---|
| `POST /api/auth/signup` | none | `{ email, password }`. Creates the account and its agent token. Returns `{ accessToken, user }` |
| `POST /api/auth/signin` | none | `{ email, password }`. Returns `{ accessToken, user }` |
| `GET /api/me` | session | `{ id, email, agentToken, createdAt }` |
| `POST /api/me/token/regenerate` | session | Replaces the agent token. Returns `{ agentToken }` |
| `GET /api/scans` | session | The user's scans, newest first. `?limit=` (max 100), `?before=` (the previous page's `nextBefore`) |
| `POST /api/uploads` | agent token | Agent upload (below) |
| `GET /api/uploads/{uploadId}` | agent token or session | `{ uploadId, status, reportId?, reportUrl? }` for the owner's upload |
| `GET /r/{reportId}` | none (link) | Streams the PDF from S3 |
| `GET /api/health` | none | Liveness. Does not touch RDS or S3 |
| `GET /api/health/deep` | none | Checks RDS and S3. `200` or `503` with `{ status, checkedAt, checks }` |

Session calls send `Authorization: Bearer <accessToken>`.

### Agent upload

`POST /api/uploads` with `{ uploadId, agentVersion, token, targetUrl, scannedAt, captures }`.

| Response | Meaning |
|---|---|
| `201 { uploadId, status: "COMPLETED", reportId, reportUrl }` | Report built |
| `200` (same body) | The same `uploadId` was already done (a retry): the stored link is returned |
| `202 { uploadId, status: "PROCESSING" }` | The same `uploadId` is still being processed |
| `400` | Invalid payload |
| `401` | Token does not match a user |
| `413` | Body larger than `UPLOAD_LIMIT` |
| `429` | Rate limited |
| `500` / `503` | Failed or not ready; retry with the same `uploadId` (a failed scan is rebuilt) |

Duplicate protection is `INSERT ... ON CONFLICT (user_id, upload_id) DO NOTHING`.

## Data

- `users`: `id`, `email` (unique), `password_hash` (scrypt), `agent_token` (unique), `created_at`
- `scans`: `id` (also the report ID), `user_id`, `upload_id`, `status` (`PROCESSING`, `COMPLETED`, `FAILED`),
  `target_url`, `scanned_at`, `summary`, `report_key` (S3 key), `error`, `created_at`, `updated_at`;
  unique `(user_id, upload_id)`; index `(user_id, created_at DESC)`

Only the summary counts are stored in the database. Findings exist only in the PDF and never include
excerpts of the scanned app's responses.

## Security tests

`AUTH_MISSING`, `SQL_INJECTION`, `NOSQL_INJECTION`, `RATE_LIMITING`, `SECURITY_HEADERS`,
`SENSITIVE_DATA_EXPOSURE` (rules in `src/analyzer.js`). Statuses: `PASS`, `FAIL`, `WARNING`, `ERROR`.
