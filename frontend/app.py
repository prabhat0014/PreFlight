"""PreFlight front end: sign in, get your token, run the agent, see your reports and the system status.

Settings come from environment variables:
  BACKEND_URL    address of the PreFlight API (the ALB), for example http://my-alb.us-east-1.elb.amazonaws.com
  STATUS_BUCKET  S3 bucket that holds the health result written by the health-checker Lambda
  STATUS_KEY     key of that result (default status/status.json)
  AWS_REGION     region of the bucket (default us-east-1)
  AGENT_IMAGE    Docker Hub image of the agent shown in the command (default saipeddi/preflight-agent)
  PUBLIC_URL     optional: address shown to users as the agent's --endpoint (default BACKEND_URL)

The agent token is shown only twice in a user's life: when the account is created and after each regeneration.
It is never fetched again, and it is never written into the command shown on the page.
"""
import json
import os
import re
import shlex
from datetime import datetime, timezone

import requests
import streamlit as st

BACKEND_URL = os.getenv("BACKEND_URL", "http://localhost:3000").rstrip("/")
PUBLIC_URL = (os.getenv("PUBLIC_URL") or BACKEND_URL).rstrip("/")
AGENT_IMAGE = os.getenv("AGENT_IMAGE", "saipeddi/preflight-agent")
STATUS_BUCKET = os.getenv("STATUS_BUCKET", "")
STATUS_KEY = os.getenv("STATUS_KEY", "status/status.json")
AWS_REGION = os.getenv("AWS_REGION", "us-east-1")

st.set_page_config(page_title="PreFlight", page_icon="✈️", layout="wide")

st.markdown(
    """
    <style>
      #MainMenu, footer {visibility: hidden;}
      .block-container {padding-top: 4.5rem;}
      .pf-title {font-size: 2.3rem; font-weight: 800; letter-spacing: .02em; line-height: 1.1;}
      .pf-tag {color: #8FB4E8; margin: .2rem 0 1.2rem 0;}
    </style>
    """,
    unsafe_allow_html=True,
)


# ---------------------------------------------------------------- backend calls

class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def api(method, path, token=None, **kwargs):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    try:
        response = requests.request(method, f"{BACKEND_URL}{path}", headers=headers, timeout=15, **kwargs)
    except requests.RequestException:
        raise ApiError(0, "Can't reach the PreFlight service. Please try again in a moment.")
    if response.status_code >= 400:
        try:
            message = response.json().get("error", "Something went wrong.")
        except ValueError:
            message = "Something went wrong."
        raise ApiError(response.status_code, message)
    return response.json()


def sign_out():
    for key in ("token", "email", "new_token"):
        st.session_state.pop(key, None)


def authed(method, path, **kwargs):
    """Call the API as the signed-in user. An expired session sends the user back to the sign-in page."""
    try:
        return api(method, path, st.session_state.token, **kwargs)
    except ApiError as err:
        if err.status == 401:
            sign_out()
            st.session_state.notice = "Your session expired. Please sign in again."
            st.rerun()
        raise


# ---------------------------------------------------------------- helpers

def title():
    st.markdown(
        '<div class="pf-title">✈️ PreFlight</div>'
        '<div class="pf-tag">Pentest your API before takeoff.</div>',
        unsafe_allow_html=True,
    )


def plain(text):
    """Escapes Markdown so the text is shown as typed (an email would otherwise turn into a link)."""
    return re.sub(r"([\\`*_{}\[\]()#+\-.!@<>|~:])", r"\\\1", text)


def parse_time(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)


def fmt_time(value):
    try:
        return parse_time(value).strftime("%Y-%m-%d %H:%M UTC")
    except (ValueError, AttributeError):
        return str(value)


def result_text(scan):
    summary = scan.get("summary")
    if scan["status"] == "COMPLETED" and summary:
        parts = []
        if summary.get("failed"):
            parts.append(f"❌ {summary['failed']} failed")
        if summary.get("warnings"):
            parts.append(f"⚠️ {summary['warnings']} warning" + ("s" if summary["warnings"] > 1 else ""))
        if summary.get("errors"):
            parts.append(f"❓ {summary['errors']} could not run")
        if summary.get("passed"):
            parts.append(f"✅ {summary['passed']} passed")
        return " · ".join(parts) or "Done"
    return {"PROCESSING": "⏳ Processing", "FAILED": "⚠️ Failed"}.get(scan["status"], scan["status"])


