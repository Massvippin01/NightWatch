"""PHASE W4 UI end-to-end: shell, palette, chat, tour, inbox decisions (real passkey via the virtual
authenticator), flight deck, design system, a11y/mobile/overflow checks and screenshots of every page
in the light theme (saved to docs/ui/)."""
import json
import os
import subprocess
import time
import urllib.request
from pathlib import Path

from axe_playwright_python.sync_playwright import Axe
from playwright.sync_api import expect, sync_playwright

REPO_ROOT = Path(__file__).resolve().parents[3]
UI_DIR = REPO_ROOT / "docs" / "ui"
CORE_PORT = 4041
DASH_PORT = 3041
CORE_URL = f"http://127.0.0.1:{CORE_PORT}"
DASH_URL = f"http://localhost:{DASH_PORT}"

PAGES = [
    ("inbox", "/"),
    ("releases", "/releases"),
    ("runs", "/runs"),
    ("explain-user", "/explain-user"),
    ("settings", "/settings"),
    ("connect", "/setup"),
    ("audit", "/audit"),
    ("design", "/design"),
    ("login", "/login"),
]
RELEASE_TABS = ["live", "proof", "shadow", "failures", "users", "settings", "history", "agent"]


def wait_http(url: str, timeout: float = 40.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status < 500:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Timed out waiting for {url}")


def post_json(url: str, body: dict, headers: dict | None = None) -> tuple[int, dict]:
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode(),
        method="POST",
        headers={"Content-Type": "application/json", **(headers or {})},
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:  # noqa: PERF203
        return e.code, json.loads(e.read().decode() or "{}")


def add_virtual_authenticator(context, page) -> None:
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


def goto(page, path: str, theme: str) -> None:
    page.goto(f"{DASH_URL}{path}", wait_until="networkidle")
    page.evaluate(
        "t => { document.documentElement.classList.toggle('dark', t === 'dark'); localStorage.setItem('nw-theme', t); }",
        theme,
    )
    assert page.evaluate("document.documentElement.classList.contains('dark')") == (theme == "dark")


def axe_violations(page) -> list:
    res = Axe().run(page, options={"runOnly": {"type": "tag", "values": ["wcag2a", "wcag2aa"]}})
    return [
        f"{v['id']}({v['impact']}) x{len(v['nodes'])} e.g. {v['nodes'][0]['target']}"
        for v in res.response["violations"]
    ]


def no_h_overflow(page) -> bool:
    return not page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 2")


def canvas_has_ink(page) -> bool:
    return page.evaluate(
        """() => { const c = document.querySelector('[data-testid=user-river]'); if (!c) return false;
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true; return false; }"""
    )


def test_w4_ui_end_to_end(tmp_path: Path) -> None:
    UI_DIR.mkdir(parents=True, exist_ok=True)
    env_core = {**os.environ, "TEST_CORE_PORT": str(CORE_PORT), "DEMO_MODE": "true", "PARACHUTE_PUBLIC_URL": DASH_URL}
    core = subprocess.Popen(
        ["node", str(REPO_ROOT / "apps/dashboard/e2e/boot_w4_backend.mjs")],
        cwd=str(REPO_ROOT), env=env_core, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    assert core.stdout is not None
    ready = ""
    deadline = time.time() + 25
    while time.time() < deadline:
        line = core.stdout.readline().strip()
        if line.startswith("{") and '"ready":true' in line:
            ready = line
            break
    assert ready, "W4 core backend failed to start"
    boot = json.loads(ready)
    agent_key = boot["agentKey"]
    env_dash = {**os.environ, "NIGHTWATCH_CORE_URL": CORE_URL, "PARACHUTE_PUBLIC_URL": DASH_URL, "PORT": str(DASH_PORT)}
    dash = subprocess.Popen(
        f"pnpm --filter @parachute-dev/dashboard start -p {DASH_PORT}",
        cwd=str(REPO_ROOT), env=env_dash, shell=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    console_errors: list[str] = []
    axe_found: list[str] = []
    try:
        wait_http(f"{CORE_URL}/api/parachute/health", 25)
        wait_http(f"{DASH_URL}/", 40)

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)

            # ───────── A. First-run tour (fresh storage, automation flag hidden so the tour is allowed) ─────────
            tctx = browser.new_context(viewport={"width": 1280, "height": 860})
            tctx.add_init_script("Object.defineProperty(navigator,'webdriver',{get:()=>false})")
            tpage = tctx.new_page()
            tpage.goto(f"{DASH_URL}/", wait_until="networkidle")
            tour = tpage.get_by_test_id("first-run-tour")
            expect(tour).to_be_visible()
            expect(tour).to_contain_text("1. Rehearse")
            tpage.get_by_role("button", name="Next").click()
            expect(tour).to_contain_text("2. Release")
            tpage.get_by_role("button", name="Next").click()
            tpage.get_by_role("button", name="Next").click()
            expect(tour).to_contain_text("Your Inbox")
            tpage.get_by_role("button", name="Got it").click()
            expect(tour).not_to_be_visible()
            tpage.reload(wait_until="networkidle")
            expect(tpage.get_by_test_id("first-run-tour")).to_have_count(0)
            tctx.close()

            # ───────── B. Main signed-in session ─────────
            ctx = browser.new_context(viewport={"width": 1280, "height": 900})
            page = ctx.new_page()
            add_virtual_authenticator(ctx, page)
            page.on("pageerror", lambda e: console_errors.append(f"pageerror: {e}"))
            page.on("console", lambda m: console_errors.append(f"console: {m.text}") if m.type == "error" else None)

            # signed-out shell
            page.goto(f"{DASH_URL}/", wait_until="networkidle")
            expect(page.get_by_test_id("demo-mode-banner")).to_contain_text("Judge Mode")
            expect(page.get_by_test_id("header-signin-link")).to_be_visible()
            page.get_by_test_id("header-signin-link").click()
            page.wait_for_url(f"{DASH_URL}/login")
            page.get_by_label("Owner Username").fill("alice")
            page.get_by_label("Display Name").fill("Alice Owner")
            page.get_by_label("Password Fallback (min 4 chars)").fill("alice-w4-pass")
            page.get_by_test_id("bootstrap-submit-btn").click()
            expect(page.get_by_test_id("login-status-msg")).to_contain_text("@alice")
            page.get_by_test_id("register-passkey-btn").click()
            expect(page.get_by_test_id("login-status-msg")).to_contain_text("registered", timeout=8000)
            console_errors.clear()  # pre-login 401s are correct auth behaviour; everything after must be clean

            # ───────── C. Shell: nav, switcher, palette, chat, shortcuts, account menu ─────────
            goto(page, "/", "light")
            nav = page.get_by_role("navigation", name="Primary navigation")
            for label, path in [("Releases", "/releases"), ("Jumpmaster runs", "/runs"), ("Explain user", "/explain-user"),
                                ("Settings", "/settings"), ("Inbox", "/")]:
                nav.get_by_role("link", name=label).click()
                page.wait_for_url(f"{DASH_URL}{path}")
                expect(nav.get_by_role("link", name=label)).to_have_attribute("aria-current", "page")

            page.get_by_test_id("project-switcher").click()
            expect(page.get_by_role("listbox", name="Environment")).to_contain_text("Production")
            page.keyboard.press("Escape")
            expect(page.get_by_role("listbox", name="Environment")).to_have_count(0)

            page.keyboard.press("Control+k")
            palette = page.get_by_role("dialog", name="Command palette")
            expect(palette).to_be_visible()
            page.get_by_role("combobox", name="Search commands and releases").fill("checkout_w2")
            expect(palette.get_by_role("option", name="Open release checkout_w2")).to_be_visible()
            page.keyboard.press("Enter")
            page.wait_for_url(f"{DASH_URL}/releases/checkout_w2")
            expect(palette).to_have_count(0)

            page.keyboard.press("Control+j")
            drawer = page.get_by_role("dialog", name="Jumpmaster chat")
            expect(drawer).to_be_visible()
            page.get_by_label("Message Jumpmaster").fill("What needs my approval?")
            page.get_by_role("button", name="Send message").click()
            expect(page.get_by_test_id("jumpmaster-chat-log")).to_contain_text("What needs my approval?")
            expect(page.get_by_test_id("jumpmaster-chat-log").locator("div.whitespace-pre-wrap").first).to_be_visible(timeout=10000)
            page.keyboard.press("Escape")
            expect(drawer).to_have_count(0)

            page.keyboard.press("?")
            expect(page.get_by_role("dialog", name="Keyboard shortcuts")).to_be_visible()
            page.keyboard.press("Escape")
            page.keyboard.press("g")
            page.keyboard.press("r")
            page.wait_for_url(f"{DASH_URL}/releases")

            page.get_by_test_id("session-user-badge").click()
            expect(page.get_by_role("menu", name="Account")).to_contain_text("Alice Owner")
            page.keyboard.press("Escape")

            # ───────── D. Flight deck: stage bar, status model, viz, proof tab ─────────
            goto(page, "/releases/pricing_v2", "light")
            expect(page.get_by_test_id("release-stage-bar")).to_contain_text("Rehearse")
            expect(page.get_by_test_id("release-stage-bar")).to_contain_text("Rescue")
            expect(page.get_by_test_id("unified-status")).to_be_visible()
            expect(page.get_by_test_id("release-status-sentence")).not_to_be_empty()
            expect(page.get_by_test_id("user-river")).to_be_visible()
            expect(page.get_by_test_id("health-line")).to_be_visible()
            expect(page.get_by_test_id("segment-heat")).to_contain_text("guest")
            expect(page.get_by_test_id("live-four-counters")).to_be_visible()
            page.wait_for_timeout(600)
            assert canvas_has_ink(page), "user river canvas is blank"
            # technical names live only inside Details
            expect(page.get_by_test_id("release-details")).to_have_js_property("open", False)

            page.get_by_test_id("release-tab-proof").click()
            expect(page.get_by_test_id("proof-tab")).to_be_visible()
            with page.expect_download() as dl:
                page.get_by_test_id("proof-download-cases").click()
            assert dl.value.suggested_filename == "pricing_v2.proof-cases.json"
            page.get_by_role("button", name="Copy").first.click()
            expect(page.get_by_text("Copied").first).to_be_visible()
            # keyboard navigation between tabs (arrow keys) and number shortcuts
            page.get_by_test_id("release-tab-proof").focus()
            page.keyboard.press("ArrowRight")
            expect(page.get_by_test_id("release-tab-shadow")).to_have_attribute("aria-selected", "true")
            page.keyboard.press("1")
            expect(page.get_by_test_id("release-tab-live")).to_have_attribute("aria-selected", "true")

            goto(page, "/releases/checkout_w2", "light")
            expect(page.get_by_test_id("release-tab-proof")).to_be_visible()
            page.get_by_test_id("release-tab-proof").click()
            expect(page.get_by_test_id("proof-summary")).to_contain_text("12/12")
            expect(page.get_by_test_id("proof-download-cases")).to_be_disabled()
            expect(page.get_by_test_id("proof-download-test")).to_be_disabled()

            # ───────── E. Inbox: decision card with a real passkey signature ─────────
            st, res = post_json(
                f"{CORE_URL}/api/parachute/agent/plan",
                {"source": "pr", "prNumber": 42, "title": "Refactor totals", "flagName": "totals_refactor",
                 "files": [{"path": "src/totals.ts", "oldContent": "export function total(a: number[]) { return a.reduce((x, y) => x + y, 0); }", "newContent": "export function total(a: number[]) { let t = 0; for (const x of a) t += x; return t; }"}]},
                headers={"x-parachute-key": agent_key},
            )
            assert st == 201, res
            goto(page, "/", "light")
            expect(page.get_by_test_id("decisions-heading")).to_contain_text("1 decision needs you", timeout=10000)
            expect(page.get_by_test_id("pending-approvals-badge")).to_have_text("1", timeout=10000)
            card = page.get_by_test_id("agent-proposal-setup_shadow")
            expect(card).to_contain_text("Start rehearsing")
            expect(card).to_contain_text("Who moves")
            expect(card.get_by_test_id("decision-proof")).to_be_visible()
            expect(card.get_by_test_id("proposal-confidence-certain")).to_be_visible()
            card.get_by_role("button", name="Sign with passkey").click()
            expect(page.get_by_test_id("passkey-stepup-modal")).to_be_visible()
            page.get_by_test_id("passkey-stepup-confirm-btn").click()
            expect(page.get_by_test_id("decisions-heading")).to_contain_text("Nothing needs you right now", timeout=10000)
            expect(page.get_by_test_id("pending-approvals-badge")).to_have_count(0, timeout=10000)

            # second decision: reject
            post_json(
                f"{CORE_URL}/api/parachute/agent/plan",
                {"source": "pr", "prNumber": 43, "title": "Tweak copy", "flagName": "copy_tweak",
                 "files": [{"path": "src/copy.ts", "oldContent": "export function hello() { return 1; }", "newContent": "export function hello() { return 2; }"}]},
                headers={"x-parachute-key": agent_key},
            )
            page.reload(wait_until="networkidle")
            expect(page.get_by_test_id("decisions-heading")).to_contain_text("1 decision needs you", timeout=10000)
            page.get_by_test_id("agent-proposal-setup_shadow").get_by_role("button", name="Reject").click()
            expect(page.get_by_test_id("decisions-heading")).to_contain_text("Nothing needs you right now", timeout=10000)

            # nothing risky: plain message, no proposal, no wrapper
            st, res = post_json(
                f"{CORE_URL}/api/parachute/agent/plan",
                {"source": "pr", "prNumber": 44, "title": "Docs only", "flagName": "docs_only",
                 "files": [{"path": "README.md", "oldContent": "# a", "newContent": "# b"}]},
                headers={"x-parachute-key": agent_key},
            )
            assert st == 201, res
            assert res["plan"]["codemodFiles"] == [] and res["plan"]["reasons"] == ["No risky changes found — nothing to protect"], res
            page.reload(wait_until="networkidle")
            expect(page.get_by_test_id("decisions-heading")).to_contain_text("Nothing needs you right now", timeout=10000)
            expect(page.get_by_test_id("agent-activity-feed")).to_contain_text("nothing to protect")
            # W4 fixups: no jargon / raw placeholders on the Inbox
            body = page.inner_text("body")
            for bad in ("BLOCKED_RAISE_RISK", "GROUNDED IN", "{env}", "prepared default wrapper"):
                i = body.lower().find(bad.lower())
                assert i < 0, f"inbox still shows jargon: {bad}: ...{body[max(0, i - 150):i + 100]}"

            # ───────── F. Budget composer (who-moves preview) + budget_request decision ─────────
            goto(page, "/releases/checkout_w2", "light")
            page.get_by_test_id("open-budget-composer-btn").click()
            expect(page.get_by_test_id("who-moves-preview-box")).to_contain_text("user_type=guest", timeout=8000)
            page.screenshot(path=str(UI_DIR / "budget-composer-light.png"))
            page.get_by_test_id("budget-sign-passkey-btn").click()
            expect(page.get_by_test_id("budget-composer-modal")).not_to_be_visible(timeout=10000)
            for pct in (5, 10, 25):
                s2, r2 = post_json(f"{CORE_URL}/api/parachute/releases/checkout_w2/exposure", {"targetPct": pct},
                                   headers={"x-parachute-key": agent_key})
                assert s2 == 200 and r2["status"] == "applied_inside_budget", r2
            s3, r3 = post_json(f"{CORE_URL}/api/parachute/releases/checkout_w2/exposure", {"targetPct": 50},
                               headers={"x-parachute-key": agent_key})
            assert s3 == 403 and r3["status"] == "needs_human", r3
            goto(page, "/", "light")
            bcard = page.get_by_test_id("agent-proposal-budget_request")
            expect(bcard).to_be_visible(timeout=10000)
            expect(bcard).to_contain_text("12/12")
            expect(bcard).to_contain_text("25%")
            expect(bcard.get_by_role("link", name="Review & sign budget")).to_be_visible()
            expect(page.get_by_test_id("zero-harm-count")).to_contain_text("Zero-harm releases:")

            # ───────── G. Explain user + Settings (what-changes preview) + Runs ─────────
            goto(page, "/explain-user", "light")
            page.get_by_test_id("explain-user-identity-input").fill("member-1")
            page.get_by_test_id("explain-user-submit-btn").click()
            expect(page.get_by_test_id("explain-user-report")).to_be_visible(timeout=10000)
            goto(page, "/runs", "light")
            expect(page.get_by_role("heading", name="Jumpmaster Runs")).to_be_visible()

            # ───────── H. Design system page controls ─────────
            goto(page, "/design", "light")
            page.get_by_role("tab", name="Flight Deck Components").click()
            expect(page.get_by_test_id("user-river")).to_be_visible()
            page.get_by_role("tab", name="Overlays & Code").click()
            page.get_by_role("button", name="Open Modal").click()
            modal = page.get_by_role("dialog", name="Passkey Confirmation Preview")
            expect(modal).to_be_visible()
            page.keyboard.press("Escape")
            expect(modal).to_have_count(0)
            expect(page.get_by_role("button", name="Open Modal")).to_be_focused()
            page.get_by_role("button", name="Open Drawer").click()
            expect(page.get_by_role("dialog", name="Jumpmaster Drawer")).to_be_visible()
            page.keyboard.press("Escape")
            page.get_by_role("button", name="Show Toast with Undo").click()
            page.get_by_role("button", name="Undo", exact=True).click()
            expect(page.get_by_text("Restored $.requestId compare check")).to_be_visible()

            # ───────── I. Screenshots of every page, light theme (desktop + 390 mobile), overflow + errors ─────────
            for theme in ("light",):  # the dashboard is light-only
                page.set_viewport_size({"width": 1280, "height": 900})
                for name, path in PAGES:
                    if name == "login":
                        continue  # captured last: it signs out nothing, just a view
                    goto(page, path, theme)
                    if name == "explain-user":
                        page.get_by_test_id("explain-user-identity-input").fill("member-1")
                        page.get_by_test_id("explain-user-submit-btn").click()
                        expect(page.get_by_test_id("explain-user-report")).to_be_visible(timeout=10000)
                    if name == "connect":
                        page.get_by_test_id("connect-next").click()
                    page.wait_for_timeout(500)
                    axe_found += [f"{name}/{theme}: {v}" for v in axe_violations(page)]
                    page.screenshot(path=str(UI_DIR / f"{name}-{theme}.png"), full_page=True)
                for flag, tabs in (("pricing_v2", RELEASE_TABS), ("checkout_w2", ["live"])):
                    for tab in tabs:
                        goto(page, f"/releases/{flag}", theme)
                        page.get_by_test_id(f"release-tab-{tab}").click()
                        page.wait_for_timeout(700)
                        axe_found += [f"release-{tab}/{theme}: {v}" for v in axe_violations(page)]
                        suffix = "" if flag == "pricing_v2" else "-healthy"
                        page.screenshot(path=str(UI_DIR / f"release{suffix}-{tab}-{theme}.png"), full_page=True)
                goto(page, "/releases/checkout_w2", theme)
                page.get_by_test_id("open-budget-composer-btn").click()
                expect(page.get_by_test_id("budget-composer-modal")).to_be_visible()
                page.wait_for_timeout(500)
                page.screenshot(path=str(UI_DIR / f"budget-composer-{theme}.png"))
                page.keyboard.press("Escape")
                goto(page, "/", theme)
                page.keyboard.press("Control+k")
                expect(page.get_by_role("dialog", name="Command palette")).to_be_visible()
                page.wait_for_timeout(400)  # let the entrance animation settle
                page.screenshot(path=str(UI_DIR / f"command-palette-{theme}.png"))
                page.keyboard.press("Escape")
                page.keyboard.press("Control+j")
                expect(page.get_by_role("dialog", name="Jumpmaster chat")).to_be_visible()
                page.wait_for_timeout(400)  # let the entrance animation settle
                page.screenshot(path=str(UI_DIR / f"jumpmaster-chat-{theme}.png"))
                page.keyboard.press("Escape")

                # mobile
                page.set_viewport_size({"width": 390, "height": 844})
                for name, path in PAGES:
                    if name == "login":
                        continue
                    goto(page, path, theme)
                    page.wait_for_timeout(300)
                    assert no_h_overflow(page), f"horizontal overflow on mobile {path} ({theme})"
                    page.screenshot(path=str(UI_DIR / f"mobile-{name}-{theme}.png"), full_page=True)
                for tab in ("live", "proof", "shadow", "settings"):
                    goto(page, "/releases/pricing_v2", theme)
                    page.get_by_test_id(f"release-tab-{tab}").click()
                    page.wait_for_timeout(400)
                    assert no_h_overflow(page), f"horizontal overflow on mobile release tab {tab} ({theme})"
                goto(page, "/", theme)
                page.get_by_role("button", name="Open navigation").click()
                expect(page.get_by_role("dialog", name="Navigation")).to_be_visible()
                page.wait_for_timeout(400)  # let the entrance animation settle
                page.screenshot(path=str(UI_DIR / f"mobile-nav-{theme}.png"))
                page.get_by_role("dialog", name="Navigation").get_by_role("link", name="Releases").click()
                page.wait_for_url(f"{DASH_URL}/releases")

            # Optional 1440x900 hero shots of the busiest screens (for the landing page)
            hero_dir = os.environ.get("PARACHUTE_HERO_DIR")
            if hero_dir:
                page.set_viewport_size({"width": 1440, "height": 900})
                for name, path in (("dashboard-releases", "/releases"), ("dashboard-release-live", "/releases/pricing_v2"),
                                   ("dashboard-inbox", "/")):
                    goto(page, path, "light")
                    page.wait_for_timeout(1500)
                    page.screenshot(path=str(Path(hero_dir) / f"{name}.png"))

            # ───────── J. Sign out via account menu, capture login (light theme) ─────────
            page.set_viewport_size({"width": 1280, "height": 900})
            goto(page, "/", "light")
            page.get_by_test_id("session-user-badge").click()
            page.get_by_test_id("menu-signout").click()
            page.wait_for_url(f"{DASH_URL}/login")
            expect(page.get_by_test_id("header-signin-link")).to_be_visible(timeout=8000)
            for theme in ("light",):  # the dashboard is light-only
                goto(page, "/login", theme)
                page.screenshot(path=str(UI_DIR / f"login-{theme}.png"), full_page=True)
                page.set_viewport_size({"width": 390, "height": 844})
                page.screenshot(path=str(UI_DIR / f"mobile-login-{theme}.png"), full_page=True)
                assert no_h_overflow(page)
                page.set_viewport_size({"width": 1280, "height": 900})
            ctx.close()

            # ───────── K. Reduced motion: static river, no animation ─────────
            rctx = browser.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
            rpage = rctx.new_page()
            rpage.on("pageerror", lambda e: console_errors.append(f"pageerror(rm): {e}"))
            rpage.goto(f"{DASH_URL}/design", wait_until="networkidle")
            rpage.get_by_role("tab", name="Flight Deck Components").click()
            rpage.wait_for_timeout(400)
            assert canvas_has_ink(rpage), "river must still draw a static frame under reduced motion"
            a = rpage.evaluate("document.querySelector('[data-testid=user-river]').toDataURL()")
            rpage.wait_for_timeout(700)
            b = rpage.evaluate("document.querySelector('[data-testid=user-river]').toDataURL()")
            assert a == b, "river animated despite prefers-reduced-motion"
            rctx.close()
            browser.close()

        print("AXE", json.dumps(axe_found, indent=1))
        assert axe_found == [], f"axe WCAG A/AA violations: {axe_found}"
        assert console_errors == [], f"console/page errors: {console_errors[:8]}"
    finally:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(dash.pid), "/F", "/T"], capture_output=True)
        for proc in (dash, core):
            proc.terminate()
        for proc in (dash, core):
            try:
                proc.wait(timeout=5)
            except Exception:
                proc.kill()
