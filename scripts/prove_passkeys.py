"""pnpm prove helper: G5 and G7 against a real core + dashboard, using Playwright's virtual
WebAuthn authenticator (a real passkey ceremony, the verifier is not mocked).
Prints one line: PROVE_RESULT {json}. The caller reads the JSON; pass/fail lives in it."""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

REPO = Path(__file__).resolve().parent.parent
CORE_PORT, DASH_PORT = 4031, 3031
CORE = f"http://127.0.0.1:{CORE_PORT}"
DASH = f"http://localhost:{DASH_PORT}"
FLAG = "checkout_w2"


def wait_http(url, timeout=40.0):
    end = time.time() + timeout
    while time.time() < end:
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status < 500:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"timeout waiting for {url}")


def call(method, url, body=None, headers=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            raw = r.read().decode()
            return r.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw) if raw else {}
        except Exception:
            return e.code, {"raw": raw[:200]}


def human(page, method, path, body):
    """Call the core as the logged-in human (session cookie + CSRF) without any passkey assertion."""
    return page.evaluate(
        """async ([method, path, body]) => {
          const m = document.cookie.match(/parachute_csrf=([^;]+)/);
          const r = await fetch('/api/parachute' + path, {method, headers: {'content-type': 'application/json', 'x-parachute-csrf': m ? decodeURIComponent(m[1]) : ''}, body: JSON.stringify(body)});
          let j = {}; try { j = await r.json(); } catch (e) {}
          return [r.status, j];
        }""",
        [method, path, body],
    )


def release_view(agent_key):
    return call("GET", f"{CORE}/api/parachute/releases/{FLAG}", headers={"x-parachute-key": agent_key})[1].get("release", {})


def wait_mode(agent_key, mode):
    for _ in range(40):
        if release_view(agent_key).get("settings", {}).get("mode") == mode:
            return True
        time.sleep(0.25)
    return False


