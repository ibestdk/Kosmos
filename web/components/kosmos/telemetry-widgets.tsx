"use client";

import { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  FileBarChart2,
  Flame,
  Gauge,
  HardDrive,
  MemoryStick,
  Network,
  ShieldAlert,
  Trophy,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { type Navigate, useRead } from "./api";
import { IpWithFlag } from "./country";
import { Panel, Pill, State } from "./shared";
import { buildSparklinePath, formatBytes, formatUptime, resourceTone } from "./v0250-models";

type HostHealthPoint = {
  at: string;
  cpuPct: number;
  ramPct: number;
  diskPct: number;
  netRxMbps: number;
  netTxMbps: number;
  diskReadMbps?: number;
  diskWriteMbps?: number;
  diskIops?: number;
};

type HostHealthResponse = {
  sampledAtUtc: string;
  hostname: string;
  osDescription: string;
  kosmosVersion: string;
  cpuCores: number;
  cpuPct: number;
  loadAverage: { m1: number | null; m5: number | null; m15: number | null };
  memory: { usedGb: number; totalGb: number; pct: number };
  disk: {
    usedGb: number;
    totalGb: number;
    freeGb?: number;
    pct: number;
    mount: string;
    readMbps?: number;
    writeMbps?: number;
    readIops?: number;
    writeIops?: number;
  };
  network: {
    rxMbps: number;
    txMbps: number;
    totalMbps?: number;
    totalRxBytes: number;
    totalTxBytes: number;
  };
  database: { sizeMb: number; activeConnections: number };
  uptimeSeconds: number;
  history: HostHealthPoint[];
};

type HostTelemetryResponse = {
  generatedAt: string;
  logWrite: {
    window: string;
    hours: number;
    stepMinutes: number;
    totalEvents: number;
    eventsPerHour: number;
    eventsPerSecond: number;
    breakdown: { firewall: number; ingress: number; netbird: number; alerts: number };
    buckets: { at: string; firewall: number; ingress: number; netbird: number; total: number }[];
  };
  diskForecast: {
    diskUsedGb: number;
    diskTotalGb: number;
    diskFreeGb: number;
    diskPct: number;
    dbTotalGb: number;
    tables: { firewallGb: number; ingressGb: number; netbirdGb: number; rollupsGb: number };
    dailyWriteGb: number;
    steadyStateDbGb: number;
    projectedSteadyDiskGb: number;
    steadyStateDiskPct: number;
    willFillUp: boolean;
    isTrimming: boolean;
    estimatedDaysToFull: number | null;
    projectedFullAt: string | null;
    riskLevel: "Low" | "Moderate" | "High" | "Critical";
    riskPct: number;
    retention: { firewallPassedDays: number; firewallRawDays: number; ingressDays: number; netbirdDays: number };
    verdict: string;
  };
};

type FirewallPeakResponse = {
  hours: number;
  stepMinutes: number;
  totalConnections: number;
  passedTotal: number;
  blockedTotal: number;
  blockedRatioPct: number;
  avgPerBucket: number;
  peak: { at: string; total: number; passed: number; blocked: number; connPerSec: number } | null;
  buckets: { at: string; passed: number; blocked: number; total: number }[];
};

type IngressRankResponse = {
  hours: number;
  totalRequests: number;
  total5xx: number;
  topDomains: {
    rank: number; host: string; provider: string; requests: number; errors5xx: number;
    errors4xx: number; errorRatePct: number; avgLatencyMs: number; sharePct: number;
  }[];
  topNodes: {
    rank: number; nodeName: string; provider: string; requests: number; errors5xx: number;
    errorRatePct: number; avgLatencyMs: number; sharePct: number;
  }[];
  topClients: {
    rank: number; clientIp: string; country?: string | null; requests: number; errors5xx: number;
    suspicious: number; avgLatencyMs: number; sharePct: number;
  }[];
  topBackends: {
    rank: number; service: string; backendAddress: string; provider: string; requests: number;
    errors5xx: number; avgLatencyMs: number; sharePct: number;
  }[];
};

function useHostHealthLive(revision: number) {
  const res = useRead<HostHealthResponse>("/overview/host-health", revision);
  useEffect(() => {
    const id = window.setInterval(res.refresh, 15_000);
    return () => window.clearInterval(id);
  }, [res.refresh]);
  return res;
}

function fmtShortTime(iso: string, longSpan = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-GB", {
    timeZone: "Asia/Bangkok",
    ...(longSpan
      ? { day: "2-digit", month: "short" }
      : { hour: "2-digit", minute: "2-digit", hour12: false }),
  });
}

