export type DiagnosticMode = "latency" | "dns" | "tls";

export type TlsExpiryHealth = {
  tone: "healthy" | "medium" | "high" | "critical";
  label: string;
};

export function normalizeDiagnosticTarget(raw: string): { host: string; port?: number } | null {
  const text = raw.trim();
  if (!text || /\s/.test(text) || text.length > 253) return null;

  if (text.includes("://")) {
    try {
      const parsed = new URL(text);
      if (!parsed.hostname) return null;
      const port = parsed.port
        ? Number(parsed.port)
        : parsed.protocol === "http:"
          ? 80
          : parsed.protocol === "https:"
            ? 443
            : undefined;
      return { host: parsed.hostname, port };
    } catch {
      return null;
    }
  }

  const withoutPath = text.split("/")[0] ?? "";
  const colonMatches = withoutPath.match(/:/g)?.length ?? 0;
  if (colonMatches === 1) {
    const [host, portStr] = withoutPath.split(":");
    const port = Number(portStr);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  }
  if (!withoutPath) return null;
  return { host: withoutPath };
}

export function computeJitterMs(latencies: number[]): number | null {
  const valid = latencies.filter(v => Number.isFinite(v) && v >= 0);
  if (valid.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < valid.length; i++) {
    sum += Math.abs(valid[i] - valid[i - 1]);
  }
  return Math.round((sum / (valid.length - 1)) * 10) / 10;
}

export function classifyTlsExpiry(daysRemaining: number, isExpired: boolean, chainValid: boolean): TlsExpiryHealth {
  if (isExpired || daysRemaining < 0) return { tone: "critical", label: "Expired" };
  if (!chainValid) return { tone: "high", label: "Chain warning" };
  if (daysRemaining <= 7) return { tone: "critical", label: `Expires in ${daysRemaining}d` };
  if (daysRemaining <= 30) return { tone: "medium", label: `Renew soon (${daysRemaining}d)` };
  return { tone: "healthy", label: `Valid (${daysRemaining}d)` };
}
