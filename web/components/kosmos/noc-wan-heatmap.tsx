"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { searchString, useRead, type Navigate } from "./api";
import { Panel, Pill, State } from "./shared";
import { cubicPath, FlowCanvas, FlowCard, flowColor, FlowEdge } from "./noc-flow-kit";

type HeatCell = {
  hour: string;
  samples: number;
  avgLatencyMs: number | null;
  jitterMs: number | null;
  maxLossPct: number | null;
};

type WanLinkRow = {
  assetId: string;
  name: string;
  site: string;
  role: "Primary" | "Backup";
  health: string;
  avgLatencyMs: number | null;
  avgJitterMs: number | null;
  latestLatencyMs: number | null;
  peakLossPct: number | null;
  latestLossPct: number | null;
  cells: HeatCell[];
};

type FailoverPair = {
  site: string;
  primaryName: string;
  primaryHealth: string;
  primaryLatencyMs: number | null;
  primaryLossPct: number | null;
  backupName: string;
  backupHealth: string;
  backupLatencyMs: number | null;
  backupLossPct: number | null;
  activePath: "primary" | "failover";
  reason: string;
};

type WanHeatmapResponse = {
  generatedAt: string;
  hours: number;
  site: string | null;
  sites: string[];
  buckets: string[];
  failover: FailoverPair[];
  links: WanLinkRow[];
};

function cellTone(metric: "latency" | "loss", cell: HeatCell): "empty" | "ok" | "warn" | "crit" {
  if (cell.samples === 0) return "empty";
  if (metric === "loss") {
    if (cell.maxLossPct == null) return "empty";
    if (cell.maxLossPct >= 5) return "crit";
    if (cell.maxLossPct >= 1) return "warn";
    return "ok";
  }
  if (cell.avgLatencyMs == null) return "empty";
  if (cell.avgLatencyMs >= 150) return "crit";
  if (cell.avgLatencyMs >= 70) return "warn";
  return "ok";
}

function shortHour(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.valueOf()) ? "" : String(d.getUTCHours()).padStart(2, "0");
}

