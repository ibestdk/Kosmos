import { NextResponse } from "next/server";
import { getCommandCenterStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";

export async function POST() {
  const store = getCommandCenterStore();
  store.start();
  const snapshot = await store.refresh(false);
  return NextResponse.json(snapshot, {
    headers: { "Cache-Control": "no-store" },
  });
}
