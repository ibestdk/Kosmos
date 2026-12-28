import { NextResponse, type NextRequest } from "next/server";
import { authenticateHeartbeat, readHeartbeatSecrets } from "@/lib/server/auth";
import { getCommandCenterStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  let requestedAgent: string | null = null;
  try {
    const body = (await request.json()) as { agent?: unknown };
    if (typeof body?.agent === "string" && body.agent.trim()) {
      requestedAgent = body.agent.trim();
    }
  } catch {
    // Allow empty body when bearer token maps uniquely to one agent
  }

  const result = authenticateHeartbeat(
    request.headers.get("authorization"),
    requestedAgent,
    readHeartbeatSecrets(),
  );

  if (result.status === "disabled") {
    return NextResponse.json({ error: "Heartbeat receiver is not configured." }, { status: 404 });
  }
  if (result.status === "invalid") {
    return NextResponse.json({ error: "Invalid heartbeat credentials." }, { status: 401 });
  }

  const now = new Date().toISOString();
  getCommandCenterStore().recordHeartbeat(result.agent, now);
  return NextResponse.json({ agent: result.agent, receivedAt: now }, { status: 200 });
}