# ---------------------------------------------------------------- sign in / sign up

def log_in(path, email, password, reveal_token=False):
    if not email or not password:
        st.error("Enter your email and password.")
        return
    try:
        data = api("POST", path, json={"email": email.strip(), "password": password})
    except ApiError as err:
        st.error(err.message)
        return
    access_token = data["accessToken"]

    if reveal_token:
        # New account: fetch the token once so it can be shown once. It is not kept anywhere else.
        try:
            agent_token = api("GET", "/api/me", token=access_token)["agentToken"]
        except ApiError:
            agent_token = None  # the account exists; the page then tells the user to regenerate
        st.session_state.new_token = {"value": agent_token, "reason": "created"}

    st.session_state.token = access_token
    st.session_state.email = data["user"]["email"]
    st.rerun()


def auth_view():
    _, middle, _ = st.columns([1, 2, 1])
    with middle:
        title()
        notice = st.session_state.pop("notice", None)
        if notice:
            st.info(notice)

        sign_in_tab, sign_up_tab = st.tabs(["Sign in", "Create account"])

        with sign_in_tab:
            with st.form("sign_in_form"):
                email = st.text_input("Email", key="si_email")
                password = st.text_input("Password", type="password", key="si_password")
                submitted = st.form_submit_button("Sign in", type="primary", use_container_width=True)
            if submitted:
                log_in("/api/auth/signin", email, password)

        with sign_up_tab:
            with st.form("sign_up_form"):
                email = st.text_input("Email", key="su_email")
                password = st.text_input("Password", type="password", key="su_password", help="At least 8 characters.")
                submitted = st.form_submit_button("Create account", type="primary", use_container_width=True)
            if submitted:
                if len(password) < 8:
                    st.error("Your password needs at least 8 characters.")
                else:
                    log_in("/api/auth/signup", email, password, reveal_token=True)


# ---------------------------------------------------------------- dashboard

def token_banner():
    """Shows a new token. It stays until the user confirms they saved it, then it is gone for good."""
    new = st.session_state.get("new_token")
    if not new:
        return

    with st.container(border=True):
        if new["value"] is None:
            st.info("Your account is ready. Open **Run a scan** and choose **Regenerate token** to get your token.")
            confirm_label = "OK"
        else:
            st.markdown("#### 🔑 Your token" if new["reason"] == "created" else "#### 🔑 Your new token")
            st.warning("Copy it now and keep it somewhere safe. **It won't be shown again.**")
            st.code(new["value"], language=None)
            if new["reason"] == "regenerated":
                st.caption("Your old token no longer works.")
            confirm_label = "I've saved my token"

        if st.button(confirm_label, type="primary"):
            st.session_state.pop("new_token", None)
            st.rerun()


def scans_view():
    if st.button("🔄 Refresh"):
        st.rerun()

    scans = authed("GET", "/api/scans?limit=100")["scans"]
    if not scans:
        st.info("No scans yet. Open **Run a scan** to start your first one.")
        return

    rows = [
        {
            "Scanned": fmt_time(s["scannedAt"]),
            "Target": s["targetUrl"],
            "Result": result_text(s),
            "Report": s.get("reportUrl"),
        }
        for s in scans
    ]
    st.dataframe(
        rows,
        hide_index=True,
        use_container_width=True,
        column_config={"Report": st.column_config.LinkColumn("Report", display_text="Open report")},
    )
    if len(scans) == 100:
        st.caption("Showing your 100 most recent scans.")


