"""PreFlight health checker.

Runs every 5 minutes (EventBridge). Calls the backend's deep health endpoint through the ALB
(the backend checks RDS and S3) and writes the result to S3 for the front end's Health tab.
Only the backend is checked, not the front end.
"""
import json
import os
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

import boto3

HEALTH_URL = os.environ["HEALTH_URL"]
BUCKET = os.environ["STATUS_BUCKET"]
KEY = os.environ.get("STATUS_KEY", "status/status.json")

s3 = boto3.client("s3")


def handler(event, context):
    started = time.time()
    http_status = None
    body = b""
    error = None

    try:
        request = urllib.request.Request(HEALTH_URL, headers={"User-Agent": "PreFlight-HealthChecker/1.0"})
        with urllib.request.urlopen(request, timeout=10) as response:
            http_status = response.status
            body = response.read(65536)
    except urllib.error.HTTPError as exc:  # 503 from the backend still carries the details
        http_status = exc.code
        body = exc.read(65536)
    except Exception as exc:  # unreachable, timeout, DNS ...
        error = type(exc).__name__

    try:
        detail = json.loads(body) if body else {}
    except ValueError:
        detail = {}

    result = {
        "checkedAt": datetime.now(timezone.utc).isoformat(),
        "healthy": http_status == 200 and detail.get("status") == "ok",
        "httpStatus": http_status,
        "latencyMs": int((time.time() - started) * 1000),
        "checks": detail.get("checks", {}),
        "error": error,
    }

    s3.put_object(
        Bucket=BUCKET,
        Key=KEY,
        Body=json.dumps(result).encode("utf-8"),
        ContentType="application/json",
        CacheControl="no-store",
    )
    return result
