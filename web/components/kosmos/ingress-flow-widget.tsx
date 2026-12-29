"use client";

import { useMemo, useState } from "react";
import { Pause, Play, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { searchString, useRead, type Navigate } from "./api";
import { Panel, Pill, State } from "./shared";
import { useLivePulse } from "./use-live-pulse";

type FirewallNode = {
  id: string;
  name: string;
  kind: string;
  events: number;
  passed?: number;
  blocked: number;
  allowed: number;
  otherAction?: number;
  scope?: string;
  site?: string | null;
  status: string;
};

type SourceNode = {
  id: string;
  label: string;
  subtitle: string;
  metricKind?: "observations" | "inventory";
  scope?: string;
  events: number;
  errors: number;
  warnings: number;
  ok?: number;
  avgLatencyMs?: number | null;
  objects: number;
  status: string;
  targetView: string;
  targetSection: string;
};

type IngressFlowCoverage = {
  mode: string;
  hopSemantics: string;
  windowHours: number;
  siteScope: string;
  firewallScope: string;
  haproxyScope: string;
  traefikScope: string;
  unassignedFirewallObservations: number;
  unassignedHaproxyObservations: number;
  unassignedTraefikObservations: number;
};

type IngressFlowResponse = {
  hours: number;
  site: string | null;
  sites: string[];
  generatedAt: string;
  coverage?: IngressFlowCoverage;
  internet: {
    totalEvents: number;
    passedEvents?: number;
    allowedEvents: number;
    blockedEvents: number;
    otherActionEvents?: number;
    proxyObservations?: number;
    activeAlerts: number;
    status: string;
  };
  firewalls: FirewallNode[];
  sources: SourceNode[];
  totals: {
    assets: number;
    healthyAssets: number;
    problemAssets: number;
    services: number;
  };
};

const SOURCE_ACCENT: Record<string, string> = {
  traefik: "#22d3ee",
  npm: "#34d399",
  k3s: "#a78bfa",
  haproxy: "#38bdf8",
  other: "#fbbf24",
};

const SOURCE_SHORT: Record<string, string> = {
  traefik: "TR",
  npm: "NP",
  k3s: "K3",
  haproxy: "HP",
  other: "OT",
};

function toneColor(status: string, fallback = "#2dd4bf"): string {
  switch (status) {
    case "Degraded": return "#f43f5e";
    case "Warning": return "#f59e0b";
    case "Healthy": return fallback;
    default: return "#64748b";
  }
}

function statusPillTone(status: string): string | undefined {
  if (status === "Degraded") return "high";
  if (status === "Warning") return "medium";
  if (status === "Healthy") return "healthy";
  return undefined;
}

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function bezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = (x2 - x1) * 0.5;
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function IngressFlowWidget({
  hours,
  revision,
  navigate,
  operate,
}: {
  hours: string | number;
  revision: number;
  navigate: Navigate;
  operate: boolean;
}) {
  const [site, setSite] = useState("");
  const [paused, setPaused] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const { surging, pulseCount } = useLivePulse(revision);

  const flow = useRead<IngressFlowResponse>(
    "/noc/ingress-flow?" + searchString({ hours: String(hours), site }),
    revision,
  );

  const layout = useMemo(() => {
    const firewalls = (flow.value?.firewalls ?? []).slice(0, 4);
    const sources = flow.value?.sources ?? [];
    const topPad = 48;
    const bottomPad = 24;
    const srcCount = Math.max(1, sources.length);
    const srcHeight = 62;
    const srcGap = 16;
    const srcTotalH = srcCount * srcHeight + (srcCount - 1) * srcGap;
    const svgH = Math.max(456, topPad + srcTotalH + bottomPad);
    const contentH = svgH - topPad - bottomPad;
    const internetCenterY = topPad + contentH / 2;

    const fwCount = Math.max(1, firewalls.length);
    const fwHeight = fwCount === 1 ? 104 : fwCount === 2 ? 84 : 66;
    const fwGap = 18;
    const fwTotalH = fwCount * fwHeight + (fwCount - 1) * fwGap;
    const fwStartY = topPad + (contentH - fwTotalH) / 2;

    const fwPositions = firewalls.map((fw, idx) => {
      const y = fwStartY + idx * (fwHeight + fwGap);
      return { fw, x: 356, y, w: 206, h: fwHeight, cy: y + fwHeight / 2 };
    });

    const srcStartY = topPad + (contentH - srcTotalH) / 2;

    const srcPositions = sources.map((src, idx) => {
      const y = srcStartY + idx * (srcHeight + srcGap);
      return { src, x: 706, y, w: 250, h: srcHeight, cy: y + srcHeight / 2 };
    });

    return { svgH, internetCenterY, fwPositions, srcPositions };
  }, [flow.value]);

  function openSource(src: SourceNode) {
    if (src.targetView === "ingress-fleet") navigate("ingress-fleet", src.targetSection ? { provider: src.targetSection } : {});
    else if (src.targetView === "traffic-trace") navigate("traffic-trace");
    else if (src.targetView === "firewall") navigate("firewall", src.targetSection ? { kind: src.targetSection } : {});
    else if (src.targetView === "noc-containers") navigate("noc-containers", { section: src.targetSection || "ingress" });
    else if (src.targetView === "operations") navigate("operations", { tab: src.targetSection || "Service health" });
    else navigate("service-dependency-map", site ? { site } : {});
  }

  function openFirewall() {
    if (operate) navigate("firewall", { hours: String(hours) });
    else navigate("noc-network", { section: "topology" });
  }

  return (
    <Panel
      title="Ingress traffic flow"
      action={
        <div className="actions">
          <span
            className={`noc-live-pill${surging ? " is-surging" : ""}`}
            role="status"
            aria-live="polite"
            title={pulseCount > 0 ? `${pulseCount} live SignalR updates received` : "Listening to live SignalR telemetry stream"}
          >
            <i aria-hidden="true" />
            {surging ? "Live · Surge" : "Live"}
          </span>
          {flow.value && flow.value.sites.length > 0 && (
            <select
              aria-label="Filter ingress flow by site"
              className="noc-flow-select"
              value={site}
              onChange={e => setSite(e.target.value)}
            >
              <option value="">All sites</option>
              {flow.value.sites.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          )}
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-label={paused ? "Play traffic animation" : "Pause traffic animation"}
            onClick={() => setPaused(p => !p)}
          >
            {paused ? <Play size={12} aria-hidden="true" /> : <Pause size={12} aria-hidden="true" />}
            {paused ? "Play" : "Pause"}
          </Button>
          <Button type="button" size="xs" variant="outline" onClick={() => navigate("noc-network", { section: "topology" })}>
            Topology
          </Button>
          <Button type="button" size="xs" variant="ghost" aria-label="Refresh ingress flow" onClick={flow.refresh}>
            <RefreshCw size={12} aria-hidden="true" />
          </Button>
        </div>
      }
    >
      {!flow.value ? (
        <State error={flow.error} retry={flow.refresh}>Loading live ingress traffic flow…</State>
      ) : (
        <div className={`noc-flow-shell${paused ? " is-paused" : ""}${surging && !paused ? " is-surging" : ""}`}>
          <div className="noc-flow-canvas">
            <svg
              role="img"
              aria-label="Animated ingress traffic flow from Internet through Firewall to Traefik, NPM, K3s Ingress Cluster, HAProxy, and other sources"
              viewBox={`0 0 980 ${layout.svgH}`}
              className="noc-flow-svg"
            >
              <defs>
                <pattern id="noc-flow-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                  <circle cx="2" cy="2" r="1" fill="currentColor" opacity="0.14" />
                </pattern>
                <filter id="noc-flow-glow" x="-50%" y="-50%" width="200%" height="200%">
                  <feGaussianBlur stdDeviation="3.2" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
                <linearGradient id="noc-flow-inet-grad" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#38bdf8" />
                  <stop offset="100%" stopColor="#2dd4bf" />
                </linearGradient>
              </defs>

              <rect x="0" y="0" width="980" height={layout.svgH} rx="14" fill="url(#noc-flow-grid)" />

              {/* Column stage labels */}
              <text x="117" y="26" textAnchor="middle" className="noc-flow-stage">INTERNET</text>
              <text x="459" y="26" textAnchor="middle" className="noc-flow-stage">FIREWALL &amp; GATEWAY</text>
              <text x="831" y="26" textAnchor="middle" className="noc-flow-stage">INGRESS SOURCES</text>

              {/* Animated lines: Internet -> Firewall(s) */}
              {layout.fwPositions.map(({ fw, x, cy }, idx) => {
                const pathId = `inet-fw-${idx}`;
                const d = bezierPath(210, layout.internetCenterY, x, cy);
                const color = toneColor(fw.status, "#38bdf8");
                const active = fw.events > 0 || flow.value!.internet.totalEvents > 0;
                const dimmed = hoveredId !== null && hoveredId !== "internet" && hoveredId !== fw.id && !layout.srcPositions.some(s => s.src.id === hoveredId);
                const dur = active ? `${Math.max(1.6, 2.8 - Math.min(1.0, fw.events / 500)).toFixed(2)}s` : "4.2s";
                return (
                  <g key={pathId} className="noc-flow-edge" data-dimmed={dimmed}>
                    <path d={d} fill="none" stroke={color} strokeOpacity="0.22" strokeWidth="5" />
                    <path
                      id={pathId}
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeOpacity={active ? "0.9" : "0.45"}
                      strokeWidth={active ? "2.4" : "1.8"}
                      strokeDasharray="7 9"
                      className="noc-flow-stream"
                    />
                    {!paused && (
                      <>
                        <circle r={active ? 4.2 : 3} fill={color} filter="url(#noc-flow-glow)">
                          <animateMotion dur={dur} repeatCount="indefinite" path={d} />
                        </circle>
                        <circle r={active ? 3.2 : 2.2} fill="#e0f2fe" opacity="0.85">
                          <animateMotion dur={dur} begin={`-${(Number.parseFloat(dur) / 2).toFixed(2)}s`} repeatCount="indefinite" path={d} />
                        </circle>
                      </>
                    )}
                  </g>
                );
              })}

              {/* Animated lines: Firewall(s) -> Sources */}
              {layout.srcPositions.map(({ src, x, cy }, sIdx) => {
                const anchorFw = layout.fwPositions[sIdx % layout.fwPositions.length];
                const d = bezierPath(anchorFw.x + anchorFw.w, anchorFw.cy, x, cy);
                const accent = SOURCE_ACCENT[src.id] || "#2dd4bf";
                const color = toneColor(src.status, accent);
                const active = src.events > 0 || src.objects > 0;
                const isHighlighted = hoveredId === src.id || hoveredId === anchorFw.fw.id || hoveredId === "internet";
                const dimmed = hoveredId !== null && !isHighlighted;
                const dur = active ? `${(2.0 + (sIdx % 3) * 0.35).toFixed(2)}s` : `${(4.2 + (sIdx % 3) * 0.45).toFixed(2)}s`;
                return (
                  <g key={`fw-src-${src.id}`} className="noc-flow-edge" data-dimmed={dimmed}>
                    <path d={d} fill="none" stroke={color} strokeOpacity={isHighlighted ? "0.35" : "0.16"} strokeWidth={isHighlighted ? "6" : "4.5"} />
                    <path
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeOpacity={active || isHighlighted ? "0.95" : "0.42"}
                      strokeWidth={active || isHighlighted ? "2.2" : "1.6"}
                      strokeDasharray="6 9"
                      className="noc-flow-stream"
                    />
                    {!paused && (
                      <>
                        <circle r={active ? 3.8 : 2.6} fill={color} filter="url(#noc-flow-glow)">
                          <animateMotion dur={dur} begin={`-${(sIdx * 0.35).toFixed(2)}s`} repeatCount="indefinite" path={d} />
                        </circle>
                        {active && (
                          <circle r="2.4" fill="#ffffff" opacity="0.85">
                            <animateMotion dur={dur} begin={`-${(sIdx * 0.35 + Number.parseFloat(dur) / 2).toFixed(2)}s`} repeatCount="indefinite" path={d} />
                          </circle>
                        )}
                      </>
                    )}
                  </g>
                );
              })}

              {/* Stage 1 Node: Internet */}
              <g
                role="button"
                tabIndex={0}
                aria-label="Internet ingress summary"
                className="noc-flow-node"
                transform={`translate(24, ${layout.internetCenterY - 62})`}
                onMouseEnter={() => setHoveredId("internet")}
                onMouseLeave={() => setHoveredId(null)}
                onClick={() => navigate("alerts", { status: "Active" })}
                onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); navigate("alerts", { status: "Active" }); } }}
              >
                <rect width="186" height="124" rx="14" className="noc-flow-card" stroke="url(#noc-flow-inet-grad)" strokeWidth="1.6" />
                <circle cx="34" cy="36" r="16" fill="#38bdf8" fillOpacity="0.16" stroke="#38bdf8" strokeWidth="1.4" />
                <circle cx="34" cy="36" r="8" fill="none" stroke="#38bdf8" strokeWidth="1.2" />
                <line x1="26" y1="36" x2="42" y2="36" stroke="#38bdf8" strokeWidth="1.1" />
                <ellipse cx="34" cy="36" rx="4" ry="8" fill="none" stroke="#38bdf8" strokeWidth="1.1" />
                <text x="58" y="34" className="noc-flow-title">Internet</text>
                <text x="58" y="49" className="noc-flow-sub">External Ingress</text>
                <circle cx="168" cy="24" r="5" fill={toneColor(flow.value.internet.status, "#2dd4bf")} filter="url(#noc-flow-glow)" className="noc-flow-beacon" />
                <text x="18" y="82" className="noc-flow-metric">
                  {operate
                    ? flow.value.coverage?.firewallScope === "unavailable"
                      ? "Site FW N/A"
                      : `${formatCompact(flow.value.internet.totalEvents)} fw obs`
                    : `${flow.value.totals.services} services`}
                </text>
                <text x="18" y="102" className="noc-flow-sub">
                  {operate
                    ? `${formatCompact(flow.value.internet.blockedEvents)} block · ${flow.value.internet.activeAlerts} alerts`
                    : `${flow.value.internet.activeAlerts} active alerts`}
                </text>
              </g>

              {/* Stage 2 Nodes: Firewall / Gateway */}
              {layout.fwPositions.map(({ fw, x, y, w, h }) => {
                const color = toneColor(fw.status, "#2dd4bf");
                const passed = fw.passed ?? fw.allowed;
                const otherAct = fw.otherAction ?? 0;
                const fwMetric = fw.scope === "unavailable"
                  ? "Unassigned to site"
                  : fw.events > 0
                    ? `${formatCompact(passed)} pass · ${formatCompact(fw.blocked)} block${otherAct > 0 ? ` · ${formatCompact(otherAct)} oth` : ""}`
                    : fw.status;
                return (
                  <g
                    key={fw.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`Firewall ${fw.name}: ${fwMetric}`}
                    className="noc-flow-node"
                    transform={`translate(${x}, ${y})`}
                    onMouseEnter={() => setHoveredId(fw.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={openFirewall}
                    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openFirewall(); } }}
                  >
                    <rect width={w} height={h} rx="14" className="noc-flow-card" stroke={color} strokeOpacity="0.65" strokeWidth="1.6" />
                    <rect x="0" y="12" width="4" height={h - 24} rx="2" fill={color} />
                    <circle cx="28" cy={h / 2} r="14" fill={color} fillOpacity="0.16" stroke={color} strokeWidth="1.2" />
                    <path d={`M 28 ${h / 2 - 7} L 34 ${h / 2 - 4} V ${h / 2 + 1} C 34 ${h / 2 + 5} 31 ${h / 2 + 7} 28 ${h / 2 + 8} C 25 ${h / 2 + 7} 22 ${h / 2 + 5} 22 ${h / 2 + 1} V ${h / 2 - 4} Z`} fill="none" stroke={color} strokeWidth="1.3" />
                    <text x="50" y={h / 2 - 8} className="noc-flow-title">{fw.name.slice(0, 18)}</text>
                    <text x="50" y={h / 2 + 7} className="noc-flow-sub">{fw.kind}</text>
                    <text x="50" y={h / 2 + 23} className="noc-flow-sub">{fwMetric}</text>
                    <circle cx={w - 16} cy="18" r="4.5" fill={color} filter="url(#noc-flow-glow)" className="noc-flow-beacon" />
                  </g>
                );
              })}

              {/* Stage 3 Nodes: Sources (Traefik, NPM, K3s Ingress Cluster, HAProxy, Other) */}
              {layout.srcPositions.map(({ src, x, y, w, h }) => {
                const accent = SOURCE_ACCENT[src.id] || "#2dd4bf";
                const color = toneColor(src.status, accent);
                const isInventory = src.metricKind === "inventory" || (src.id !== "traefik" && src.id !== "haproxy");
                const metricLine = src.scope === "unavailable"
                  ? "Unassigned to site (deployment-wide)"
                  : src.id === "traefik"
                    ? (src.events > 0
                      ? `${formatCompact(src.events)} req${src.avgLatencyMs != null ? ` · ${src.avgLatencyMs}ms` : ""}${src.errors > 0 ? ` · ${src.errors} 5xx` : src.warnings > 0 ? ` · ${src.warnings} 4xx` : ""}`
                      : "Idle · Ready for traces")
                    : src.id === "haproxy"
                      ? (src.events > 0
                        ? `${formatCompact(src.events)} req${src.errors > 0 ? ` · ${src.errors} 5xx` : src.warnings > 0 ? ` · ${src.warnings} 4xx` : ""}${src.objects > 0 ? ` · ${src.objects} bnd` : ""}`
                        : src.objects > 0 ? `${src.objects} bindings` : "Idle · Ready")
                      : isInventory
                        ? (src.objects > 0
                          ? `${src.objects} objects${src.errors > 0 ? ` · ${src.errors} degraded` : ""}`
                          : "Idle · No objects")
                        : "Idle · Ready";
                return (
                  <g
                    key={src.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`${src.label}: ${metricLine}`}
                    className="noc-flow-node"
                    transform={`translate(${x}, ${y})`}
                    onMouseEnter={() => setHoveredId(src.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={() => openSource(src)}
                    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSource(src); } }}
                  >
                    <rect width={w} height={h} rx="12" className="noc-flow-card" stroke={color} strokeOpacity={hoveredId === src.id ? "1" : "0.55"} strokeWidth={hoveredId === src.id ? "2" : "1.3"} />
                    <rect x="0" y="10" width="4" height={h - 20} rx="2" fill={accent} />
                    <rect x="14" y="15" width="32" height="32" rx="8" fill={accent} fillOpacity="0.16" stroke={accent} strokeOpacity="0.6" />
                    <text x="30" y="35" textAnchor="middle" fill={accent} fontSize="11" fontWeight="700">{SOURCE_SHORT[src.id] || "SR"}</text>
                    <text x="56" y="26" className="noc-flow-title">{src.label}</text>
                    <text x="56" y="42" className="noc-flow-sub">{metricLine}</text>
                    <circle cx={w - 15} cy="20" r="4.5" fill={color} filter="url(#noc-flow-glow)" className={src.status === "Degraded" ? "noc-flow-beacon" : undefined} />
                  </g>
                );
              })}
            </svg>
          </div>

          <div className="noc-flow-footer">
            <div className="noc-flow-legend">
              <Pill tone={statusPillTone(flow.value.internet.status)}>Window: {flow.value.hours}h</Pill>
              <Pill>Per-hop observations</Pill>
              {flow.value.site && flow.value.coverage && (
                flow.value.coverage.unassignedFirewallObservations +
                flow.value.coverage.unassignedHaproxyObservations +
                flow.value.coverage.unassignedTraefikObservations > 0
              ) && (
                <Pill tone="medium">
                  Site scope excludes {formatCompact(
                    flow.value.coverage.unassignedFirewallObservations +
                    flow.value.coverage.unassignedHaproxyObservations +
                    flow.value.coverage.unassignedTraefikObservations
                  )} unassigned deployment-wide obs
                </Pill>
              )}
              <span className="muted">
                Assets: {flow.value.totals.healthyAssets}/{flow.value.totals.assets} healthy
                {flow.value.totals.problemAssets > 0 ? ` · ${flow.value.totals.problemAssets} problem` : ""}
              </span>
              <span className="muted">Services: {flow.value.totals.services}</span>
            </div>
            <span className="muted">Full-window aggregate · Hover a lane to isolate · Click to drill down</span>
          </div>
        </div>
      )}
    </Panel>
  );
}
