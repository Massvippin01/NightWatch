import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright

REPO_ROOT = Path(__file__).resolve().parents[3]
DOCS_DIR = REPO_ROOT / "docs"
CORE_PORT = 4019
DASH_PORT = 3019
CORE_URL = f"http://127.0.0.1:{CORE_PORT}"
DASH_URL = f"http://localhost:{DASH_PORT}"


def wait_http(url: str, timeout: float = 30.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status < 500:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Timed out waiting for {url}")


def make_gif(frame_paths: list[Path], out_path: Path, duration_ms: int = 500) -> None:
    frames = [Image.open(p).convert("RGB") for p in frame_paths]
    frames[0].save(
        out_path,
        save_all=True,
        append_images=frames[1:],
        duration=duration_ms,
        loop=0,
        optimize=True,
    )


def post_json(url: str, body: dict, headers: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={"Content-Type": "application/json", **(headers or {})},
    )
    with urllib.request.urlopen(req, timeout=5) as r:
        return r.status, json.loads(r.read().decode("utf-8"))


def test_full_dashboard_e2e_and_capture_media(tmp_path: Path) -> None:
    env_core = {**os.environ, "TEST_CORE_PORT": str(CORE_PORT)}
    core_proc = subprocess.Popen(
        ["node", str(REPO_ROOT / "apps/dashboard/e2e/boot_test_backend.mjs")],
        cwd=str(REPO_ROOT),
        env=env_core,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    assert core_proc.stdout is not None
    ready_line = ""
    deadline = time.time() + 15
    while time.time() < deadline:
        line = core_proc.stdout.readline().strip()
        if line.startswith("{") and '"ready":true' in line:
            ready_line = line
            break
    assert ready_line, "Core backend failed to start cleanly"
    boot_info = json.loads(ready_line)
    ingest_key = boot_info["ingestKey"]

    env_dash = {
        **os.environ,
        "NIGHTWATCH_CORE_URL": CORE_URL,
        "PORT": str(DASH_PORT),
    }
    dash_proc = subprocess.Popen(
        f"pnpm --filter @parachute-dev/dashboard start -p {DASH_PORT}",
        cwd=str(REPO_ROOT),
        env=env_dash,
        shell=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )

    try:
        wait_http(f"{CORE_URL}/api/parachute/health", 20)
        wait_http(f"{DASH_URL}/", 30)

        DOCS_DIR.mkdir(parents=True, exist_ok=True)
        frames_dir = tmp_path / "gif_frames"
        frames_dir.mkdir(parents=True, exist_ok=True)

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1280, "height": 860})
            page = context.new_page()

            page_errors: list[str] = []
            server_500s: list[str] = []
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))
            page.on(
                "response",
                lambda r: server_500s.append(f"{r.status} {r.url}") if r.status >= 500 else None,
            )

            # 1) Overview page: Theme toggle, Keyboard shortcuts, Release card, Screenshot
            page.goto(f"{DASH_URL}/", wait_until="networkidle")
            expect(page.get_by_text("pricing_v2").first).to_be_visible()
            expect(page.get_by_text("Live in Flagsmith ✓").first).to_be_visible()

            # Light/Dark toggle works cleanly
            theme_btn = page.get_by_role("button", name="Switch to light mode")
            if theme_btn.count() > 0:
                theme_btn.click()
                expect(page.locator("html")).not_to_have_class("dark")
                page.get_by_role("button", name="Switch to dark mode").click()
                expect(page.locator("html")).to_have_class("dark")

            # Keyboard shortcuts modal via '?'
            page.keyboard.press("?")
            expect(page.get_by_role("dialog", name="Keyboard shortcuts")).to_be_visible()
            page.keyboard.press("Escape")
            expect(page.get_by_role("dialog", name="Keyboard shortcuts")).not_to_be_visible()

            page.screenshot(path=str(DOCS_DIR / "page-overview.png"), full_page=True)

            # 2) Connect Wizard (/setup): Flag snippets + Live first-event check
            page.get_by_role("link", name="Connect", exact=True).click()
            page.wait_for_url(f"{DASH_URL}/setup")
            expect(page.get_by_text("2-Minute Flag Connect & Snippet Generator")).to_be_visible()
            page.get_by_label("Flagsmith feature flag name").fill("checkout_wizard_flag")
            expect(page.get_by_test_id("connect-snippet-code")).to_contain_text("checkout_wizard_flag")
            page.get_by_role("tab", name="Python SDK").click()
            expect(page.get_by_test_id("connect-snippet-code")).to_contain_text("from parachute_sdk import")
            page.get_by_role("button", name="Send Live First-Event Check").click()
            expect(page.get_by_test_id("connect-first-event-ok")).to_be_visible(timeout=10000)
            page.screenshot(path=str(DOCS_DIR / "page-connect-wizard.png"), full_page=True)

            # 3) Release Room (/releases/pricing_v2) -> Live Tab, SSE & Parachute Opening GIF
            page.goto(f"{DASH_URL}/releases/pricing_v2", wait_until="networkidle")
            expect(page.get_by_test_id("live-four-counters")).to_be_visible()
            expect(page.get_by_test_id("sse-status-pill")).to_contain_text("SSE Connected", timeout=10000)

            # Record Parachute Opening GIF while streaming a real live fallback over ingest API!
            gif1_frames: list[Path] = []
            f0 = frames_dir / "chute_0.png"
            page.screenshot(path=str(f0))
            gif1_frames.append(f0)

            post_json(
                f"{CORE_URL}/api/parachute/ingest",
                {
                    "events": [
                        {
                            "flag": "pricing_v2",
                            "mode": "live",
                            "kind": "regression_recovered",
                            "identity": "sse-live-guest-99",
                            "traits": {"user_type": "logged_in", "platform": "web"},
                            "errorMessage": "SSE demo recovered crash in next()",
                            "latencyMs": 11,
                        }
                    ]
                },
                headers={"x-parachute-key": ingest_key},
            )
            expect(page.get_by_test_id("live-sse-stream-list")).to_contain_text("sse-live-guest-99", timeout=8000)
            for idx in range(1, 5):
                time.sleep(0.2)
                fp = frames_dir / f"chute_{idx}.png"
                page.screenshot(path=str(fp))
                gif1_frames.append(fp)
            make_gif(gif1_frames, DOCS_DIR / "parachute-opening.gif", duration_ms=420)
            page.screenshot(path=str(DOCS_DIR / "page-release-live.png"), full_page=True)

            # Viewer role CANNOT raise risk; Approver CAN raise risk with confirmation; Lowering risk is 1 click
            page.get_by_test_id("mode-switch-shadow").click()  # 1-click lower live -> shadow
            expect(page.get_by_text("mode: shadow").first).to_be_visible(timeout=8000)

            page.get_by_label("Logged-in user session").select_option(label="Bob (viewer)")
            page.get_by_test_id("mode-switch-live").click()
            expect(page.get_by_text("Blocked: logged-in user 'Bob'")).to_be_visible()

            page.get_by_label("Logged-in user session").select_option(label="Alice (approver)")
            page.get_by_test_id("mode-switch-live").click()
            expect(page.get_by_test_id("live-mode-confirmation")).to_be_visible()
            page.get_by_role("button", name="Confirm & Push to Flagsmith").click()
            expect(page.get_by_text("mode: live").first).to_be_visible(timeout=8000)

            # 4) Shadow Tab + Shadow Diff GIF
            page.get_by_test_id("release-tab-shadow").click()
            expect(page.get_by_test_id("shadow-group-coupon=LOYALTY10, user_type=guest")).to_be_visible()
            gif2_frames: list[Path] = []
            s0 = frames_dir / "shadow_0.png"
            page.screenshot(path=str(s0))
            gif2_frames.append(s0)
            page.get_by_role("button", name="Ignore").first.click()
            time.sleep(0.5)
            s1 = frames_dir / "shadow_1.png"
            page.screenshot(path=str(s1))
            gif2_frames.append(s1)
            page.screenshot(path=str(DOCS_DIR / "page-release-shadow.png"), full_page=True)
            make_gif(gif2_frames, DOCS_DIR / "shadow-diff.gif", duration_ms=700)

            # 5) Failures Tab
            page.get_by_test_id("release-tab-failures").click()
            expect(page.get_by_text("Cannot read properties of undefined")).to_be_visible()
            page.screenshot(path=str(DOCS_DIR / "page-release-failures.png"), full_page=True)

            # 6) Users Tab + Unquarantine button
            page.get_by_test_id("release-tab-users").click()
            expect(page.get_by_text("guest-1")).to_be_visible()
            page.get_by_role("button", name="Unquarantine").first.click()
            time.sleep(0.6)
            page.screenshot(path=str(DOCS_DIR / "page-release-users.png"), full_page=True)

            # 7) Settings Tab (all SPEC settings + validation + preview + save Live in Flagsmith ✓ + Undo) + Settings GIF
            page.get_by_test_id("release-tab-settings").click()
            expect(page.get_by_test_id("settings-what-changes-preview")).to_be_visible()
            # Validation test
            page.get_by_label("Timeout (ms)").fill("5")
            expect(page.get_by_text("Timeout must be between 10 ms and 60,000 ms.")).to_be_visible()
            expect(page.get_by_test_id("settings-save-btn")).to_be_disabled()
            page.get_by_label("Timeout (ms)").fill("200")
            expect(page.get_by_test_id("settings-save-btn")).to_be_enabled()

            gif3_frames: list[Path] = []
            st0 = frames_dir / "settings_0.png"
            page.screenshot(path=str(st0))
            gif3_frames.append(st0)

            page.get_by_test_id("settings-save-btn").click()
            expect(page.get_by_test_id("settings-saved-banner")).to_contain_text("Live in Flagsmith ✓", timeout=8000)
            st1 = frames_dir / "settings_1.png"
            page.screenshot(path=str(st1))
            gif3_frames.append(st1)

            page.get_by_test_id("settings-undo-btn").click()
            expect(page.get_by_test_id("settings-saved-banner")).to_contain_text("Reverted to", timeout=8000)
            st2 = frames_dir / "settings_2.png"
            page.screenshot(path=str(st2))
            gif3_frames.append(st2)
            make_gif(gif3_frames, DOCS_DIR / "settings-live.gif", duration_ms=750)
            page.screenshot(path=str(DOCS_DIR / "page-release-settings.png"), full_page=True)

            # 8) History Tab
            page.get_by_test_id("release-tab-history").click()
            expect(page.get_by_text("Settings Versions")).to_be_visible()
            page.screenshot(path=str(DOCS_DIR / "page-release-history.png"), full_page=True)

            # 9) Project Settings (/settings)
            page.get_by_role("link", name="Project Settings").click()
            page.wait_for_url(f"{DASH_URL}/settings")
            page.get_by_label("Key label").fill("playwright-browser-key")
            page.get_by_label("Scope").select_option("browser")
            page.get_by_role("button", name="Create Scoped Key").click()
            expect(page.get_by_text("New key secret (copy once):")).to_be_visible(timeout=8000)
            page.get_by_role("button", name="Revoke").last.click()
            expect(page.get_by_text("API key revoked ✓")).to_be_visible(timeout=8000)

            page.get_by_role("button", name="Send Test Notification").click()
            expect(page.get_by_text("Test notification recorded ✓")).to_be_visible(timeout=8000)
            page.evaluate("window.scrollTo(0, 0)")
            page.screenshot(path=str(DOCS_DIR / "page-project-settings.png"), full_page=True)

            # 10) Audit Log (/audit)
            page.get_by_role("link", name="Audit Log").click()
            page.wait_for_url(f"{DASH_URL}/audit")
            expect(page.get_by_text("api_key_revoked")).to_be_visible()
            page.screenshot(path=str(DOCS_DIR / "page-audit-log.png"), full_page=True)

            # 11) Mobile responsiveness check (390x844, zero horizontal overflow)
            page.set_viewport_size({"width": 390, "height": 844})
            page.goto(f"{DASH_URL}/releases/pricing_v2", wait_until="networkidle")
            overflow = page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 2")
            assert not overflow, "Mobile layout overflowed horizontally"

            assert page_errors == [], f"Uncaught page errors: {page_errors}"
            assert server_500s == [], f"HTTP 5xx errors: {server_500s}"
            browser.close()
    finally:
        dash_proc.terminate()
        core_proc.terminate()
        try:
            dash_proc.wait(timeout=5)
        except Exception:
            dash_proc.kill()
        try:
            core_proc.wait(timeout=5)
        except Exception:
            core_proc.kill()
