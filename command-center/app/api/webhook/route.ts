import { NextResponse, type NextRequest } from "next/server";
import { verifyWebhookSignature } from "@/lib/server/auth";
import { getCommandCenterStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const payload = await request.text();
  const verdict = verifyWebhookSignature(
    payload,
    request.headers.get("x-hub-signature-256"),
    process.env.KOSMOS_WEBHOOK_SECRET,
  );

  if (verdict === "disabled") {
    return NextResponse.json({ error: "Webhook receiver is not configured." }, { status: 404 });
  }
  if (verdict === "invalid") {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
  }

  const store = getCommandCenterStore();
  store.start();
  void store.refresh(false);
  return NextResponse.json({ accepted: true }, { status: 202 });
}
