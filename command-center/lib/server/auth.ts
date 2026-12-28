import { createHmac, timingSafeEqual } from "node:crypto";
import type { AgentId } from "../model";

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyWebhookSignature(
  payload: string,
  signatureHeader: string | null,
  secret: string | undefined,
): "disabled" | "valid" | "invalid" {
  const trimmed = secret?.trim();
  if (!trimmed) return "disabled";
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return "invalid";
  const expected = "sha256=" + createHmac("sha256", trimmed).update(payload, "utf8").digest("hex");
  return safeEqual(signatureHeader.trim().toLowerCase(), expected.toLowerCase()) ? "valid" : "invalid";
}

export type HeartbeatSecrets = Partial<Record<AgentId, string>>;

export function readHeartbeatSecrets(env: NodeJS.ProcessEnv = process.env): HeartbeatSecrets {
  return {
    "codex-plus": env.KOSMOS_HEARTBEAT_CODEX_PLUS?.trim() || undefined,
    "opencode-business": env.KOSMOS_HEARTBEAT_OPENCODE_BUSINESS?.trim() || undefined,
    antigravity: env.KOSMOS_HEARTBEAT_ANTIGRAVITY?.trim() || undefined,
  };
}

export function authenticateHeartbeat(
  authHeader: string | null,
  requestedAgent: string | null | undefined,
  secrets: HeartbeatSecrets,
): { status: "disabled" } | { status: "invalid" } | { status: "valid"; agent: AgentId } {
  const configured = (Object.entries(secrets) as [AgentId, string | undefined][])
    .filter((entry): entry is [AgentId, string] => Boolean(entry[1]));
  if (configured.length === 0) return { status: "disabled" };

  const match = /^Bearer\s+(.+)$/i.exec(authHeader?.trim() ?? "");
  if (!match) return { status: "invalid" };
  const token = match[1].trim();
  if (!token) return { status: "invalid" };

  if (requestedAgent) {
    const entry = configured.find(([id]) => id === requestedAgent);
    if (!entry) return { status: "invalid" };
    return safeEqual(token, entry[1]) ? { status: "valid", agent: entry[0] } : { status: "invalid" };
  }

  for (const [id, secret] of configured) {
    if (safeEqual(token, secret)) return { status: "valid", agent: id };
  }
  return { status: "invalid" };
}
