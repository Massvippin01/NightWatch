"""Draws docs/benchmark-parachute.png (users harmed per scenario and strategy) from docs/benchmark-parachute.json."""
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
data = json.loads((ROOT / "docs/benchmark-parachute.json").read_text(encoding="utf8"))
bugs = [b for b in data["bugs"] if b["id"] != "both-failed"]
strats = [("plain", "Plain % rollout", (120, 130, 150)), ("breaker", "5-in-a-row breaker", (214, 160, 60)), ("parachute", "Parachute without rehearsal", (255, 190, 130)), ("cplus", "Parachute as designed (c+)", (255, 122, 26))]


def cell(b, k):
    r = data["bugResults"][b["id"]]
    return (r.get("parachute+rehearse") or r["parachute"]) if k == "cplus" else r[k]

runs = data["config"]["BUG_RUNS"]


def font(size, bold=False):
    for name in ("arialbd.ttf" if bold else "arial.ttf", "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            pass
    return ImageFont.load_default()


W, H = 1400, 760
img = Image.new("RGB", (W, H), (255, 255, 255))
d = ImageDraw.Draw(img)
d.text((40, 24), "Users harmed per scenario (sum of %d runs, same traffic and seeds)" % runs, fill=(15, 23, 42), font=font(26, True))
d.text((40, 60), "Lower is better. Wrong price and post-commit are honest limits: a logic bug with no rule or rehearsal, and a failure after the commit point.", fill=(71, 85, 105), font=font(16))

left, right, top, bottom = 90, W - 40, 120, H - 170
maxv = max(max(cell(b, k)["harmedTotal"] for k, _, _ in strats) for b in bugs) or 1
d.line((left, bottom, right, bottom), fill=(148, 163, 184), width=2)
d.line((left, top, left, bottom), fill=(148, 163, 184), width=2)
for i in range(5):
    v = maxv * i / 4
    y = bottom - (bottom - top) * i / 4
    d.line((left - 5, y, right, y), fill=(226, 232, 240), width=1)
    d.text((left - 12 - 8 * len(str(int(v))), y - 8), str(int(v)), fill=(71, 85, 105), font=font(14))

group_w = (right - left) / len(bugs)
bar_w = group_w / 5.4
for gi, b in enumerate(bugs):
    gx = left + gi * group_w + bar_w * 0.7
    for si, (k, _, col) in enumerate(strats):
        c = cell(b, k)
        v = c["harmedTotal"]
        x0 = gx + si * bar_w
        y1 = bottom - (bottom - top) * v / maxv
        d.rectangle((x0, y1, x0 + bar_w - 4, bottom), fill=col)
        d.text((x0, y1 - 18), str(v), fill=(15, 23, 42), font=font(13))
        if c["detected"] < c["runs"]:
            d.text((x0, bottom + 4), "x%d" % (c["runs"] - c["detected"]), fill=(185, 28, 28), font=font(12, True))
    label = b["label"].split(" (")[0]
    words = label.split(" ")
    for li, line in enumerate([" ".join(words[:2]), " ".join(words[2:])]):
        if line:
            d.text((left + gi * group_w + 8, bottom + 22 + li * 18), line, fill=(15, 23, 42), font=font(14))

lx = left
for k, name, col in strats:
    d.rectangle((lx, H - 100, lx + 18, H - 82), fill=col)
    d.text((lx + 26, H - 102), name, fill=(15, 23, 42), font=font(16))
    lx += 300
d.text((left, H - 64), "Red xN under a bar group: N of %d runs where that strategy never detected the bug." % runs, fill=(185, 28, 28), font=font(14))
d.text((left, H - 40), "Simulated clock, 8-minute rollouts, 5 -> 25 -> 50%. Parachute uses the real SDK and core brain. See docs/benchmark-parachute.md.", fill=(71, 85, 105), font=font(14))
img.save(ROOT / "docs/benchmark-parachute.png")
print("wrote docs/benchmark-parachute.png")