function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString();
}

function AreaSpark({
  values,
  secondary,
  color,
  secondaryColor,
  fixedMax,
}: {
  values: number[];
  secondary?: number[];
  color: string;
  secondaryColor?: string;
  fixedMax?: number;
}) {
  const w = 260;
  const h = 56;
  const all = secondary ? [...values, ...secondary] : values;
  const max = fixedMax ?? Math.max(1, ...all);
  const line = buildSparklinePath(values, w, h, max);
  const line2 = secondary ? buildSparklinePath(secondary, w, h, max) : "";
  const area = line ? `${line} L ${w} ${h} L 0 ${h} Z` : "";

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="tw-spark-svg" preserveAspectRatio="none" aria-hidden="true">
      <line x1="0" y1={h * 0.5} x2={w} y2={h * 0.5} stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
      {area && <path d={area} fill={color} fillOpacity="0.14" />}
      {line && <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
      {line2 && secondaryColor && (
        <path d={line2} fill="none" stroke={secondaryColor} strokeWidth="1.7" strokeDasharray="4 2" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}

// 1. Dedicated Host CPU Widget
export function HostCpuWidget({ revision }: { revision: number }) {
  const { value, error, refresh } = useHostHealthLive(revision);
  return (
    <Panel
      title="Host CPU Monitor"
      action={value ? <span className="muted">{value.cpuCores} cores · {value.hostname}</span> : undefined}
    >
      {!value ? <State error={error} retry={refresh}>Sampling CPU…</State> : (
        <div className="tw-metric-body">
          <div className="tw-hero-row">
            <div className="tw-hero-main">
              <span className="tw-icon-badge" style={{ color: "#38bdf8" }}><Cpu size={18} /></span>
              <div>
                <strong className="tw-hero-value" data-tone={resourceTone(value.cpuPct)}>{value.cpuPct.toFixed(1)}%</strong>
                <div className="muted tw-sub">
                  Load avg: {value.loadAverage.m1 ?? "—"} / {value.loadAverage.m5 ?? "—"} / {value.loadAverage.m15 ?? "—"}
                </div>
              </div>
            </div>
            <Pill tone={resourceTone(value.cpuPct) === "crit" ? "high" : resourceTone(value.cpuPct) === "warn" ? "medium" : "healthy"}>
              {resourceTone(value.cpuPct) === "crit" ? "High Load" : resourceTone(value.cpuPct) === "warn" ? "Busy" : "Normal"}
            </Pill>
          </div>
          <div className="host-vm-bar-track"><span className="host-vm-bar-fill" style={{ width: `${Math.max(2, Math.min(100, value.cpuPct))}%`, background: "#38bdf8" }} /></div>
          <AreaSpark values={value.history.map(h => h.cpuPct)} color="#38bdf8" fixedMax={100} />
          <div className="tw-foot-row">
            <span className="muted">Uptime {formatUptime(value.uptimeSeconds)}</span>
            <span className="muted">Peak {Math.max(value.cpuPct, ...value.history.map(h => h.cpuPct)).toFixed(1)}%</span>
          </div>
        </div>
      )}
    </Panel>
  );
}

// 2. Dedicated Host RAM Widget
export function HostRamWidget({ revision }: { revision: number }) {
  const { value, error, refresh } = useHostHealthLive(revision);
  return (
    <Panel
      title="Host Memory (RAM)"
      action={value ? <span className="muted">{value.memory.totalGb} GiB total</span> : undefined}
    >
      {!value ? <State error={error} retry={refresh}>Sampling memory…</State> : (
        <div className="tw-metric-body">
          <div className="tw-hero-row">
            <div className="tw-hero-main">
              <span className="tw-icon-badge" style={{ color: "#a855f7" }}><MemoryStick size={18} /></span>
              <div>
                <strong className="tw-hero-value" data-tone={resourceTone(value.memory.pct)}>{value.memory.pct.toFixed(1)}%</strong>
                <div className="muted tw-sub">
                  {value.memory.usedGb} GiB used · {Math.max(0, value.memory.totalGb - value.memory.usedGb).toFixed(2)} GiB free
                </div>
              </div>
            </div>
            <Pill tone={resourceTone(value.memory.pct) === "crit" ? "high" : resourceTone(value.memory.pct) === "warn" ? "medium" : "healthy"}>
              {resourceTone(value.memory.pct) === "crit" ? "Pressure" : "Healthy"}
            </Pill>
          </div>
          <div className="host-vm-bar-track"><span className="host-vm-bar-fill" style={{ width: `${Math.max(2, Math.min(100, value.memory.pct))}%`, background: "#a855f7" }} /></div>
          <AreaSpark values={value.history.map(h => h.ramPct)} color="#a855f7" fixedMax={100} />
          <div className="tw-foot-row">
            <span className="muted">PostgreSQL conns: {value.database.activeConnections}</span>
            <span className="muted">DB size: {(value.database.sizeMb / 1024).toFixed(2)} GiB</span>
          </div>
        </div>
      )}
    </Panel>
  );
}

// 3. Dedicated Host Disk Capacity Widget
export function HostDiskWidget({ revision }: { revision: number }) {
  const { value, error, refresh } = useHostHealthLive(revision);
  return (
    <Panel
      title="Host Disk & Storage"
      action={value ? <span className="muted">Mount {value.disk.mount}</span> : undefined}
    >
      {!value ? <State error={error} retry={refresh}>Sampling disk…</State> : (
        <div className="tw-metric-body">
          <div className="tw-hero-row">
            <div className="tw-hero-main">
              <span className="tw-icon-badge" style={{ color: "#f59e0b" }}><HardDrive size={18} /></span>
              <div>
                <strong className="tw-hero-value" data-tone={resourceTone(value.disk.pct)}>{value.disk.pct.toFixed(1)}%</strong>
                <div className="muted tw-sub">
                  {value.disk.usedGb} / {value.disk.totalGb} GiB · {(value.disk.freeGb ?? Math.max(0, value.disk.totalGb - value.disk.usedGb)).toFixed(1)} GiB free
                </div>
              </div>
            </div>
            <Pill tone={resourceTone(value.disk.pct) === "crit" ? "high" : resourceTone(value.disk.pct) === "warn" ? "medium" : "healthy"}>
              {value.disk.pct >= 88 ? "Warning" : "Healthy"}
            </Pill>
          </div>
          <div className="host-vm-bar-track"><span className="host-vm-bar-fill" style={{ width: `${Math.max(2, Math.min(100, value.disk.pct))}%`, background: "#f59e0b" }} /></div>
          <div className="tw-kv-grid">
            <div><span className="muted"><Database size={12} /> PostgreSQL</span><strong>{(value.database.sizeMb / 1024).toFixed(2)} GiB</strong></div>
            <div><span className="muted">Other OS / Docker</span><strong>{Math.max(0, value.disk.usedGb - value.database.sizeMb / 1024).toFixed(1)} GiB</strong></div>
          </div>
        </div>
      )}
    </Panel>
  );
}

// 4. Dedicated Host Disk I/O Widget (/proc/diskstats)
export function HostIoWidget({ revision }: { revision: number }) {
  const { value, error, refresh } = useHostHealthLive(revision);
  return (
    <Panel
      title="Host Disk I/O"
      action={value ? <span className="muted">/proc/diskstats</span> : undefined}
    >
      {!value ? <State error={error} retry={refresh}>Sampling Disk I/O…</State> : (
        <div className="tw-metric-body">
          <div className="tw-hero-row">
            <div className="tw-hero-main">
              <span className="tw-icon-badge" style={{ color: "#22d3ee" }}><Activity size={18} /></span>
              <div>
                <strong className="tw-hero-value">
                  R {(value.disk.readMbps ?? 0).toFixed(1)} · W {(value.disk.writeMbps ?? 0).toFixed(1)} <small>MB/s</small>
                </strong>
                <div className="muted tw-sub">
                  IOPS: {(value.disk.readIops ?? 0).toFixed(0)} read / {(value.disk.writeIops ?? 0).toFixed(0)} write
                </div>
              </div>
            </div>
          </div>
          <AreaSpark
            values={value.history.map(h => h.diskWriteMbps ?? 0)}
            secondary={value.history.map(h => h.diskReadMbps ?? 0)}
            color="#f59e0b"
            secondaryColor="#22d3ee"
          />
          <div className="tw-foot-row">
            <span className="tw-legend-item"><i style={{ background: "#f59e0b" }} /> Write MB/s</span>
            <span className="tw-legend-item"><i style={{ background: "#22d3ee" }} /> Read MB/s</span>
            <span className="muted">Total IOPS {((value.disk.readIops ?? 0) + (value.disk.writeIops ?? 0)).toFixed(0)}</span>
          </div>
        </div>
      )}
    </Panel>
  );
}

// 5. Dedicated Host Network & Bandwidth Widget
export function HostNetworkWidget({ revision }: { revision: number }) {
  const { value, error, refresh } = useHostHealthLive(revision);
  return (
    <Panel
      title="Host Network & Bandwidth"
      action={value ? <span className="muted">Total {(value.network.totalMbps ?? (value.network.rxMbps + value.network.txMbps)).toFixed(2)} Mbps</span> : undefined}
    >
      {!value ? <State error={error} retry={refresh}>Sampling bandwidth…</State> : (
        <div className="tw-metric-body">
          <div className="tw-hero-row">
            <div className="tw-hero-main">
              <span className="tw-icon-badge" style={{ color: "#10b981" }}><Network size={18} /></span>
              <div>
                <strong className="tw-hero-value">
                  ↓{value.network.rxMbps.toFixed(2)} · ↑{value.network.txMbps.toFixed(2)} <small>Mbps</small>
                </strong>
                <div className="muted tw-sub">
                  Cumulative ↓{formatBytes(value.network.totalRxBytes)} · ↑{formatBytes(value.network.totalTxBytes)}
                </div>
              </div>
            </div>
          </div>
          <AreaSpark
            values={value.history.map(h => h.netRxMbps)}
            secondary={value.history.map(h => h.netTxMbps)}
            color="#10b981"
            secondaryColor="#38bdf8"
          />
          <div className="tw-foot-row">
            <span className="tw-legend-item"><i style={{ background: "#10b981" }} /> Inbound RX</span>
            <span className="tw-legend-item"><i style={{ background: "#38bdf8" }} /> Outbound TX</span>
            <span className="muted">Peak {Math.max(0, ...value.history.map(h => h.netRxMbps + h.netTxMbps)).toFixed(2)} Mbps</span>
          </div>
        </div>
      )}
    </Panel>
  );
}

// 6. Log Write Volume & Ingestion Rate Widget (1h / 2h / 4h / 8h / 12h / 24h / 7d / 14d / 30d)
const LOG_WINDOWS = ["1h", "2h", "4h", "8h", "12h", "24h", "7d", "14d", "30d"] as const;

export function LogWriteRateWidget({ revision }: { revision: number }) {
  const [win, setWin] = useState<(typeof LOG_WINDOWS)[number]>("24h");
  const { value, error, refresh } = useRead<HostTelemetryResponse>(`/overview/host-telemetry?window=${win}`, revision);
  const lw = value?.logWrite;
  const maxBucket = lw ? Math.max(1, ...lw.buckets.map(b => b.total)) : 1;
  const longSpan = win === "7d" || win === "14d" || win === "30d";

  return (
    <Panel
      title="Log Write Volume & Ingestion Rate"
      action={
        <div className="tw-pill-bar" role="group" aria-label="Log write window">
          {LOG_WINDOWS.map(w => (
            <button key={w} type="button" className={win === w ? "tw-pill active" : "tw-pill"} onClick={() => setWin(w)}>
              {w}
            </button>
          ))}
        </div>
      }
    >
      {!lw ? <State error={error} retry={refresh}>Calculating log ingestion velocity…</State> : (
        <div className="tw-metric-body">
          <div className="tw-kpi-strip">
            <div><span className="muted"><FileBarChart2 size={12} /> Total ({lw.window})</span><strong>{fmtCompact(lw.totalEvents)}</strong></div>
            <div><span className="muted">Avg / hour</span><strong>{fmtCompact(Math.round(lw.eventsPerHour))}/h</strong></div>
            <div><span className="muted">Write rate</span><strong>{lw.eventsPerSecond.toFixed(1)} ev/s</strong></div>
            <div><span className="muted">Firewall / Ingress / VPN</span><strong>{fmtCompact(lw.breakdown.firewall)} · {fmtCompact(lw.breakdown.ingress)} · {fmtCompact(lw.breakdown.netbird)}</strong></div>
          </div>

          {lw.buckets.length > 0 ? (
            <div className="tw-bar-chart" role="img" aria-label={`Log write volume over ${lw.window}`}>
              {lw.buckets.map((b, idx) => {
                const fwH = (b.firewall / maxBucket) * 100;
                const ingH = (b.ingress / maxBucket) * 100;
                const nbH = (b.netbird / maxBucket) * 100;
                const tip = `${fmtShortTime(b.at, longSpan)} — Total ${b.total.toLocaleString()} (FW ${b.firewall.toLocaleString()}, Ingress ${b.ingress.toLocaleString()}, NetBird ${b.netbird.toLocaleString()})`;
                return (
                  <div key={b.at + idx} className="tw-bar-col" title={tip}>
                    <div className="tw-bar-stack">
                      {nbH > 0 && <span className="tw-bar-seg" style={{ height: `${Math.max(1.5, nbH)}%`, background: "#a855f7" }} />}
                      {ingH > 0 && <span className="tw-bar-seg" style={{ height: `${Math.max(1.5, ingH)}%`, background: "#22d3ee" }} />}
                      {fwH > 0 && <span className="tw-bar-seg" style={{ height: `${Math.max(1.5, fwH)}%`, background: "#38bdf8" }} />}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <State>No log writes recorded in this window.</State>
          )}

          <div className="tw-foot-row">
            <span className="tw-legend-item"><i style={{ background: "#38bdf8" }} /> Firewall</span>
            <span className="tw-legend-item"><i style={{ background: "#22d3ee" }} /> Ingress</span>
            <span className="tw-legend-item"><i style={{ background: "#a855f7" }} /> NetBird</span>
            {lw.buckets.length > 1 && (
              <span className="muted">
                {fmtShortTime(lw.buckets[0].at, longSpan)} → {fmtShortTime(lw.buckets[lw.buckets.length - 1].at, longSpan)}
              </span>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}

// 7. Disk Exhaustion Forecast Widget ("Will Disk Fill Up? Days to Full & Risk Level")
export function DiskForecastWidget({ revision }: { revision: number }) {
  const { value, error, refresh } = useRead<HostTelemetryResponse>("/overview/host-telemetry?window=24h", revision);
  const df = value?.diskForecast;

  const riskTone = df?.riskLevel === "Critical" ? "high"
    : df?.riskLevel === "High" ? "high"
    : df?.riskLevel === "Moderate" ? "medium"
    : "healthy";

  const riskColor = df?.riskLevel === "Critical" ? "#f43f5e"
    : df?.riskLevel === "High" ? "#fb923c"
    : df?.riskLevel === "Moderate" ? "#f59e0b"
    : "#10b981";

  return (
    <Panel
      title="Disk Exhaustion Forecast"
      action={df ? <Pill tone={riskTone}>{df.riskLevel} Risk · {df.riskPct}%</Pill> : undefined}
    >
      {!df ? <State error={error} retry={refresh}>Forecasting disk exhaustion trajectory…</State> : (
        <div className="tw-metric-body">
          <div className="tw-forecast-hero" style={{ borderColor: `${riskColor}55` }}>
            <span className="tw-icon-badge" style={{ color: riskColor }}>
              {df.willFillUp || df.riskLevel === "Critical" ? <AlertTriangle size={20} /> : <CheckCircle2 size={20} />}
            </span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="tw-forecast-headline">
                <strong>
                  {df.willFillUp && df.estimatedDaysToFull
                    ? `Estimated full in ~${df.estimatedDaysToFull} days`
                    : df.isTrimming
                      ? `Safe · Retention trimming DB toward ~${df.steadyStateDiskPct}%`
                      : `Safe · Stabilizes at ~${df.steadyStateDiskPct}% disk`}
                </strong>
                {df.estimatedDaysToFull && !df.willFillUp && (
                  <span className="muted"> (unretented worst-case: ~{df.estimatedDaysToFull}d)</span>
                )}
              </div>
              <p className="muted tw-verdict">{df.verdict}</p>
            </div>
          </div>

          <div className="tw-kpi-strip">
            <div><span className="muted"><Gauge size={12} /> Current Disk</span><strong>{df.diskUsedGb} / {df.diskTotalGb} GiB ({df.diskPct}%)</strong></div>
            <div><span className="muted">Free Space</span><strong>{df.diskFreeGb} GiB</strong></div>
            <div><span className="muted">Daily Write Rate</span><strong>{df.dailyWriteGb.toFixed(2)} GiB/day</strong></div>
            <div><span className="muted">Steady-State Target</span><strong>{df.projectedSteadyDiskGb} GiB</strong></div>
          </div>

          <div className="tw-table-bars">
            <div className="muted" style={{ fontSize: ".74rem" }}>
              PostgreSQL ({df.dbTotalGb} GiB) · Retention: {df.retention.firewallPassedDays}d Passed / {df.retention.firewallRawDays}d Blocked / {df.retention.ingressDays}d Ingress
            </div>
            <div className="tw-foot-row">
              <span>Firewall: <strong>{df.tables.firewallGb} GiB</strong></span>
              <span>Ingress: <strong>{df.tables.ingressGb} GiB</strong></span>
              <span>NetBird: <strong>{df.tables.netbirdGb} GiB</strong></span>
              <span>Rollups: <strong>{df.tables.rollupsGb} GiB</strong></span>
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}

// 8. Firewall Peak Traffic Explorer (1h / 2h / 4h / 6h / 8h / 10h / 12h / 24h)
const PEAK_HOURS = [1, 2, 4, 6, 8, 10, 12, 24] as const;

export function FirewallPeakTrafficWidget({ revision, openEvents }: { revision: number; openEvents: () => void }) {
  const [hrs, setHrs] = useState<(typeof PEAK_HOURS)[number]>(24);
  const { value, error, refresh } = useRead<FirewallPeakResponse>(`/overview/firewall-peak?hours=${hrs}`, revision);
  const maxVal = value ? Math.max(1, ...value.buckets.map(b => b.total)) : 1;

  return (
    <Panel
      title="Firewall Peak Traffic Explorer"
      action={
        <div className="tw-pill-bar" role="group" aria-label="Firewall peak hours">
          {PEAK_HOURS.map(h => (
            <button key={h} type="button" className={hrs === h ? "tw-pill active" : "tw-pill"} onClick={() => setHrs(h)}>
              {h}h
            </button>
          ))}
        </div>
      }
    >
      {!value ? <State error={error} retry={refresh}>Analyzing firewall connection peaks…</State> : (
        <div className="tw-metric-body">
          <div className="tw-kpi-strip">
            <div>
              <span className="muted"><Flame size={12} style={{ color: "#f59e0b" }} /> Peak Window</span>
              <strong>{value.peak ? `${fmtShortTime(value.peak.at)} · ${fmtCompact(value.peak.total)}` : "—"}</strong>
            </div>
            <div>
              <span className="muted">Peak Rate</span>
              <strong>{value.peak ? `${value.peak.connPerSec} conn/s` : "—"}</strong>
            </div>
            <div>
              <span className="muted">Total ({value.hours}h)</span>
              <strong>{fmtCompact(value.totalConnections)}</strong>
            </div>
            <div>
              <span className="muted"><ShieldAlert size={12} style={{ color: "#f43f5e" }} /> Blocked Share</span>
              <strong>{value.blockedRatioPct}% ({fmtCompact(value.blockedTotal)})</strong>
            </div>
          </div>

          {value.buckets.length > 0 ? (
            <div className="tw-bar-chart tw-peak-chart" role="img" aria-label={`Firewall connection peaks over ${value.hours} hours`}>
              {value.buckets.map((b, idx) => {
                const isPeak = value.peak && b.at === value.peak.at && b.total > 0;
                const passH = (b.passed / maxVal) * 100;
                const blkH = (b.blocked / maxVal) * 100;
                const tip = `${fmtShortTime(b.at)} — ${b.total.toLocaleString()} total (${b.passed.toLocaleString()} passed, ${b.blocked.toLocaleString()} blocked)${isPeak ? " ★ PEAK" : ""}`;
                return (
                  <div key={b.at + idx} className={`tw-bar-col${isPeak ? " is-peak" : ""}`} title={tip}>
                    {isPeak && <span className="tw-peak-dot" aria-hidden="true" />}
                    <div className="tw-bar-stack">
                      {blkH > 0 && <span className="tw-bar-seg" style={{ height: `${Math.max(1.5, blkH)}%`, background: "#f43f5e" }} />}
                      {passH > 0 && <span className="tw-bar-seg" style={{ height: `${Math.max(1.5, passH)}%`, background: isPeak ? "#f59e0b" : "#10b981" }} />}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <State>No inbound firewall traffic recorded in the last {value.hours}h.</State>
          )}

          <div className="tw-foot-row">
            <span className="tw-legend-item"><i style={{ background: "#10b981" }} /> Passed</span>
            <span className="tw-legend-item"><i style={{ background: "#f43f5e" }} /> Blocked</span>
            <span className="tw-legend-item"><i style={{ background: "#f59e0b" }} /> Peak ({value.stepMinutes}m step)</span>
            <Button size="xs" variant="ghost" onClick={openEvents}>Explorer</Button>
          </div>
        </div>
      )}
    </Panel>
  );
}

// 9. Ingress Traffic Leaderboard (Rank Widget: Domains / Nodes / Client IPs / Backends)
export function IngressTrafficRankWidget({
  hours,
  revision,
  navigate,
  investigate,
}: {
  hours: number;
  revision: number;
  navigate: Navigate;
  investigate: (ip: string) => void;
}) {
  const [tab, setTab] = useState<"domains" | "nodes" | "clients" | "backends">("domains");
  const { value, error, refresh } = useRead<IngressRankResponse>(`/overview/ingress-rank?hours=${hours}`, revision);

  return (
    <Panel
      title="Ingress Traffic Rank"
      action={
        <div className="tw-pill-bar" role="group" aria-label="Ingress rank dimension">
          <button type="button" className={tab === "domains" ? "tw-pill active" : "tw-pill"} onClick={() => setTab("domains")}>Domains</button>
          <button type="button" className={tab === "nodes" ? "tw-pill active" : "tw-pill"} onClick={() => setTab("nodes")}>Nodes</button>
          <button type="button" className={tab === "clients" ? "tw-pill active" : "tw-pill"} onClick={() => setTab("clients")}>Client IPs</button>
          <button type="button" className={tab === "backends" ? "tw-pill active" : "tw-pill"} onClick={() => setTab("backends")}>Backends</button>
        </div>
      }
    >
      {!value ? <State error={error} retry={refresh}>Ranking ingress traffic…</State> : (
        <div className="tw-metric-body">
          <div className="tw-foot-row" style={{ marginBottom: ".1rem" }}>
            <span className="muted"><Trophy size={12} style={{ color: "#f59e0b" }} /> {fmtCompact(value.totalRequests)} requests ({value.hours}h)</span>
            <span className="muted">5xx errors: <strong className={value.total5xx > 0 ? "error" : undefined}>{value.total5xx.toLocaleString()}</strong></span>
          </div>

          {tab === "domains" && (
            value.topDomains.length === 0 ? <State>No ingress domain traffic in this window.</State> : (
              <div className="tw-rank-list">
                {value.topDomains.map(d => (
                  <button
                    key={d.host}
                    type="button"
                    className="tw-rank-row"
                    onClick={() => navigate("ingress-fleet", { tab: "logs", q: d.host })}
                  >
                    <span className={`tw-rank-medal r${d.rank <= 3 ? d.rank : "n"}`}>#{d.rank}</span>
                    <div className="tw-rank-info">
                      <div className="tw-rank-top">
                        <strong className="tw-rank-label">{d.host}</strong>
                        <Pill>{d.provider}</Pill>
                      </div>
                      <div className="tw-rank-bar-track">
                        <span className="tw-rank-bar-fill" style={{ width: `${Math.max(3, Math.min(100, d.sharePct))}%`, background: "#22d3ee" }} />
                      </div>
                    </div>
                    <div className="tw-rank-stats">
                      <strong>{fmtCompact(d.requests)}</strong>
                      <small className="muted">{d.sharePct}% · {d.avgLatencyMs}ms{d.errors5xx > 0 ? ` · ${d.errors5xx} 5xx` : ""}</small>
                    </div>
                  </button>
                ))}
              </div>
            )
          )}

          {tab === "nodes" && (
            value.topNodes.length === 0 ? <State>No ingress node traffic in this window.</State> : (
              <div className="tw-rank-list">
                {value.topNodes.map(n => (
                  <button
                    key={`${n.provider}:${n.nodeName}`}
                    type="button"
                    className="tw-rank-row"
                    onClick={() => navigate("ingress-fleet", { tab: "fleet" })}
                  >
                    <span className={`tw-rank-medal r${n.rank <= 3 ? n.rank : "n"}`}>#{n.rank}</span>
                    <div className="tw-rank-info">
                      <div className="tw-rank-top">
                        <strong className="tw-rank-label">{n.nodeName}</strong>
                        <Pill>{n.provider}</Pill>
                      </div>
                      <div className="tw-rank-bar-track">
                        <span className="tw-rank-bar-fill" style={{ width: `${Math.max(3, Math.min(100, n.sharePct))}%`, background: "#10b981" }} />
                      </div>
                    </div>
                    <div className="tw-rank-stats">
                      <strong>{fmtCompact(n.requests)}</strong>
                      <small className="muted">{n.sharePct}% · {n.avgLatencyMs}ms{n.errors5xx > 0 ? ` · ${n.errors5xx} 5xx` : ""}</small>
                    </div>
                  </button>
                ))}
              </div>
            )
          )}

          {tab === "clients" && (
            value.topClients.length === 0 ? <State>No ingress client IPs in this window.</State> : (
              <div className="tw-rank-list">
                {value.topClients.map(c => (
                  <button
                    key={c.clientIp}
                    type="button"
                    className="tw-rank-row"
                    onClick={() => investigate(c.clientIp)}
                  >
                    <span className={`tw-rank-medal r${c.rank <= 3 ? c.rank : "n"}`}>#{c.rank}</span>
                    <div className="tw-rank-info">
                      <div className="tw-rank-top">
                        <IpWithFlag ip={c.clientIp} country={c.country} />
                        {c.suspicious > 0 && <Pill tone="high">{c.suspicious} suspicious</Pill>}
                      </div>
                      <div className="tw-rank-bar-track">
                        <span className="tw-rank-bar-fill" style={{ width: `${Math.max(3, Math.min(100, c.sharePct))}%`, background: c.suspicious > 0 ? "#f43f5e" : "#38bdf8" }} />
                      </div>
                    </div>
                    <div className="tw-rank-stats">
                      <strong>{fmtCompact(c.requests)}</strong>
                      <small className="muted">{c.sharePct}% · {c.avgLatencyMs}ms</small>
                    </div>
                  </button>
                ))}
              </div>
            )
          )}

          {tab === "backends" && (
            value.topBackends.length === 0 ? <State>No ingress backend traffic in this window.</State> : (
              <div className="tw-rank-list">
                {value.topBackends.map(b => (
                  <button
                    key={`${b.service}:${b.backendAddress}`}
                    type="button"
                    className="tw-rank-row"
                    onClick={() => navigate("ingress-fleet", { tab: "routes" })}
                  >
                    <span className={`tw-rank-medal r${b.rank <= 3 ? b.rank : "n"}`}>#{b.rank}</span>
                    <div className="tw-rank-info">
                      <div className="tw-rank-top">
                        <strong className="tw-rank-label">{b.service || b.backendAddress}</strong>
                        <Pill>{b.provider}</Pill>
                      </div>
                      <div className="tw-rank-bar-track">
                        <span className="tw-rank-bar-fill" style={{ width: `${Math.max(3, Math.min(100, b.sharePct))}%`, background: "#a855f7" }} />
                      </div>
                    </div>
                    <div className="tw-rank-stats">
                      <strong>{fmtCompact(b.requests)}</strong>
                      <small className="muted">{b.sharePct}% · {b.avgLatencyMs}ms{b.errors5xx > 0 ? ` · ${b.errors5xx} 5xx` : ""}</small>
                    </div>
                  </button>
                ))}
              </div>
            )
          )}
        </div>
      )}
    </Panel>
  );
}
