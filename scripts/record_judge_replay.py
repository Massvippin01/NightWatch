"""Records ONE full Judge Mode run (real core + real dashboard production build + Playwright virtual passkey)
into site/replay/replay.json: UI state frames after every step plus the live SSE events the core emitted.
Run `pnpm --filter @parachute-dev/core build` and `pnpm --filter @parachute-dev/dashboard build` first, then
`node apps/dashboard/replay/build.mjs` to build the static page around the JSON."""
import json
import os
import subprocess
import sys
import tempfile
import time
import shutil
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "apps/dashboard/e2e"))
from test_w6_hosted import CORE_PORT, CORE_URL, DASH_PORT, DASH_URL, FLAG, add_virtual_authenticator, start_core, wait_http  # noqa: E402

OUT = ROOT / "site/replay/replay.json"


def main() -> None:
    db_dir = tempfile.mkdtemp(prefix="parachute-replay-db-")
    core = start_core(db_dir)
    env = {**os.environ, "NIGHTWATCH_CORE_URL": CORE_URL, "PARACHUTE_PUBLIC_URL": DASH_URL, "PARACHUTE_CORE_PUBLIC_URL": CORE_URL}
    dash = subprocess.Popen(f"pnpm --filter @parachute-dev/dashboard start -p {DASH_PORT}", cwd=str(ROOT), env=env, shell=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    frames, t0 = [], time.time()
    try:
        wait_http(f"{DASH_URL}/", 60)
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            ctx = browser.new_context(viewport={"width": 1280, "height": 900})
            page = ctx.new_page()
            add_virtual_authenticator(ctx, page)
            page.goto(f"{DASH_URL}/judge", wait_until="networkidle")

            def snap(label: str) -> None:
                view = page.evaluate("fetch('/api/parachute/judge/state',{cache:'no-store'}).then(r=>r.json())")
                frames.append({"atMs": int((time.time() - t0) * 1000), "label": label, "view": view})

            page.get_by_test_id("reset-story").click()
            page.wait_for_timeout(600)
            page.evaluate(
                """async () => { const t = await fetch('/api/parachute/stream-token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({flag:'%s'})}).then(r=>r.json());
                window.__ev = []; const es = new EventSource(t.streamUrl + '?token=' + encodeURIComponent(t.token));
                es.addEventListener('parachute', e => { const d = JSON.parse(e.data); window.__ev.push({atMs: Date.now(), kind: d.kind || d.type || 'event', identity: d.identity}); });
                await new Promise(r => { es.onopen = r; setTimeout(r, 4000); }); }""" % FLAG
            )
            start_wall = int(time.time() * 1000)
            snap("Sandbox reset")
            page.get_by_test_id("play-story").click()
            expect(page.get_by_test_id("story-caption")).to_contain_text("Step 1 of 5")
            snap("Rehearse: shadow run finds a bad price for guests")
            expect(page.get_by_test_id("story-caption")).to_contain_text("Step 2 of 5", timeout=15000)
            snap("Rehearse again after the fix")
            expect(page.get_by_test_id("sign-panel")).to_be_visible(timeout=15000)
            snap("Release: waiting for a human passkey signature")
            page.get_by_test_id("sign-budget").click()
            expect(page.get_by_test_id("story-budget")).to_contain_text("Signed by @judge-", timeout=15000)
            snap("Release: budget signed with a passkey")
            expect(page.get_by_test_id("story-rescue")).to_contain_text("user_type=guest", timeout=20000)
            snap("Rescue: guests saved, segment stopped")
            expect(page.get_by_test_id("story-caption")).to_contain_text("Step 5 of 5", timeout=15000)
            snap("Done: contained, with proof")
            events = page.evaluate("window.__ev || []")
            browser.close()
        stream = [{"atMs": e["atMs"] - start_wall, "kind": e["kind"], "identity": e.get("identity")} for e in events]
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(
            json.dumps(
                {
                    "recordedAt": datetime.now(timezone.utc).isoformat(),
                    "note": "One real run of Judge Mode: real Parachute core and dashboard (production builds), real passkey ceremony via a virtual authenticator, scripted sandbox traffic.",
                    "frames": frames,
                    "streamEvents": stream,
                },
                indent=1,
            ),
            encoding="utf8",
        )
        print(f"recorded {len(frames)} frames and {len(stream)} live stream events -> {OUT}")
    finally:
        for proc in (dash, core):
            try:
                proc.terminate()
            except Exception:
                pass
        shutil.rmtree(db_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
