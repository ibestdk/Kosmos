import { NextResponse } from "next/server";
import { getCommandCenterStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";

export function GET() {
  const snapshot = getCommandCenterStore().getSnapshot();
  return NextResponse.json(
    {
      status: "ok",
      syncState: snapshot.sync.state,
      lastSuccessAt: snapshot.sync.lastSuccessAt,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
