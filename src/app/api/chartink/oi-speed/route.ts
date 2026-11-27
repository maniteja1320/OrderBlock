import { NextResponse } from "next/server";
import { computeOiChangeSpeedBoard } from "@/lib/chartinkBoard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const force = searchParams.get("force") === "1";
    const data = await computeOiChangeSpeedBoard(force);
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json(
      {
        updatedAt: new Date().toISOString(),
        universe: 0,
        scanned: 0,
        rows: [],
        source: "upstox",
        error: e instanceof Error ? e.message : "OI change speed failed",
      },
      { status: 500 },
    );
  }
}
