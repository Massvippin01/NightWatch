import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

async function forward(req: Request, pathSegments: string[]) {
  const host = req.headers.get("host");
  const coreUrl = (process.env.NIGHTWATCH_CORE_URL || "http://127.0.0.1:4000").replace(/\/$/, "");
  const suffix = pathSegments.map(encodeURIComponent).join("/");
  const search = new URL(req.url).search || "";
  const headers: Record<string, string> = {};
  if (host) {
    headers["x-forwarded-host"] = host;
    headers["x-nightwatch-client-host"] = host;
  }
  const cookie = req.headers.get("cookie");
  if (cookie) headers["cookie"] = cookie;
  const csrf = req.headers.get("x-parachute-csrf");
  if (csrf) headers["x-parachute-csrf"] = csrf;
  const origin = req.headers.get("origin");
  if (origin) headers["origin"] = origin;

  let body: string | undefined;
  if (req.method === "POST") {
    headers["Content-Type"] = "application/json";
    body = await req.text();
  }

  try {
    const res = await fetch(`${coreUrl}/api/parachute/${suffix}${search}`, {
      method: req.method,
      headers,
      body,
      cache: "no-store",
    });
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("text/event-stream")) {
      return new Response(res.body, {
        status: res.status,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      });
    }
    const text = await res.text();
    const outHeaders = new Headers({
      "Content-Type": "application/json",
    });
    const setCookies =
      typeof (res.headers as any).getSetCookie === "function"
        ? ((res.headers as any).getSetCookie() as string[])
        : res.headers.get("set-cookie")
        ? [res.headers.get("set-cookie")!]
        : [];
    for (const sc of setCookies) {
      outHeaders.append("Set-Cookie", sc);
    }
    return new Response(text || "{}", { status: res.status, headers: outHeaders });
  } catch (err: any) {
    return NextResponse.json(
      { offline: true, error: err?.message || "Parachute core unreachable" },
      { status: 503 }
    );
  }
}

export async function GET(req: Request, context: { params: { path: string[] } }) {
  return forward(req, context.params.path || []);
}

export async function POST(req: Request, context: { params: { path: string[] } }) {
  return forward(req, context.params.path || []);
}