def run_view():
    st.markdown("#### Run a scan in 3 steps")
    st.markdown(
        "1. **Start your API** on your computer.\n"
        "2. **Run the command below** in a terminal (you need Docker). "
        "Replace `<USER_TOKEN>` with your token.\n"
        "3. **Open the Scans tab** to find your report."
    )

    target = st.text_input(
        "Your API address",
        value="http://localhost:8080/api/users",
        help="The endpoint on your machine that PreFlight should test. localhost works.",
        key="target",
    )
    # The real token is never put into this command.
    command = (
        f"docker run --rm {shlex.quote(AGENT_IMAGE)} \\\n"
        "  --token <USER_TOKEN> \\\n"
        f"  --endpoint {shlex.quote(PUBLIC_URL)} \\\n"
        f"  --target {shlex.quote(target)}"
    )
    st.code(command, language="bash")
    st.caption("On Linux, add `--add-host=host.docker.internal:host-gateway` after `--rm`.")

    st.markdown("#### Lost your token?")
    st.write("Your token is shown only when you create your account or regenerate it. If you no longer have it, make a new one.")
    with st.popover("Regenerate token"):
        st.write("This replaces your current token. Anything still using the old one will be rejected.")
        if st.button("Yes, replace my token", type="primary"):
            data = authed("POST", "/api/me/token/regenerate")
            st.session_state.new_token = {"value": data["agentToken"], "reason": "regenerated"}
            st.rerun()


@st.cache_resource
def s3_client():
    import boto3
    return boto3.client("s3", region_name=AWS_REGION)


def load_status():
    """Returns (status dict, problem). problem is None, 'not_configured', 'none_yet' or 'unreadable'."""
    if not STATUS_BUCKET:
        return None, "not_configured"
    try:
        from botocore.exceptions import ClientError
        try:
            obj = s3_client().get_object(Bucket=STATUS_BUCKET, Key=STATUS_KEY)
        except ClientError as err:
            if err.response.get("Error", {}).get("Code") in ("NoSuchKey", "404"):
                return None, "none_yet"
            return None, "unreadable"
        return json.loads(obj["Body"].read()), None
    except Exception:
        return None, "unreadable"


def component_line(label, check):
    if not check:
        return f"❓ {label}: no data"
    if check.get("ok"):
        return f"✅ {label}: working ({check.get('latencyMs', '?')} ms)"
    return f"🛑 {label}: not responding"


def status_view():
    if st.button("🔄 Refresh", key="refresh_status"):
        st.rerun()

    status, problem = load_status()
    if problem == "not_configured":
        st.info("System status isn't set up for this deployment.")
        return
    if problem == "none_yet":
        st.info("No health check has run yet. The checker runs every 5 minutes.")
        return
    if problem == "unreadable" or status is None:
        st.warning("Couldn't read the latest health result. Please try again shortly.")
        return

    try:
        age_minutes = int((datetime.now(timezone.utc) - parse_time(status["checkedAt"])).total_seconds() // 60)
    except (KeyError, ValueError):
        age_minutes = None

    if status.get("healthy"):
        st.success("✅ All systems go. PreFlight is healthy.")
    else:
        st.error("🛑 PreFlight is having problems. Scans may fail right now.")

    if age_minutes is not None and age_minutes > 12:
        st.warning("This result is more than 12 minutes old. The health checker may not be running.")

    col1, col2, col3 = st.columns(3)
    col1.metric("Last checked", "just now" if age_minutes in (None, 0) else f"{age_minutes} min ago")
    col2.metric("Response time", f"{status.get('latencyMs', '?')} ms")
    col3.metric("HTTP status", status.get("httpStatus") or "no response")

    checks = status.get("checks") or {}
    st.markdown("#### Components")
    st.markdown(component_line("Database", checks.get("database")))
    st.markdown(component_line("Report storage", checks.get("storage")))


def safely(view):
    try:
        view()
    except ApiError as err:
        st.error(err.message)


def dashboard():
    left, right = st.columns([4, 1])
    with left:
        title()
    with right:
        st.caption(f"Signed in as **{plain(st.session_state.email)}**")
        if st.button("Sign out"):
            sign_out()
            st.rerun()

    token_banner()

    scans_tab, run_tab, status_tab = st.tabs(["📋 Scans", "🚀 Run a scan", "📡 System status"])
    with scans_tab:
        safely(scans_view)
    with run_tab:
        safely(run_view)
    with status_tab:
        status_view()


if "token" in st.session_state:
    dashboard()
else:
    auth_view()
