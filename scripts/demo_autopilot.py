"""Plays the live demo by itself in a visible browser, with an on-screen cursor, for screen recording.

Usage:  python scripts/demo_autopilot.py            (live site)
        python scripts/demo_autopilot.py --fast     (quick rehearsal, shorter pauses)
        python scripts/demo_autopilot.py --fast --check   (headless self-test, no window)
Start your screen recorder, then run this. Scene timings match docs/voiceover.md.
"""
import sys
import time

from playwright.sync_api import sync_playwright, expect

SITE = "https://parachute-dashboard-ruby.vercel.app"
FAST = "--fast" in sys.argv
W, H = 1600, 900

CURSOR_JS = """
(() => {
  if (window.__demoCursor) return;
  const c = document.createElement('div');
  c.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2l16 9.5-7.2 1.6L9.6 20z" fill="#0B1533" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  Object.assign(c.style, {position:'fixed', left:'0', top:'0', zIndex: 2147483647, pointerEvents:'none',
    transition:'transform 0.7s cubic-bezier(.22,.8,.3,1)', transform:'translate(760px, 420px)'});
  const add = () => document.body && document.body.appendChild(c);
  document.readyState === 'loading' ? addEventListener('DOMContentLoaded', add) : add();
  window.__demoCursor = c;
  window.__moveTo = (x, y) => { c.style.transform = `translate(${x}px, ${y}px)`; };
  window.__ripple = (x, y) => {
    const r = document.createElement('div');
    Object.assign(r.style, {position:'fixed', left:(x-18)+'px', top:(y-18)+'px', width:'36px', height:'36px', borderRadius:'50%',
      background:'rgba(59,108,246,.35)', zIndex: 2147483646, pointerEvents:'none', transition:'transform .45s ease, opacity .45s ease'});
    document.body.appendChild(r);
    requestAnimationFrame(() => { r.style.transform = 'scale(2.2)'; r.style.opacity = '0'; });
    setTimeout(() => r.remove(), 500);
  };
})();
"""


def wait(seconds: float) -> None:
    time.sleep(seconds * (0.35 if FAST else 1))


def show(page, locator) -> None:
    locator.evaluate("el => el.scrollIntoView({behavior: 'smooth', block: 'center'})")
    wait(1.2)


def click(page, locator, pause: float = 1.0) -> None:
    show(page, locator)
    box = locator.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.evaluate(f"window.__moveTo && window.__moveTo({x - 4}, {y - 4})")
    wait(0.9)
    page.evaluate(f"window.__ripple && window.__ripple({x}, {y})")
    locator.click()
    wait(pause)


def scene(n: int, title: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] scene {n}: {title}", flush=True)


def main() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless="--check" in sys.argv, args=[f"--window-size={W},{H + 90}"])
        ctx = browser.new_context(viewport={"width": W, "height": H})
        ctx.add_init_script(CURSOR_JS)
        page = ctx.new_page()
        t = lambda tid: page.get_by_test_id(tid)

        # Wake the free server and start from a clean sandbox before the take begins.
        page.goto(f"{SITE}/demo", wait_until="networkidle")
        expect(t("reset-story")).to_be_visible(timeout=120000)
        t("reset-story").click()
        wait(3)
        page.goto(f"{SITE}/demo", wait_until="networkidle")
        print("Ready. Recording starts in 5 seconds...", flush=True)
        time.sleep(5)

        scene(1, "intro")
        wait(9)

        scene(2, "the release story")
        click(page, t("play-story"), 2)
        expect(t("sign-panel")).to_be_visible(timeout=60000)
        show(page, t("sign-panel"))
        wait(4)
        click(page, t("sign-budget"), 2)
        expect(t("story-caption")).to_contain_text("Step 5 of 5", timeout=90000)
        show(page, t("story-stage"))
        wait(6)

        scene(3, "the agent tries to cheat")
        for cmd, hold in [("plan", 4), ("apply", 4), ("raise_50", 5), ("lower_risk", 4)]:
            click(page, t(f"agent-cmd-{cmd}"), 0.5)
            expect(t(f"agent-cmd-{cmd}")).to_be_enabled(timeout=60000)
            show(page, t("agent-console-log").locator("> div").first)
            wait(hold)

        scene(4, "break it yourself")
        click(page, t("traffic-crash_for_guests"), 0.5)
        expect(t("traffic-result")).to_be_visible(timeout=60000)
        show(page, t("traffic-result"))
        wait(5)

        scene(5, "the release page")
        page.goto(f"{SITE}/releases/judge_checkout", wait_until="networkidle")
        wait(4)
        page.mouse.wheel(0, 650)
        wait(5)

        scene(6, "connect a flag")
        page.goto(f"{SITE}/setup", wait_until="networkidle")
        wait(2)
        name = t("sandbox-flag-name")
        click(page, name, 0.3)
        name.fill("")
        name.type("demo_checkout", delay=90)
        click(page, t("sandbox-connect-btn"), 0.5)
        expect(t("sandbox-connect-result")).to_be_visible(timeout=60000)
        show(page, t("sandbox-connect-result"))
        wait(4)
        click(page, t("traffic-crash_for_guests"), 0.5)
        expect(t("traffic-result")).to_be_visible(timeout=60000)
        show(page, t("traffic-result"))
        wait(4)

        scene(7, "audit trail")
        page.goto(f"{SITE}/audit", wait_until="networkidle")
        wait(7)

        scene(8, "end")
        page.goto(f"{SITE}/demo", wait_until="networkidle")
        wait(5)
        browser.close()


if __name__ == "__main__":
    main()