export function NocWanHeatmapPanel({
  revision,
  navigate,
}: {
  revision: number;
  navigate: Navigate;
}) {
  const [site, setSite] = useState("");
  const [metric, setMetric] = useState<"latency" | "loss">("latency");
  const hm = useRead<WanHeatmapResponse>(
    "/noc/wan/heatmap?" + searchString({ hours: "24", site }),
    revision,
  );
  const data = hm.value;
  const topPair = data?.failover[0] ?? null;

  return (
    <div className="stack">
      <Panel
        title="Multi-ISP Failover Path & 24h Latency / Packet-Loss Heatmap"
        action={
          <div className="actions">
            {data && data.sites.length > 0 && (
              <select aria-label="Filter WAN heatmap by site" className="noc-flow-select" value={site} onChange={e => setSite(e.target.value)}>
                <option value="">All sites</option>
                {data.sites.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            )}
            <Button type="button" size="xs" variant={metric === "latency" ? "secondary" : "outline"} onClick={() => setMetric("latency")}>
              Latency (ms)
            </Button>
            <Button type="button" size="xs" variant={metric === "loss" ? "secondary" : "outline"} onClick={() => setMetric("loss")}>
              Packet Loss (%)
            </Button>
            <Button type="button" size="xs" variant="ghost" aria-label="Refresh WAN heatmap" onClick={hm.refresh}>
              <RefreshCw size={12} aria-hidden="true" />
            </Button>
          </div>
        }
      >
        {!data ? (
          <State error={hm.error} retry={hm.refresh}>Loading 24-hour WAN failover &amp; heatmap telemetry…</State>
        ) : (
          <div className="stack">
            {topPair && (
              <>
                <FlowCanvas
                  ariaLabel="Animated Multi-ISP Primary and Backup Failover path"
                  width={980}
                  height={230}
                  idPrefix="noc-failover"
                  stages={[
                    { x: 138, label: "SITE EDGE ROUTER" },
                    { x: 490, label: "ISP UPLINKS" },
                    { x: 842, label: "INTERNET BACKBONE" },
                  ]}
                >
                  <FlowEdge
                    d={cubicPath(252, 118, 376, 84)}
                    color={topPair.activePath === "primary" ? "#10b981" : "#f43f5e"}
                    glowId="noc-failover-glow"
                    active={topPair.activePath === "primary"}
                    dur="1.8s"
                    label={topPair.activePath === "primary" ? "ACTIVE" : "DEGRADED"}
                    midX={314}
                    midY={92}
                  />
                  <FlowEdge
                    d={cubicPath(252, 118, 376, 166)}
                    color={topPair.activePath === "failover" ? "#38bdf8" : "#64748b"}
                    glowId="noc-failover-glow"
                    active={topPair.activePath === "failover"}
                    dur="1.8s"
                    label={topPair.activePath === "failover" ? "FAILOVER ACTIVE" : "STANDBY"}
                    midX={314}
                    midY={154}
                  />
                  <FlowEdge
                    d={cubicPath(604, 84, 728, 118)}
                    color={topPair.activePath === "primary" ? "#10b981" : "#f43f5e"}
                    glowId="noc-failover-glow"
                    active={topPair.activePath === "primary"}
                    dur="1.8s"
                  />
                  <FlowEdge
                    d={cubicPath(604, 166, 728, 118)}
                    color={topPair.activePath === "failover" ? "#38bdf8" : "#64748b"}
                    glowId="noc-failover-glow"
                    active={topPair.activePath === "failover"}
                    dur="1.8s"
                  />

                  <FlowCard
                    x={24}
                    y={87}
                    w={228}
                    h={62}
                    title={`${topPair.site} Edge`}
                    subtitle={topPair.activePath === "failover" ? "Failover Recommended" : "Primary Path Active"}
                    badge="GW"
                    accent="#2dd4bf"
                    statusColor={topPair.activePath === "failover" ? "#f59e0b" : "#10b981"}
                    glowId="noc-failover-glow"
                    pulse={topPair.activePath === "failover"}
                  />
                  <FlowCard
                    x={376}
                    y={53}
                    w={228}
                    h={62}
                    title={topPair.primaryName.slice(0, 22)}
                    subtitle={`Primary · ${topPair.primaryLatencyMs != null ? `${topPair.primaryLatencyMs}ms` : "—"} · ${topPair.primaryLossPct != null ? `${topPair.primaryLossPct}% loss` : "0%"}`}
                    badge="P1"
                    accent="#10b981"
                    statusColor={flowColor(topPair.primaryHealth === "Failover Recommended" ? "Degraded" : topPair.primaryHealth, "#10b981")}
                    glowId="noc-failover-glow"
                    pulse={topPair.primaryHealth === "Failover Recommended"}
                  />
                  <FlowCard
                    x={376}
                    y={135}
                    w={228}
                    h={62}
                    title={topPair.backupName.slice(0, 22)}
                    subtitle={`Backup · ${topPair.backupLatencyMs != null ? `${topPair.backupLatencyMs}ms` : "Standby"} · ${topPair.backupLossPct != null ? `${topPair.backupLossPct}% loss` : "0%"}`}
                    badge="B2"
                    accent="#38bdf8"
                    statusColor={topPair.activePath === "failover" ? "#38bdf8" : "#64748b"}
                    glowId="noc-failover-glow"
                    pulse={topPair.activePath === "failover"}
                  />
                  <FlowCard
                    x={728}
                    y={87}
                    w={228}
                    h={62}
                    title="Upstream Transit"
                    subtitle={topPair.activePath === "failover" ? "Rerouted via Backup ISP" : "Direct Primary Transit"}
                    badge="IN"
                    accent="#a78bfa"
                    statusColor="#2dd4bf"
                    glowId="noc-failover-glow"
                  />
                </FlowCanvas>
                <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>{topPair.reason}</p>
              </>
            )}

            {data.links.length === 0 ? (
              <State>No WAN latency or packet-loss metrics recorded in the last 24 hours yet.</State>
            ) : (
              <div className="table-wrap">
                <table className="noc-heatmap-table" aria-label="24-hour WAN latency and packet-loss heatmap">
                  <thead>
                    <tr>
                      <th scope="col">WAN Link / Gateway</th>
                      <th scope="col">Role</th>
                      <th scope="col">Avg ms / Jitter</th>
                      <th scope="col">Peak Loss</th>
                      {data.buckets.map(b => (
                        <th key={b} scope="col" className="noc-heatmap-hr" title={`${b} UTC`}>{shortHour(b)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.links.map(link => (
                      <tr key={link.assetId}>
                        <td>
                          <button type="button" className="link-button" onClick={() => navigate("latency-packet-loss", { site: link.site, asset: link.assetId })}>
                            {link.name}
                          </button>
                          <div className="muted" style={{ fontSize: "0.72rem" }}>{link.site}</div>
                        </td>
                        <td>
                          <Pill tone={link.health === "Failover Recommended" ? "high" : link.role === "Primary" ? "healthy" : undefined}>
                            {link.role}
                          </Pill>
                        </td>
                        <td style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                          {link.avgLatencyMs == null ? "—" : `${link.avgLatencyMs}ms`}
                          {link.avgJitterMs != null ? ` / ±${link.avgJitterMs}ms` : ""}
                        </td>
                        <td style={{ fontVariantNumeric: "tabular-nums" }}>
                          {link.peakLossPct == null ? "—" : `${link.peakLossPct}%`}
                        </td>
                        {link.cells.map(cell => {
                          const tone = cellTone(metric, cell);
                          const tip = cell.samples === 0
                            ? `${cell.hour} UTC · No samples`
                            : `${cell.hour} UTC · Avg ${cell.avgLatencyMs ?? "—"} ms · Jitter ±${cell.jitterMs ?? 0} ms · Max loss ${cell.maxLossPct ?? 0}% (${cell.samples} samples)`;
                          return (
                            <td key={cell.hour} className="noc-heatmap-cell-wrap" title={tip}>
                              <span className="noc-heatmap-cell" data-tone={tone} />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}
