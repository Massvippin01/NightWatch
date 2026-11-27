import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  context: { params: { id: string } }
) {
  const coreUrl = (process.env.NIGHTWATCH_CORE_URL || "http://127.0.0.1:4000").replace(/\/$/, "");
  try {
    const res = await fetch(
      `${coreUrl}/api/rollouts/${encodeURIComponent(context.params.id)}/report`,
      { cache: "no-store" }
    );
    const body = await res.text();
    const contentType = res.headers.get("content-type") || "text/markdown; charset=utf-8";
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
