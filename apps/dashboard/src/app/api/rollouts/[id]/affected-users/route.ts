import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
) {
  const coreUrl = (process.env.NIGHTWATCH_CORE_URL || "http://127.0.0.1:4000").replace(/\/$/, "");
  const format = req.nextUrl.searchParams.get("format");
  const suffix = format ? `?format=${encodeURIComponent(format)}` : "";
  try {
    const res = await fetch(
      `${coreUrl}/api/rollouts/${encodeURIComponent(context.params.id)}/affected-users${suffix}`,
      { cache: "no-store" }
    );
    const body = await res.text();
    const contentType = res.headers.get("content-type") || "application/json; charset=utf-8";
    const disposition = res.headers.get("content-disposition");
    const headers: Record<string, string> = { "Content-Type": contentType };
    if (disposition) headers["Content-Disposition"] = disposition;
    return new NextResponse(body, { status: res.status, headers });
  } catch (err: any) {
    return NextResponse.json(
      { offline: true, error: err?.message || "Core API unreachable" },
      { status: 503 }
    );
  }
}
