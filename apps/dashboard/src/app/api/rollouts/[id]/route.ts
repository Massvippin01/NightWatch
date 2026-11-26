import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  context: { params: { id: string } }
) {
  const coreUrl = (process.env.NIGHTWATCH_CORE_URL || "http://127.0.0.1:4000").replace(/\/$/, "");
  try {
    const res = await fetch(`${coreUrl}/api/rollouts/${encodeURIComponent(context.params.id)}`, {
      cache: "no-store",
    });
    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch (err: any) {
    return NextResponse.json(
      { offline: true, error: err?.message || "Core API unreachable" },
      { status: 503 }
    );
  }
}
