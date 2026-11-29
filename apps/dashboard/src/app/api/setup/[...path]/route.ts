import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

function isLocalHostHeader(value: string | null): boolean {
  if (!value) return false;
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(value.trim());
}

function isAllowedForwardHop(hop: string): boolean {
  const clean = hop.replace(/^::ffff:/, "").trim().toLowerCase();
  if (clean === "127.0.0.1" || clean === "::1" || clean === "localhost") return true;
  // Docker Desktop on Windows/Mac translates local connections through its host-gateway bridge NAT
  if (/^192\.168\.65\.\d+$/.test(clean) || /^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(clean)) {
    return true;
  }
  return false;
}

function isLocalBrowserRequest(req: Request): boolean {
  const host = req.headers.get("host");
  if (!isLocalHostHeader(host)) {
    return false;
  }
  const forwardedHost = req.headers.get("x-forwarded-host");
  if (forwardedHost && !isLocalHostHeader(forwardedHost)) {
    return false;
  }
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const hops = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (hops.length > 1 || hops.some((h) => !isAllowedForwardHop(h))) {
      return false;
    }
  }
  return true;
}

async function forward(req: Request, pathSegments: string[]) {
  if (!isLocalBrowserRequest(req)) {
    return NextResponse.json(
      { error: "The setup wizard runs only on localhost. On a hosted deploy, Flagsmith and GitHub are connected through the server's environment variables (see docs/deploy.md)." },
      { status: 403 }
    );
  }

  const coreUrl = (process.env.NIGHTWATCH_CORE_URL || "http://127.0.0.1:4000").replace(/\/$/, "");
  const suffix = pathSegments.map(encodeURIComponent).join("/");
  const headers: Record<string, string> = {
    "x-nightwatch-proxy": "dashboard",
    "x-nightwatch-client-host": req.headers.get("host") || "localhost",
  };
  const setupCode = req.headers.get("x-nightwatch-setup-code");
  if (setupCode) headers["x-nightwatch-setup-code"] = setupCode;

  let body: string | undefined;
  if (req.method === "POST") {
    headers["Content-Type"] = "application/json";
    body = await req.text();
  }

  try {
    const res = await fetch(`${coreUrl}/api/setup/${suffix}`, {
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
      { offline: true, error: err?.message || "Nightwatch core unreachable" },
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
