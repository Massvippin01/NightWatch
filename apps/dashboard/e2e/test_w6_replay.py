"""The recorded replay (site/replay) renders from replay.json with NO backend, using the same StoryStage component."""
import functools
import http.server
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

SITE = Path(__file__).resolve().parents[3] / "site"


def test_replay_page_runs_without_backend() -> None:
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(SITE))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    requests: list[str] = []
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(headless=True)
            page = b.new_page(viewport={"width": 1100, "height": 900})
            page.on("request", lambda r: requests.append(r.url))
            page.goto(f"{base}/replay/", wait_until="networkidle")
            expect(page.get_by_test_id("story-stage")).to_be_visible()
            expect(page.get_by_test_id("replay-pos")).to_contain_text("Frame 1 of")
            for _ in range(6):
                page.get_by_role("button", name="Next frame").click()
            expect(page.get_by_test_id("story-budget")).to_contain_text("Approved by @judge-")
            expect(page.get_by_test_id("story-rescue")).to_contain_text("user_type=guest")
            assert not [u for u in requests if "/api/" in u], requests
            b.close()
    finally:
        srv.shutdown()
