import { useCallback, useEffect, useState } from "react";

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function request<T>(path: string, method = "GET", body?: object, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET") {
    const result = await request<{ token: string }>("/auth/csrf");
    headers["X-CSRF-Token"] = result.token;
    if (body !== undefined) headers["Content-Type"] = "application/json";
  }
  const response = await fetch("/api/v1" + path, {
    method, headers, credentials: "same-origin", cache: "no-store", signal,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new ApiError(response.status, problem.error || ({
      400: "Check the information you entered.",
      401: "Sign in to continue.",
      403: "Your role does not allow this action.",
      404: "The requested record is unavailable.",
      409: "This action conflicts with the current record.",
      429: "Too many requests. Try again shortly.",
    }[response.status] || "Kosmos could not complete the request."));
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export function useRead<T>(path: string | null, revision = 0) {
  const [result, set] = useState<{ path: string; value?: T; error?: string }>({ path: "" });
  const [retry, refresh] = useState(0);
  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    request<T>(path, "GET", undefined, controller.signal).then(value => {
      if (!controller.signal.aborted) set({ path, value });
    }).catch(e => {
      if (controller.signal.aborted) return;
      const retain = !(e instanceof ApiError) || e.status >= 500 || e.status === 429;
      set(last => ({ path, value: retain && last.path === path ? last.value : undefined,
        error: e instanceof Error ? e.message : "Connection unavailable." }));
    });
    return () => controller.abort();
  }, [path, revision, retry]);
  return { value: result.path === path ? result.value : undefined,
    error: result.path === path ? result.error : undefined, refresh: useCallback(() => refresh(x => x + 1), []) };
}

export type Page<T> = { items: T[]; total: number; page: number; pageSize: number };
export type User = { username: string; role: "Admin" | "Operator" | "Viewer"; version?: string };
export type Query = Record<string, string>;
export type Navigate = (view: string, query?: Query) => void;

export type Alert = { id: string; assetId: string; source: string; site: string; title: string; description?: string; demo: boolean;
  severity: number; originalSeverity: string; sourceStatus: string; teamStatus: string; ruleId?: string; ruleLevel?: number;
  agent?: string; sourceIp?: string; destinationIp?: string; mitre: string[]; sourceUrl?: string;
  lastSeen: string; firstSeen: string; occurrences: number; owner?: string; groupingReason: string };
export type Metrics = {
  occurredAt: string;
  cpu?: number | null;
  ram?: number | null;
  disk?: number | null;
  networkBps?: number | null;
  latencyMs?: number | null;
  packetLossPct?: number | null;
  probe?: string | null;
  target?: string | null;
  sourceKey?: string | null;
};
export type Asset = { id: string; name: string; site: string; environment: string; group?: string; tags: string[];
  status: string; statusAt?: string; lastSeen: string; demo: boolean; metrics?: Metrics };
export type Incident = { id: string; title: string; description?: string; status: string; priority: number;
  owner?: string; resolution?: string; openedAt: string; closedAt?: string; demo: boolean;
  acknowledgedAt?: string; acknowledgedBy?: string; checklist?: string[]; reviewedAnalysisId?: string;
  analysisDecision?: "Approved" | "Rejected"; analysisReviewedBy?: string;
  reviewState?: "None" | "ReadyForReview" | "Reviewed"; reviewRequestedAt?: string | null;
  reviewCompletedAt?: string | null; reviewedBy?: string | null };
export type Activity = { id: number; at: string; action: string; actor: string; detail?: string; entity?: string; entityId?: string;
  vpnType?: string; vpnUsername?: string; vpnCommonName?: string; vpnInstance?: string; vpnPeerIp?: string;
  ipAddress?: string; userAgent?: string; outcome?: string; authenticationMethod?: string; country?: string; region?: string;
  city?: string; deviceName?: string; deviceSource?: string; platform?: string; asn?: number; network?: string;
  requestId?: string; issuer?: string; providerSubject?: string; assurance?: string; authenticationFactors?: string; role?: string };
export type IntegrationAgentNode = {
  nodeName: string; provider: string; agentVersion?: string | null; productVersion?: string | null;
  status: string; lastHeartbeatAt: string; routeCount: number; updateAvailable: boolean;
};
export type Integration = {
  id: string; name: string; source: string; instance: string; site: string; environment: string;
  sourceBaseUrl?: string | null; lastReceived?: string; lastProcessed?: string; keyActive?: boolean;
  demo: boolean; failures?: number; serverVersion?: string; agentVersion?: string | null;
  updateAvailable?: boolean; agentNodes?: IntegrationAgentNode[];
};

export const levels = ["Informational", "Low", "Medium", "High", "Critical"];
export const teamStates = ["New", "Acknowledged", "In Progress", "Resolved", "Suppressed"];
export const incidentStates = ["Open", "In Progress", "Resolved", "Closed"];
const dateFormats = new Map<string, Intl.DateTimeFormat>();
export function date(value?: string | null, timezone = "Asia/Bangkok") {
  if (!value) return "—";
  let format = dateFormats.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, dateStyle: "medium", timeStyle: "short" });
    dateFormats.set(timezone, format);
  }
  const time = Date.parse(value);
  return Number.isFinite(time) ? format.format(time) : "—";
}
export function searchString(query: Query) {
  return new URLSearchParams(Object.entries(query).filter(([, value]) => value.length > 0)).toString();
}
