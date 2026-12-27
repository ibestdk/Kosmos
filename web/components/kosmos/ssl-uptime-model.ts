export type UptimeCheckRecord = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  state: string;
  overall?: string;
  lastCheckedAt?: string;
  latest?: {
    outcome: string;
    statusCode?: number;
    durationMs: number;
    certificateUntil?: string;
    reason?: string;
  };
  locations?: { id: string | null; name: string; state: string; lastCheckedAt?: string }[];
};

export type ServiceRef = {
  id: string;
  name: string;
  site: string;
};

export type TlsStatus = "expired" | "critical" | "warning" | "valid" | "none";
export type CheckHealth = "up" | "down" | "paused" | "pending";
export type UptimeFilter = "all" | "down" | "expiring" | "paused";

export type AggregatedCheck = {
  serviceId: string;
  serviceName: string;
  site: string;
  check: UptimeCheckRecord;
  effectiveState: string;
  health: CheckHealth;
  isHttps: boolean;
  certificateUntil: string | null;
  daysUntilExpiry: number | null;
  tlsStatus: TlsStatus;
  tlsLabel: string;
  tlsTone: string;
  urgency: number;
};

export type UptimeSummary = {
  total: number;
  up: number;
  down: number;
  paused: number;
  expiredTls: number;
  expiringSoonTls: number;
};

const DAY_MS = 86_400_000;

export function classifyTlsCertificate(
  certificateUntil: string | null | undefined,
  nowMs: number,
): { status: TlsStatus; daysRemaining: number | null; label: string; tone: string } {
  if (!certificateUntil) {
    return { status: "none", daysRemaining: null, label: "No TLS data", tone: "unknown" };
  }
  const expiresMs = Date.parse(certificateUntil);
  if (!Number.isFinite(expiresMs)) {
    return { status: "none", daysRemaining: null, label: "No TLS data", tone: "unknown" };
  }
  const daysRemaining = Math.floor((expiresMs - nowMs) / DAY_MS);
  if (daysRemaining <= 0) {
    return { status: "expired", daysRemaining, label: "Expired", tone: "critical" };
  }
  if (daysRemaining <= 14) {
    return { status: "critical", daysRemaining, label: `${daysRemaining}d left`, tone: "high" };
  }
  if (daysRemaining <= 30) {
    return { status: "warning", daysRemaining, label: `${daysRemaining}d left`, tone: "medium" };
  }
  return { status: "valid", daysRemaining, label: `${daysRemaining}d left`, tone: "healthy" };
}

function classifyCheckHealth(check: UptimeCheckRecord): { effectiveState: string; health: CheckHealth } {
  if (!check.enabled) return { effectiveState: "Paused", health: "paused" };
  const raw = (check.overall || check.state || "Pending").trim();
  const normalized = raw.toLowerCase();
  if (normalized === "up") return { effectiveState: raw, health: "up" };
  if (normalized.includes("down") || normalized === "failed" || normalized === "blocked") {
    return { effectiveState: raw, health: "down" };
  }
  return { effectiveState: raw, health: "pending" };
}

export function aggregateUptimeChecks(
  entries: { service: ServiceRef; checks: UptimeCheckRecord[] }[],
  nowMs = Date.now(),
): AggregatedCheck[] {
  const rows: AggregatedCheck[] = [];
  for (const { service, checks } of entries) {
    for (const check of checks) {
      const { effectiveState, health } = classifyCheckHealth(check);
      const isHttps = check.url.toLowerCase().startsWith("https://");
      const certUntil = check.latest?.certificateUntil ?? null;
      const tls = classifyTlsCertificate(certUntil, nowMs);
      const urgency =
        health === "down"
          ? 0
          : tls.status === "expired"
            ? 1
            : tls.status === "critical"
              ? 2
              : tls.status === "warning"
                ? 3
                : health === "pending"
                  ? 4
                  : health === "up"
                    ? 5
                    : 6;

      rows.push({
        serviceId: service.id,
        serviceName: service.name,
        site: service.site,
        check,
        effectiveState,
        health,
        isHttps,
        certificateUntil: certUntil,
        daysUntilExpiry: tls.daysRemaining,
        tlsStatus: tls.status,
        tlsLabel: tls.label,
        tlsTone: tls.tone,
        urgency,
      });
    }
  }
  return rows.sort(
    (a, b) =>
      a.urgency - b.urgency ||
      (a.daysUntilExpiry ?? Number.POSITIVE_INFINITY) - (b.daysUntilExpiry ?? Number.POSITIVE_INFINITY) ||
      a.serviceName.localeCompare(b.serviceName) ||
      a.check.name.localeCompare(b.check.name),
  );
}

export function filterAggregatedChecks(
  rows: AggregatedCheck[],
  options: { site?: string; filter?: UptimeFilter; search?: string } = {},
): AggregatedCheck[] {
  const site = options.site?.trim() ?? "";
  const filter = options.filter ?? "all";
  const needle = options.search?.trim().toLowerCase() ?? "";

  return rows.filter(row => {
    if (site && row.site !== site) return false;
    if (filter === "down" && row.health !== "down") return false;
    if (filter === "paused" && row.health !== "paused") return false;
    if (filter === "expiring" && !["expired", "critical", "warning"].includes(row.tlsStatus)) return false;
    if (needle) {
      const haystack = [row.serviceName, row.site, row.check.name, row.check.url];
      if (!haystack.some(part => part.toLowerCase().includes(needle))) return false;
    }
    return true;
  });
}

export function summarizeAggregatedChecks(rows: AggregatedCheck[]): UptimeSummary {
  let up = 0;
  let down = 0;
  let paused = 0;
  let expiredTls = 0;
  let expiringSoonTls = 0;
  for (const row of rows) {
    if (row.health === "up") up++;
    else if (row.health === "down") down++;
    else if (row.health === "paused") paused++;
    if (row.tlsStatus === "expired") expiredTls++;
    else if (row.tlsStatus === "critical" || row.tlsStatus === "warning") expiringSoonTls++;
  }
  return { total: rows.length, up, down, paused, expiredTls, expiringSoonTls };
}
