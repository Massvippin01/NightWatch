"""PHASE W6 hosted-mode check: PRODUCTION builds of dashboard and core on DIFFERENT origins
(dashboard http://localhost:3101, core http://127.0.0.1:4101). Verifies, with a real browser and the Playwright
virtual WebAuthn authenticator: wake gate not shown locally, live demo story with passkey signing, all API calls
via the same-origin proxy (the only direct core request is the SSE stream), WebAuthn rpID/origin from
PARACHUTE_PUBLIC_URL only, signed short-lived stream token + CORS limited to the dashboard origin, cookies first-party
to the dashboard, and live-stream auto-reconnect after the core restarts."""
import json
import os
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

REPO_ROOT = Path(__file__).resolve().parents[3]
CORE_PORT = 4101
DASH_PORT = 3101
CORE_URL = f"http://127.0.0.1:{CORE_PORT}"
DASH_URL = f"http://localhost:{DASH_PORT}"
FLAG = "judge_checkout"


def wait_http(url: str, timeout: float = 60.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status < 500:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Timed out waiting for {url}")


def raw(url: str, method="GET", body=None, headers=None):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, method=method, headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=6) as r:
            return r.status, dict(r.headers), r.read(2048).decode()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode()


def start_core(db_dir: str, env_extra: dict | None = None):
    env = {**os.environ, "TEST_CORE_PORT": str(CORE_PORT), "TEST_DB_DIR": db_dir, "PARACHUTE_PUBLIC_URL": DASH_URL, "PARACHUTE_CORE_PUBLIC_URL": CORE_URL, **(env_extra or {})}
    p = subprocess.Popen(["node", str(REPO_ROOT / "apps/dashboard/e2e/boot_hosted_backend.mjs")], cwd=str(REPO_ROOT), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    deadline = time.time() + 25
    while time.time() < deadline:
        line = p.stdout.readline().strip()
        if '"ready":true' in line:
            return p
    raise RuntimeError("hosted core failed to start")


def add_virtual_authenticator(context, page):
    cdp = context.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {"protocol": "ctap2", "transport": "internal", "hasResidentKey": True, "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})


def test_hosted_mode_different_origins() -> None:
    db_dir = tempfile.mkdtemp(prefix="parachute-hosted-db-")
    core = start_core(db_dir)
    env_dash = {**os.environ, "NIGHTWATCH_CORE_URL": CORE_URL, "PARACHUTE_PUBLIC_URL": DASH_URL, "PARACHUTE_CORE_PUBLIC_URL": CORE_URL}
    dash = subprocess.Popen(f"pnpm --filter @parachute-dev/dashboard start -p {DASH_PORT}", cwd=str(REPO_ROOT), env=env_dash, shell=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        wait_http(f"{CORE_URL}/api/parachute/health", 25)
        wait_http(f"{DASH_URL}/", 60)
        direct_core_requests: list[str] = []
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            ctx = browser.new_context(viewport={"width": 1280, "height": 900})
            page = ctx.new_page()
            add_virtual_authenticator(ctx, page)
            page.on("request", lambda r: direct_core_requests.append(f"{r.method} {r.url}") if r.url.startswith(CORE_URL) else None)

            # 1. Live demo story through the proxy, passkey sign, rescue
            page.goto(f"{DASH_URL}/demo", wait_until="networkidle")
            assert page.get_by_test_id("wake-screen").count() == 0
            page.get_by_test_id("reset-story").click()
            page.get_by_test_id("next-step").click()
            expect(page.get_by_test_id("story-caption")).to_contain_text("Step 1 of 5")
            page.get_by_test_id("next-step").click()
            page.get_by_test_id("next-step").click()
            expect(page.get_by_test_id("sign-panel")).to_be_visible()
            page.get_by_test_id("sign-budget").click()
            expect(page.get_by_test_id("story-budget")).to_contain_text("Approved by @visitor-", timeout=15000)
            page.get_by_test_id("next-step").click()
            expect(page.get_by_test_id("story-rescue")).to_contain_text("user_type=guest", timeout=15000)
            expect(page.get_by_test_id("story-stage")).to_contain_text("Customers rescued")

            # 2. cookies are first-party to the dashboard only; HttpOnly session cookie
            cookies = ctx.cookies()
            sess = [c for c in cookies if c["name"] == "parachute_session"]
            assert sess and sess[0]["httpOnly"] and sess[0]["domain"] in ("localhost", ".localhost"), cookies
            assert not [c for c in cookies if "127.0.0.1" in c["domain"]]

            # 3. live stream on the release page: direct SSE to the core origin with a signed token
            page.goto(f"{DASH_URL}/releases/{FLAG}", wait_until="networkidle")
            expect(page.get_by_test_id("sse-status-pill")).to_contain_text("SSE Connected", timeout=15000)

            # 4. the ONLY browser request that reaches the core origin directly is the SSE stream
            others = [r for r in direct_core_requests if "/stream?token=" not in r]
            assert not others, others
            assert any("/stream?token=" in r for r in direct_core_requests)

            # 5. reconnect after the core goes away and comes back (cold start)
            core.terminate()
            core.wait(timeout=10)
            expect(page.get_by_test_id("sse-status-pill")).to_contain_text("Connecting SSE", timeout=20000)
            core = start_core(db_dir)
            expect(page.get_by_test_id("sse-status-pill")).to_contain_text("SSE Connected", timeout=40000)
            browser.close()

        # 6. stream auth and CORS, from outside the browser
        st, _, body = raw(f"{DASH_URL}/api/parachute/stream-token", "POST", {"flag": FLAG})
        assert st == 200, body
        tok = json.loads(body)
        assert tok["streamUrl"].startswith(CORE_URL)
        assert raw(f"{CORE_URL}/api/parachute/releases/{FLAG}/stream")[0] == 401
        assert raw(f"{CORE_URL}/api/parachute/releases/other_flag/stream?token={tok['token']}")[0] == 401
        assert raw(f"{CORE_URL}/api/parachute/releases/{FLAG}/stream?token={tok['token']}", headers={"Origin": "https://evil.example"})[0] == 403
        import http.client
        conn = http.client.HTTPConnection("127.0.0.1", CORE_PORT, timeout=4)
        conn.request("GET", f"/api/parachute/releases/{FLAG}/stream?token={tok['token']}", headers={"Origin": DASH_URL})
        resp = conn.getresponse()
        assert resp.status == 200 and resp.getheader("Access-Control-Allow-Origin") == DASH_URL
        conn.close()
    finally:
        for proc in (dash, core):
            try:
                proc.terminate()
            except Exception:
                pass
        shutil.rmtree(db_dir, ignore_errors=True)


def test_hosted_first_owner_needs_setup_secret() -> None:
    """A fresh hosted deploy: the first owner can be created from the login page only with PARACHUTE_BOOTSTRAP_SECRET."""
    db_dir = tempfile.mkdtemp(prefix="parachute-hosted-boot-")
    core = start_core(db_dir, {"PARACHUTE_BOOTSTRAP_SECRET": "test-setup-secret"})
    env_dash = {**os.environ, "NIGHTWATCH_CORE_URL": CORE_URL, "PARACHUTE_PUBLIC_URL": DASH_URL, "PARACHUTE_CORE_PUBLIC_URL": CORE_URL}
    dash = subprocess.Popen(f"pnpm --filter @parachute-dev/dashboard start -p {DASH_PORT}", cwd=str(REPO_ROOT), env=env_dash, shell=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        wait_http(f"{DASH_URL}/", 60)
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            page = browser.new_page()
            page.goto(f"{DASH_URL}/login", wait_until="networkidle")
            page.fill("#boot-username", "owner1")
            page.fill("#boot-password", "pass1234")
            page.get_by_test_id("bootstrap-submit-btn").click()
            expect(page.get_by_test_id("bootstrap-secret-input")).to_be_visible()
            expect(page.get_by_test_id("login-error-msg")).to_contain_text("setup secret")
            page.get_by_test_id("bootstrap-secret-input").fill("wrong")
            page.get_by_test_id("bootstrap-submit-btn").click()
            expect(page.get_by_test_id("login-error-msg")).to_contain_text("setup secret")
            page.get_by_test_id("bootstrap-secret-input").fill("test-setup-secret")
            page.get_by_test_id("bootstrap-submit-btn").click()
            expect(page.get_by_test_id("login-status-msg")).to_contain_text("Owner account '@owner1' created", timeout=10000)
            browser.close()
    finally:
        for proc in (dash, core):
            try:
                proc.terminate()
            except Exception:
                pass
        shutil.rmtree(db_dir, ignore_errors=True)
