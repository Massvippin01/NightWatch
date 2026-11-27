import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const host = req.headers.get("host") || "";
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host.trim())) {
    return NextResponse.json({ error: "Setup wizard is only reachable from localhost." }, { status: 403 });
  }

  const candidates = [
    process.env.DEMO_SHOP_URL,
    "http://demo-shop:3000",
    "http://127.0.0.1:3000",
  ].filter(Boolean) as string[];

  for (const base of candidates) {
    const clean = base.replace(/\/$/, "");
    try {
      const uid = `guest-setup-${Date.now()}`;
      await fetch(`${clean}/checkout`, {
        headers: { Cookie: `nightwatch_user_id=${uid}` },
        cache: "no-store",
      });
      await fetch(`${clean}/api/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: uid, variant: "control" }),
        cache: "no-store",
      });
      return NextResponse.json({ ok: true, target: clean });
    } catch {
      // try next candidate
    }
  }

  return NextResponse.json(
    { ok: false, error: "Could not reach Demo Shop automatically. Visit your app to send an event." },
    { status: 502 }
  );
}
