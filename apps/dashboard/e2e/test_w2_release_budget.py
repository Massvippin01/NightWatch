import json
import os
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright

REPO_ROOT = Path(__file__).resolve().parents[3]
DOCS_DIR = REPO_ROOT / "docs"
CORE_PORT = 4020
DASH_PORT = 3020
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


def make_gif(frame_paths: list[Path], out_path: Path, duration_ms: int = 650) -> None:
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
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        return e.code, json.loads(raw) if raw else {}


def test_w2_release_budget_flow_and_capture_media(tmp_path: Path) -> None:
    env_core = {
        **os.environ,
        "TEST_CORE_PORT": str(CORE_PORT),
        "DEMO_MODE": "true",
        "PARACHUTE_PUBLIC_URL": DASH_URL,
    }
    core_proc = subprocess.Popen(
        ["node", str(REPO_ROOT / "apps/dashboard/e2e/boot_w2_backend.mjs")],
        cwd=str(REPO_ROOT),
        env=env_core,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    assert core_proc.stdout is not None
    ready_line = ""
    deadline = time.time() + 20
    while time.time() < deadline:
        line = core_proc.stdout.readline().strip()
        if line.startswith("{") and '"ready":true' in line:
            ready_line = line
            break
    assert ready_line, "W2 core backend failed to start"
    boot_info = json.loads(ready_line)
    ingest_key = boot_info["ingestKey"]
    agent_key = boot_info["agentKey"]

    env_dash = {
        **os.environ,
        "NIGHTWATCH_CORE_URL": CORE_URL,
        "PARACHUTE_PUBLIC_URL": DASH_URL,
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
        frames_dir = tmp_path / "w2_frames"
        frames_dir.mkdir(parents=True, exist_ok=True)
        gif_frames: list[Path] = []

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1280, "height": 880})
            page = context.new_page()

            cdp = context.new_cdp_session(page)
            cdp.send("WebAuthn.enable")
            cdp.send(
                "WebAuthn.addVirtualAuthenticator",
                {
                    "options": {
                        "protocol": "ctap2",
                        "transport": "internal",
                        "hasResidentKey": True,
                        "hasUserVerification": True,
                        "isUserVerified": True,
                        "automaticPresenceSimulation": True,
                    }
                },
            )

            # 1) Bootstrap Owner & register WebAuthn passkey
            page.goto(f"{DASH_URL}/login", wait_until="networkidle")
            page.get_by_label("Owner Username").fill("alice")
            page.get_by_label("Display Name").fill("Alice Owner")
            page.get_by_label("Password Fallback (min 4 chars)").fill("alice-w2-pass")
            page.get_by_test_id("bootstrap-submit-btn").click()
            expect(page.get_by_test_id("login-status-msg")).to_contain_text("@alice")
            page.get_by_test_id("register-passkey-btn").click()
            expect(page.get_by_test_id("login-status-msg")).to_contain_text("registered ✓", timeout=8000)

            # 2) Open Release Room checkout_w2 & Budget Composer modal
            page.goto(f"{DASH_URL}/releases/checkout_w2", wait_until="networkidle")
            expect(page.get_by_test_id("release-budget-bar")).to_be_visible()
            expect(page.get_by_test_id("budget-status-pill")).to_contain_text("NO SIGNED BUDGET")

            f0 = frames_dir / "w2_0_no_budget.png"
            page.screenshot(path=str(f0))
            gif_frames.append(f0)

            page.get_by_test_id("open-budget-composer-btn").click()
            expect(page.get_by_test_id("budget-composer-modal")).to_be_visible()
            expect(page.get_by_test_id("who-moves-preview-box")).to_contain_text("flagsmith-engine", timeout=8000)
            expect(page.get_by_test_id("who-moves-preview-box")).to_contain_text("user_type=logged_in")
            expect(page.get_by_test_id("who-moves-preview-box")).to_contain_text("user_type=guest")

            f1 = frames_dir / "w2_1_composer.png"
            page.screenshot(path=str(f1))
            gif_frames.append(f1)
            page.screenshot(path=str(DOCS_DIR / "w2-budget-composer.png"), full_page=True)

            # 3) Sign autonomy budget up to 25% via WebAuthn passkey
            page.get_by_test_id("budget-sign-passkey-btn").click()
            expect(page.get_by_test_id("budget-composer-modal")).not_to_be_visible(timeout=10000)
            expect(page.get_by_test_id("budget-status-pill")).to_contain_text("active", ignore_case=True)
            expect(page.get_by_test_id("release-budget-bar")).to_contain_text("0% / 25% cap")

            f2 = frames_dir / "w2_2_signed.png"
            page.screenshot(path=str(f2))
            gif_frames.append(f2)

            # 4) Jumpmaster advances autonomously 5% -> 10% -> 25% inside budget
            for pct in (5, 10, 25):
                status, res = post_json(
                    f"{CORE_URL}/api/parachute/releases/checkout_w2/exposure",
                    {"targetPct": pct},
                    headers={"x-parachute-key": agent_key},
                )
                assert status == 200, f"Expected 200 for {pct}%, got {status}: {res}"
                assert res["status"] == "applied_inside_budget"

            # Polling refresh shows 25% / 25% cap
            expect(page.get_by_test_id("release-budget-bar")).to_contain_text("25% / 25% cap", timeout=8000)
            f3 = frames_dir / "w2_3_step25.png"
            page.screenshot(path=str(f3))
            gif_frames.append(f3)

            # 5) Jumpmaster requests 50% -> refused (403 needs_human), Inbox shows badge
            st50, res50 = post_json(
                f"{CORE_URL}/api/parachute/releases/checkout_w2/exposure",
                {"targetPct": 50},
                headers={"x-parachute-key": agent_key},
            )
            assert st50 == 403
            assert res50["status"] == "needs_human"

            page.get_by_test_id("release-tab-agent").click()
            expect(page.get_by_test_id("badge-inside-budget").first).to_be_visible(timeout=8000)
            expect(page.get_by_test_id("badge-needs-human").first).to_be_visible(timeout=8000)
            expect(page.get_by_test_id("agent-proposal-budget_request")).to_be_visible()

            f4 = frames_dir / "w2_4_needs_human.png"
            page.screenshot(path=str(f4))
            gif_frames.append(f4)

            # 6) Guest-free confirmed server regression revokes signed budget immediately & lowers exposure!
            st_reg, _ = post_json(
                f"{CORE_URL}/api/parachute/ingest",
                {
                    "events": [
                        {
                            "flag": "checkout_w2",
                            "mode": "live",
                            "kind": "regression_recovered",
                            "identity": f"member-reg-{i}",
                            "traits": {"user_type": "logged_in", "platform": "web"},
                            "errorMessage": "TypeError: Cannot read properties of undefined (reading 'discount')",
                            "latencyMs": 14,
                        }
                        for i in range(1, 4)
                    ]
                },
                headers={"x-parachute-key": ingest_key},
            )
            assert st_reg == 200

            expect(page.get_by_test_id("budget-status-pill")).to_contain_text("revoked", ignore_case=True, timeout=8000)
            expect(page.get_by_test_id("release-budget-bar")).to_contain_text("5% / 25% cap")
            page.screenshot(path=str(DOCS_DIR / "w2-budget-revoked.png"), full_page=True)

            f5 = frames_dir / "w2_5_revoked.png"
            page.screenshot(path=str(f5))
            gif_frames.append(f5)
            make_gif(gif_frames, DOCS_DIR / "w2-budget-signing.gif", duration_ms=850)

            browser.close()
    finally:
        subprocess.run(["taskkill", "/PID", str(dash_proc.pid), "/F", "/T"], capture_output=True) if os.name == "nt" else dash_proc.terminate()
        core_proc.terminate()
        try:
            dash_proc.wait(timeout=5)
        except Exception:
            dash_proc.kill()
        try:
            core_proc.wait(timeout=5)
        except Exception:
            core_proc.kill()
