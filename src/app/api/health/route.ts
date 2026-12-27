import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json(
    { status: "ok", service: "studiocanelle-crm" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