def main():
    result = {}
    env_core = {**os.environ, "TEST_CORE_PORT": str(CORE_PORT), "DEMO_MODE": "true"}
    core = subprocess.Popen(["node", str(REPO / "apps/dashboard/e2e/boot_w2_backend.mjs")], cwd=str(REPO), env=env_core,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    boot = None
    end = time.time() + 20
    while time.time() < end:
        line = core.stdout.readline().strip()
        if line.startswith("{") and '"ready":true' in line:
            boot = json.loads(line)
            break
    if not boot:
        print("PROVE_RESULT " + json.dumps({"error": "core failed to start"}))
        return
    ingest_key, agent_key = boot["ingestKey"], boot["agentKey"]
    dash = subprocess.Popen(f"pnpm --filter @parachute-dev/dashboard start -p {DASH_PORT}", cwd=str(REPO),
                            env={**os.environ, "NIGHTWATCH_CORE_URL": CORE, "PORT": str(DASH_PORT)}, shell=True,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        wait_http(f"{CORE}/api/parachute/health", 25)
        wait_http(f"{DASH}/", 40)
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            ctx = browser.new_context(viewport={"width": 1280, "height": 900})
            page = ctx.new_page()
            cdp = ctx.new_cdp_session(page)
            cdp.send("WebAuthn.enable")
            cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
                "protocol": "ctap2", "transport": "internal", "hasResidentKey": True,
                "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})

            page.goto(f"{DASH}/login", wait_until="networkidle")
            page.get_by_label("Owner Username").fill("alice")
            page.get_by_label("Display Name").fill("Alice Owner")
            page.get_by_label("Password Fallback (min 4 chars)").fill("alice-prove-pass")
            page.get_by_test_id("bootstrap-submit-btn").click()
            expect(page.get_by_test_id("login-status-msg")).to_contain_text("@alice")
            page.get_by_test_id("register-passkey-btn").click()
            expect(page.get_by_test_id("login-status-msg")).to_contain_text("registered", timeout=8000)

            # ---------- G5: only passkey-verified humans raise risk ----------
            checks, ok = [], True
            st_a, _ = call("POST", f"{CORE}/api/parachute/releases/{FLAG}/settings", {"mode": "live"}, {"x-parachute-key": agent_key})
            checks.append(f"agent key raise->{st_a}")
            ok &= st_a in (401, 403)
            st_c, _ = call("POST", f"{CORE}/api/parachute/releases/{FLAG}/confirmations", {"approver": "alice"})
            checks.append(f"localhost/approver-name->{st_c}")
            ok &= st_c == 403
            st_h, _ = human(page, "POST", f"/releases/{FLAG}/settings", {"mode": "live"})
            checks.append(f"owner session without passkey->{st_h}")
            ok &= st_h in (401, 403)
            ok &= release_view(agent_key).get("settings", {}).get("mode") == "shadow"
            page.goto(f"{DASH}/releases/{FLAG}", wait_until="networkidle")
            page.get_by_test_id("mode-switch-live").click()
            expect(page.get_by_test_id("passkey-stepup-modal")).to_be_visible()
            page.get_by_test_id("passkey-stepup-confirm-btn").click()
            raised = wait_mode(agent_key, "live")
            checks.append(f"owner + passkey shadow->live {'applied' if raised else 'NOT applied'}")
            ok &= raised
            st_l, _ = call("POST", f"{CORE}/api/parachute/releases/{FLAG}/actions", {"action": "lower_mode", "reason": "prove"}, {"x-parachute-key": agent_key})
            lowered = release_view(agent_key).get("settings", {}).get("mode")
            checks.append(f"agent lower live->{lowered} ({st_l}, automatic, no passkey)")
            ok &= st_l == 200 and lowered == "shadow"
            page.goto(f"{DASH}/releases/{FLAG}", wait_until="networkidle")
            page.get_by_test_id("mode-switch-live").click()
            page.get_by_test_id("passkey-stepup-confirm-btn").click()
            reverted = wait_mode(agent_key, "live")
            checks.append(f"automatic action reversed by passkey human: {reverted}")
            ok &= reverted
            result["G5"] = {"pass": bool(ok), "evidence": "; ".join(checks)}

            # ---------- G7: signed budget, beyond needs fresh passkey, regression revokes ----------
            checks, ok = [], True
            page.goto(f"{DASH}/releases/{FLAG}", wait_until="networkidle")
            expect(page.get_by_test_id("budget-status-pill")).to_contain_text("NO SIGNED BUDGET")
            page.get_by_test_id("open-budget-composer-btn").click()
            expect(page.get_by_test_id("budget-composer-modal")).to_be_visible()
            page.get_by_test_id("budget-sign-passkey-btn").click()
            expect(page.get_by_test_id("budget-composer-modal")).not_to_be_visible(timeout=10000)
            expect(page.get_by_test_id("budget-status-pill")).to_contain_text("active", ignore_case=True)
            checks.append("budget 25% signed with passkey")
            inside = []
            for pct in (5, 10, 25):
                s, r = call("POST", f"{CORE}/api/parachute/releases/{FLAG}/exposure", {"targetPct": pct}, {"x-parachute-key": agent_key})
                inside.append(s)
                ok &= s == 200 and r.get("status") == "applied_inside_budget"
            checks.append(f"agent 5/10/25% inside budget->{inside}")
            s50, r50 = call("POST", f"{CORE}/api/parachute/releases/{FLAG}/exposure", {"targetPct": 50}, {"x-parachute-key": agent_key})
            checks.append(f"agent 50% beyond budget->{s50} {r50.get('status')}")
            ok &= s50 == 403 and r50.get("status") == "needs_human"
            events = [{"flag": FLAG, "mode": "live", "kind": "regression_recovered", "identity": f"prove-reg-{i}",
                       "traits": {"user_type": "logged_in", "platform": "web"},
                       "errorMessage": "TypeError: Cannot read properties of undefined (reading 'discount')", "latencyMs": 14}
                      for i in range(1, 4)]
            call("POST", f"{CORE}/api/parachute/ingest", {"events": events}, {"x-parachute-key": ingest_key})
            status, rv = None, {}
            for _ in range(40):
                rv = release_view(agent_key)
                status = (rv.get("activeBudget") or {}).get("status")
                if status == "revoked":
                    break
                time.sleep(0.25)
            checks.append(f"3 confirmed regressions -> budget {status}, exposure {rv.get('exposurePct')}%")
            ok &= status == "revoked"
            s_after, _ = call("POST", f"{CORE}/api/parachute/releases/{FLAG}/exposure", {"targetPct": 10}, {"x-parachute-key": agent_key})
            checks.append(f"agent raise after revoke->{s_after}")
            ok &= s_after in (401, 403)
            result["G7"] = {"pass": bool(ok), "evidence": "; ".join(checks)}
            browser.close()
    except Exception as e:  # report honestly as failure
        result.setdefault("G5", {"pass": False, "evidence": f"harness error: {e}"[:300]})
        result.setdefault("G7", {"pass": False, "evidence": f"harness error: {e}"[:300]})
    finally:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(dash.pid), "/F", "/T"], capture_output=True)
        else:
            dash.terminate()
        core.terminate()
    print("PROVE_RESULT " + json.dumps(result))


if __name__ == "__main__":
    main()
    sys.stdout.flush()
