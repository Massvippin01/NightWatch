import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

function isLocalHostHeader(value: string | null): boolean {
  if (!value) return false;
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(value.trim());
}

async function forward(req: Request, pathSegments: string[]) {
  const host = req.headers.get("host");
  if (!isLocalHostHeader(host)) {
    return NextResponse.json(
      { error: "Parachute Dashboard Approve flow is only reachable from localhost." },
      { status: 403 }
    );
  }

  const coreUrl = (process.env.NIGHTWATCH_CORE_URL || "http://127.0.0.1:4000").replace(/\/$/, "");
  const suffix = pathSegments.map(encodeURIComponent).join("/");
  const headers: Record<string, string> = {
    "x-nightwatch-proxy": "dashboard",
    "x-nightwatch-client-host": host || "localhost",
  };

  let body: string | undefined;
  if (req.method === "POST") {
    headers["Content-Type"] = "application/json";
    body = await req.text();
  }

  try {
    const res = await fetch(`${coreUrl}/api/parachute/${suffix}`, {
      method: req.method,
      headers,
      body,
      cache: "no-store",
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    return NextResponse.json(data, { status: res.status });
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
