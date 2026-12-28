import { NextResponse } from "next/server";
import { getCommandCenterStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const store = getCommandCenterStore();
  store.start();
  const snap = store.getSnapshot();
  if (snap.sync.state === "connecting") {
    await store.refresh(true);
  }
  return NextResponse.json(store.getSnapshot(), {
    headers: { "Cache-Control": "no-store" },
  });
}
