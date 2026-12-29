"use client";

import { useMemo, useState } from "react";
import { Globe, Pause, Play, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { searchString, useRead, type Navigate } from "./api";
import { IpWithFlag } from "./country";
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
  connected?: boolean;
  targetView: string;
  targetSection: string;
};

type LiveIngressNode = {
  id: string;
  nodeName: string;
  provider: string;
  site: string;
  clusterGroup: string;
  version: string;
  agentVersion: string;
  offline: boolean;
  status: string;
  routes: number;
  files: number;
  configErrors: number;
  events: number;
  errors: number;
  warnings: number;
  avgLatencyMs?: number | null;
  lastHeartbeatAt: string;
};

type InboundPublicIp = {
  ip: string;
  country?: string | null;
  events: number;
  passed: number;
  blocked: number;
};

type WanGateway = {
  name: string;
  targetIp: string;
  status: string;
  action: string;
  lastSeenAt: string;
  detail?: string | null;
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
    inboundPublicIps?: InboundPublicIp[];
    wanGateways?: WanGateway[];
  };
  firewalls: FirewallNode[];
  sources: SourceNode[];
  nodes?: LiveIngressNode[];
  totals: {
    assets: number;
    healthyAssets: number;
    problemAssets: number;
    services: number;
  };
};

type LeafCard = {
  key: string;
  provider: string;
  shortCode: string;
  label: string;
  metricLine: string;
  status: string;
  connected: boolean;
  behindHaproxy: boolean;
  events: number;
  targetView: string;
  targetSection: string;
  nodeName?: string;
};

const PROVIDER_ACCENT: Record<string, string> = {
  traefik: "#22d3ee",
  npm: "#34d399",
  k3s: "#a78bfa",
  haproxy: "#38bdf8",
  other: "#fbbf24",
};

const PROVIDER_SHORT: Record<string, string> = {
  traefik: "TR",
  npm: "NP",
  k3s: "K3",
  haproxy: "HP",
  other: "OT",
};

const MUTED_GREY = "#64748b";

function toneColor(status: string, accent = "#2dd4bf", connected = true): string {
  if (!connected && status === "Idle") return MUTED_GREY;
  switch (status) {
    case "Degraded": return "#f43f5e";
    case "Warning": return "#f59e0b";
    case "Healthy": return accent;
    default: return MUTED_GREY;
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

function formatLeafMetric(events: number, routes: number, avgMs: number | null | undefined, errors5xx: number, warnings4xx: number, configErrors: number, offline: boolean, isInventoryOnly = false): string {
  if (offline) return "Offline · Heartbeat missed";
  const parts: string[] = [];
  if (events > 0) parts.push(`${formatCompact(events)} req`);
  if (avgMs != null && events > 0) parts.push(`${avgMs}ms`);
  if (errors5xx > 0) parts.push(`${formatCompact(errors5xx)} 5xx`);
  else if (warnings4xx > 0 && events > 0 && parts.length < 2) parts.push(`${formatCompact(warnings4xx)} 4xx`);
  if (routes > 0) parts.push(`${routes} ${isInventoryOnly ? "objects" : "routes"}`);
  if (configErrors > 0) parts.push(`${configErrors} err`);
  if (parts.length === 0) return "Not connected";
  return parts.join(" · ");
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
    const firewalls = (flow.value?.firewalls ?? []).slice(0, 3);
    const sources = flow.value?.sources ?? [];
    const liveNodes = flow.value?.nodes ?? [];

    const sourceById = new Map(sources.map(s => [s.id, s]));
    const haproxySrc = sourceById.get("haproxy") ?? {
      id: "haproxy",
      label: "HAProxy / LB",
      subtitle: "Load Balancers",
      events: 0,
      errors: 0,
      warnings: 0,
      objects: 0,
      status: "Idle",
      connected: false,
      targetView: operate ? "firewall" : "service-dependency-map",
      targetSection: operate ? "HAProxy" : "",
    };

    const leaves: LeafCard[] = [];

    // 1. Traefik nodes (behind HAProxy / LB)
    const traefikLive = liveNodes.filter(n => n.provider === "traefik");
    const traefikSrc = sourceById.get("traefik");
    if (traefikLive.length > 0) {
      for (const n of traefikLive) {
        leaves.push({
          key: `node:${n.id}`,
          provider: "traefik",
          shortCode: "TR",
          label: n.nodeName,
          metricLine: formatLeafMetric(n.events, n.routes, n.avgLatencyMs, n.errors, n.warnings, n.configErrors, n.offline),
          status: n.status,
          connected: !n.offline,
          behindHaproxy: true,
          events: n.events,
          targetView: operate ? "ingress-fleet" : "noc-containers",
          targetSection: "traefik",
          nodeName: n.nodeName,
        });
      }
    } else if (traefikSrc) {
      const conn = traefikSrc.connected ?? (traefikSrc.events > 0 || traefikSrc.objects > 0);
      leaves.push({
        key: "src:traefik",
        provider: "traefik",
        shortCode: "TR",
        label: traefikSrc.label,
        metricLine: traefikSrc.scope === "unavailable"
          ? "Unassigned to site"
          : formatLeafMetric(traefikSrc.events, traefikSrc.objects, traefikSrc.avgLatencyMs, traefikSrc.errors, traefikSrc.warnings, 0, false),
        status: traefikSrc.status,
        connected: conn,
        behindHaproxy: true,
        events: traefikSrc.events,
        targetView: traefikSrc.targetView,
        targetSection: traefikSrc.targetSection,
      });
    }

    // 2. K3s Ingress clusters (behind HAProxy / LB)
    const k3sLive = liveNodes.filter(n => n.provider === "k3s");
    const k3sSrc = sourceById.get("k3s");
    if (k3sLive.length > 0) {
      for (const n of k3sLive) {
        leaves.push({
          key: `node:${n.id}`,
          provider: "k3s",
          shortCode: "K3",
          label: n.nodeName,
          metricLine: formatLeafMetric(n.events, n.routes, n.avgLatencyMs, n.errors, n.warnings, n.configErrors, n.offline),
          status: n.status,
          connected: !n.offline,
          behindHaproxy: true,
          events: n.events,
          targetView: operate ? "ingress-fleet" : "noc-containers",
          targetSection: "k3s",
          nodeName: n.nodeName,
        });
      }
    } else if (k3sSrc) {
      const conn = k3sSrc.connected ?? (k3sSrc.events > 0 || k3sSrc.objects > 0);
      leaves.push({
        key: "src:k3s",
        provider: "k3s",
        shortCode: "K3",
        label: k3sSrc.label,
        metricLine: conn
          ? formatLeafMetric(k3sSrc.events, k3sSrc.objects, k3sSrc.avgLatencyMs, k3sSrc.errors, k3sSrc.warnings, 0, false, k3sSrc.events === 0)
          : "Not connected",
        status: k3sSrc.status,
        connected: conn,
        behindHaproxy: true,
        events: k3sSrc.events,
        targetView: k3sSrc.targetView,
        targetSection: k3sSrc.targetSection,
      });
    }

    // 3. NPM nodes (Direct DNAT from OPNsense)
    const npmLive = liveNodes.filter(n => n.provider === "npm");
    const npmSrc = sourceById.get("npm");
    if (npmLive.length > 0) {
      for (const n of npmLive) {
        leaves.push({
          key: `node:${n.id}`,
          provider: "npm",
          shortCode: "NP",
          label: n.nodeName,
          metricLine: formatLeafMetric(n.events, n.routes, n.avgLatencyMs, n.errors, n.warnings, n.configErrors, n.offline),
          status: n.status,
          connected: !n.offline,
          behindHaproxy: false,
          events: n.events,
          targetView: operate ? "ingress-fleet" : "operations",
          targetSection: "npm",
          nodeName: n.nodeName,
        });
      }
    } else if (npmSrc) {
      const conn = npmSrc.connected ?? (npmSrc.events > 0 || npmSrc.objects > 0);
      leaves.push({
        key: "src:npm",
        provider: "npm",
        shortCode: "NP",
        label: npmSrc.label,
        metricLine: conn
          ? formatLeafMetric(npmSrc.events, npmSrc.objects, npmSrc.avgLatencyMs, npmSrc.errors, npmSrc.warnings, 0, false, npmSrc.events === 0)
          : "Not connected",
        status: npmSrc.status,
        connected: conn,
        behindHaproxy: false,
        events: npmSrc.events,
        targetView: npmSrc.targetView,
        targetSection: npmSrc.targetSection,
      });
    }

    // 4. Other Sources (Direct from OPNsense)
    const otherSrc = sourceById.get("other");
    if (otherSrc) {
      const conn = otherSrc.connected ?? otherSrc.objects > 0;
      leaves.push({
        key: "src:other",
        provider: "other",
        shortCode: "OT",
        label: otherSrc.label,
        metricLine: conn ? `${otherSrc.objects} objects${otherSrc.errors > 0 ? ` · ${otherSrc.errors} warn` : ""}` : "Not connected",
        status: otherSrc.status,
        connected: conn,
        behindHaproxy: false,
        events: 0,
        targetView: otherSrc.targetView,
        targetSection: otherSrc.targetSection,
      });
    }

    // 4-tier horizontal geometry (viewBox width 1160)
    const topPad = 48;
    const bottomPad = 24;
    const leafHeight = 60;
    const leafGap = 14;
    const leafCount = Math.max(1, leaves.length);
    const leafTotalH = leafCount * leafHeight + (leafCount - 1) * leafGap;
    const svgH = Math.max(430, topPad + leafTotalH + bottomPad);
    const contentH = svgH - topPad - bottomPad;
    const internetCenterY = topPad + contentH / 2;

    const fwCount = Math.max(1, firewalls.length);
    const fwHeight = fwCount === 1 ? 104 : fwCount === 2 ? 84 : 68;
    const fwGap = 16;
    const fwTotalH = fwCount * fwHeight + (fwCount - 1) * fwGap;
    const fwStartY = topPad + (contentH - fwTotalH) / 2;
    const fwPositions = firewalls.map((fw, idx) => {
      const y = fwStartY + idx * (fwHeight + fwGap);
      return { fw, x: 286, y, w: 204, h: fwHeight, cy: y + fwHeight / 2 };
    });

    const leafStartY = topPad + (contentH - leafTotalH) / 2;
    const leafPositions = leaves.map((leaf, idx) => {
      const y = leafStartY + idx * (leafHeight + leafGap);
      return { leaf, x: 874, y, w: 262, h: leafHeight, cy: y + leafHeight / 2 };
    });

    // Position HAProxy / LB card vertically centered across its downstream leaves (Traefik + K3s)
    const lbLeaves = leafPositions.filter(p => p.leaf.behindHaproxy);
    const lbCenterY = lbLeaves.length > 0
      ? (lbLeaves[0].cy + lbLeaves[lbLeaves.length - 1].cy) / 2
      : internetCenterY - 60;
    const lbW = 204;
    const lbH = 92;
    const lbPos = {
      src: haproxySrc,
      x: 580,
      y: Math.max(topPad, Math.min(svgH - bottomPad - lbH, lbCenterY - lbH / 2)),
      w: lbW,
      h: lbH,
      cy: Math.max(topPad + lbH / 2, Math.min(svgH - bottomPad - lbH / 2, lbCenterY)),
    };

    return { svgH, internetCenterY, fwPositions, lbPos, leafPositions };
  }, [flow.value, operate]);

  function openLeaf(leaf: LeafCard) {
    if (leaf.targetView === "ingress-fleet") {
      navigate("ingress-fleet", leaf.targetSection ? { provider: leaf.targetSection } : {});
    } else if (leaf.targetView === "traffic-trace") {
      navigate("traffic-trace");
    } else if (leaf.targetView === "firewall") {
      navigate("firewall", leaf.targetSection ? { kind: leaf.targetSection } : {});
    } else if (leaf.targetView === "noc-containers") {
      navigate("noc-containers", { section: leaf.targetSection || "ingress" });
    } else if (leaf.targetView === "operations") {
      navigate("operations", { tab: leaf.targetSection || "Service health" });
    } else {
      navigate("service-dependency-map", site ? { site } : {});
    }
  }

  function openFirewall() {
    if (operate) navigate("firewall", { hours: String(hours) });
    else navigate("noc-network", { section: "topology" });
  }

  function openHaproxy() {
    if (operate) navigate("firewall", { kind: "HAProxy" });
    else navigate("service-dependency-map", site ? { site } : {});
  }

  const inboundPublicIps = flow.value?.internet.inboundPublicIps ?? [];
  const wanGateways = flow.value?.internet.wanGateways ?? [];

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
          {(inboundPublicIps.length > 0 || wanGateways.length > 0) && (
            <div className="wan-entry-strip" aria-label="OPNsense inbound WAN public IPs and gateways">
              <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: ".3rem" }}>
                <Globe size={13} aria-hidden="true" /> WAN Entry (OPNsense):
              </span>
              {inboundPublicIps.map(w => (
                <button
                  key={w.ip}
                  type="button"
                  className="wan-ip-pill"
                  onClick={() => navigate("firewall", { destinationIp: w.ip, hours: String(hours) })}
                  title={`${w.passed.toLocaleString()} passed · ${w.blocked.toLocaleString()} blocked`}
                >
                  <IpWithFlag ip={w.ip} country={w.country} />
                  <span className="muted">{formatCompact(w.events)}</span>
                </button>
              ))}
              {wanGateways.map(g => (
                <Pill key={g.name} tone={g.status === "Degraded" ? "gatewaydown" : g.status === "Warning" ? "gatewayalarm" : "gatewayup"}>
                  GW {g.name}{g.targetIp ? ` (${g.targetIp})` : ""}
                </Pill>
              ))}
            </div>
          )}

          <div className="noc-flow-canvas">
            <svg
              role="img"
              aria-label="Animated 4-tier ingress traffic flow from Internet through OPNsense Firewall and HAProxy LB to Traefik nodes, K3s Ingress, NPM, and Other Sources"
              viewBox={`0 0 1160 ${layout.svgH}`}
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

              <rect x="0" y="0" width="1160" height={layout.svgH} rx="14" fill="url(#noc-flow-grid)" />

              {/* 4-tier stage labels */}
              <text x="114" y="26" textAnchor="middle" className="noc-flow-stage">INTERNET / WAN</text>
              <text x="388" y="26" textAnchor="middle" className="noc-flow-stage">FIREWALL &amp; GATEWAY</text>
              <text x="682" y="26" textAnchor="middle" className="noc-flow-stage">LOAD BALANCER</text>
              <text x="1005" y="26" textAnchor="middle" className="noc-flow-stage">INGRESS NODES &amp; SOURCES</text>

              {/* Tier 1 -> Tier 2: Internet -> Firewall(s) */}
              {layout.fwPositions.map(({ fw, x, cy }, idx) => {
                const pathId = `inet-fw-${idx}`;
                const d = bezierPath(206, layout.internetCenterY, x, cy);
                const active = fw.events > 0 || flow.value!.internet.totalEvents > 0;
                const color = toneColor(fw.status, "#38bdf8", active);
                const dimmed = hoveredId !== null && hoveredId !== "internet" && hoveredId !== fw.id && hoveredId !== "haproxy" && !layout.leafPositions.some(s => s.leaf.key === hoveredId);
                const dur = active ? `${Math.max(1.6, 2.8 - Math.min(1.0, fw.events / 500)).toFixed(2)}s` : "4.5s";
                return (
                  <g key={pathId} className="noc-flow-edge" data-dimmed={dimmed}>
                    <path d={d} fill="none" stroke={color} strokeOpacity="0.2" strokeWidth="5" />
                    <path
                      id={pathId}
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeOpacity={active ? "0.9" : "0.35"}
                      strokeWidth={active ? "2.4" : "1.6"}
                      strokeDasharray="7 9"
                      className="noc-flow-stream"
                    />
                    {!paused && active && (
                      <>
                        <circle r="4" fill={color} filter="url(#noc-flow-glow)">
                          <animateMotion dur={dur} repeatCount="indefinite" path={d} />
                        </circle>
                        <circle r="2.8" fill="#e0f2fe" opacity="0.85">
                          <animateMotion dur={dur} begin={`-${(Number.parseFloat(dur) / 2).toFixed(2)}s`} repeatCount="indefinite" path={d} />
                        </circle>
                      </>
                    )}
                  </g>
                );
              })}

              {/* Tier 2 -> Tier 3: Firewall -> HAProxy / LB */}
              {layout.fwPositions.map(({ fw, x, w, cy }, idx) => {
                const lb = layout.lbPos;
                const d = bezierPath(x + w, cy, lb.x, lb.cy);
                const lbConnected = lb.src.connected ?? (lb.src.events > 0 || lb.src.objects > 0 || layout.leafPositions.some(l => l.leaf.behindHaproxy && l.leaf.connected));
                const color = toneColor(lb.src.status, PROVIDER_ACCENT.haproxy, lbConnected);
                const isHighlighted = hoveredId === "haproxy" || hoveredId === fw.id || hoveredId === "internet" || layout.leafPositions.some(l => l.leaf.behindHaproxy && l.leaf.key === hoveredId);
                const dimmed = hoveredId !== null && !isHighlighted;
                return (
                  <g key={`fw-lb-${idx}`} className="noc-flow-edge" data-dimmed={dimmed}>
                    <path d={d} fill="none" stroke={color} strokeOpacity={isHighlighted ? "0.32" : "0.16"} strokeWidth={isHighlighted ? "6" : "4.5"} />
                    <path d={d} fill="none" stroke={color} strokeOpacity={lbConnected ? "0.9" : "0.3"} strokeWidth={lbConnected ? "2.3" : "1.5"} strokeDasharray="6 9" className="noc-flow-stream" />
                    {!paused && lbConnected && (
                      <>
                        <circle r="3.8" fill={color} filter="url(#noc-flow-glow)">
                          <animateMotion dur="2.1s" repeatCount="indefinite" path={d} />
                        </circle>
                        <circle r="2.4" fill="#ffffff" opacity="0.85">
                          <animateMotion dur="2.1s" begin="-1.05s" repeatCount="indefinite" path={d} />
                        </circle>
                      </>
                    )}
                  </g>
                );
              })}

              {/* Tier 3 -> Tier 4 (HAProxy -> Traefik/K3s) AND Direct Tier 2 -> Tier 4 (OPNsense -> NPM/Other) */}
              {layout.leafPositions.map(({ leaf, x, cy }, sIdx) => {
                const anchorFw = layout.fwPositions[sIdx % layout.fwPositions.length];
                const lb = layout.lbPos;
                const startX = leaf.behindHaproxy ? lb.x + lb.w : anchorFw.x + anchorFw.w;
                const startY = leaf.behindHaproxy ? lb.cy : anchorFw.cy + 14;
                const d = leaf.behindHaproxy
                  ? bezierPath(startX, startY, x, cy)
                  : `M ${startX} ${startY} C ${startX + 120} ${Math.max(startY + 60, cy)}, ${x - 140} ${cy}, ${x} ${cy}`;
                const accent = leaf.connected ? (PROVIDER_ACCENT[leaf.provider] || "#2dd4bf") : MUTED_GREY;
                const color = toneColor(leaf.status, accent, leaf.connected);
                const active = leaf.connected && (leaf.events > 0 || leaf.status !== "Idle");
                const isHighlighted = hoveredId === leaf.key || hoveredId === anchorFw.fw.id || hoveredId === "internet" || (leaf.behindHaproxy && hoveredId === "haproxy");
                const dimmed = hoveredId !== null && !isHighlighted;
                const dur = active ? `${(2.0 + (sIdx % 3) * 0.3).toFixed(2)}s` : "4.8s";
                return (
                  <g key={`edge-${leaf.key}`} className="noc-flow-edge" data-dimmed={dimmed}>
                    <path d={d} fill="none" stroke={color} strokeOpacity={isHighlighted ? "0.32" : active ? "0.16" : "0.08"} strokeWidth={isHighlighted ? "5.5" : "4"} />
                    <path
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeOpacity={active || isHighlighted ? "0.9" : "0.28"}
                      strokeWidth={active || isHighlighted ? "2.1" : "1.3"}
                      strokeDasharray={leaf.connected ? "6 9" : "3 7"}
                      className={leaf.connected ? "noc-flow-stream" : undefined}
                    />
                    {!paused && leaf.connected && (
                      <>
                        <circle r={active ? 3.6 : 2.5} fill={color} filter="url(#noc-flow-glow)">
                          <animateMotion dur={dur} begin={`-${(sIdx * 0.35).toFixed(2)}s`} repeatCount="indefinite" path={d} />
                        </circle>
                        {leaf.events > 0 && (
                          <circle r="2.2" fill="#ffffff" opacity="0.85">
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
                transform={`translate(22, ${layout.internetCenterY - 64})`}
                onMouseEnter={() => setHoveredId("internet")}
                onMouseLeave={() => setHoveredId(null)}
                onClick={() => navigate("alerts", { status: "Active" })}
                onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); navigate("alerts", { status: "Active" }); } }}
              >
                <rect width="184" height="128" rx="14" className="noc-flow-card" stroke="url(#noc-flow-inet-grad)" strokeWidth="1.6" />
                <circle cx="34" cy="34" r="15" fill="#38bdf8" fillOpacity="0.16" stroke="#38bdf8" strokeWidth="1.4" />
                <circle cx="34" cy="34" r="7.5" fill="none" stroke="#38bdf8" strokeWidth="1.2" />
                <line x1="26.5" y1="34" x2="41.5" y2="34" stroke="#38bdf8" strokeWidth="1.1" />
                <ellipse cx="34" cy="34" rx="3.8" ry="7.5" fill="none" stroke="#38bdf8" strokeWidth="1.1" />
                <text x="56" y="32" className="noc-flow-title">Internet</text>
                <text x="56" y="47" className="noc-flow-sub">External Ingress</text>
                <circle cx="166" cy="22" r="4.8" fill={toneColor(flow.value.internet.status, "#2dd4bf", true)} filter="url(#noc-flow-glow)" className={flow.value.internet.status === "Degraded" ? "noc-flow-beacon" : undefined} />
                <text x="16" y="79" className="noc-flow-metric">
                  {operate
                    ? flow.value.coverage?.firewallScope === "unavailable"
                      ? "Site FW N/A"
                      : `${formatCompact(flow.value.internet.totalEvents)} fw obs`
                    : `${flow.value.totals.services} services`}
                </text>
                <text x="16" y="97" className="noc-flow-sub">
                  {operate
                    ? `${formatCompact(flow.value.internet.blockedEvents)} block · ${flow.value.internet.activeAlerts} alerts`
                    : `${flow.value.internet.activeAlerts} active alerts`}
                </text>
                {inboundPublicIps.length > 0 && (
                  <text x="16" y="114" className="noc-flow-sub">
                    WAN: {inboundPublicIps[0].ip}{inboundPublicIps.length > 1 ? ` +${inboundPublicIps.length - 1}` : ""}
                  </text>
                )}
              </g>

              {/* Stage 2 Nodes: Firewall / Gateway */}
              {layout.fwPositions.map(({ fw, x, y, w, h }) => {
                const active = fw.events > 0 || fw.status !== "Idle";
                const color = toneColor(fw.status, "#2dd4bf", active);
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
                    <text x="50" y={h / 2 - 9} className="noc-flow-title">{fw.name.slice(0, 18)}</text>
                    <text x="50" y={h / 2 + 7} className="noc-flow-sub">{fw.kind}</text>
                    <text x="50" y={h / 2 + 23} className="noc-flow-sub">{fwMetric}</text>
                    <circle cx={w - 16} cy="18" r="4.5" fill={color} filter="url(#noc-flow-glow)" />
                  </g>
                );
              })}

              {/* Stage 3 Node: HAProxy / LB */}
              {(() => {
                const { src, x, y, w, h } = layout.lbPos;
                const lbConnected = src.connected ?? (src.events > 0 || src.objects > 0 || layout.leafPositions.some(l => l.leaf.behindHaproxy && l.leaf.connected));
                const accent = lbConnected ? PROVIDER_ACCENT.haproxy : MUTED_GREY;
                const color = toneColor(src.status, accent, lbConnected);
                const lbMetric = src.scope === "unavailable"
                  ? "Unassigned to site"
                  : src.events > 0
                    ? `${formatCompact(src.events)} req${src.errors > 0 ? ` · ${src.errors} 5xx` : src.warnings > 0 ? ` · ${src.warnings} 4xx` : ""}`
                    : lbConnected ? "Proxy / SNI passthrough" : "Not connected";
                return (
                  <g
                    role="button"
                    tabIndex={0}
                    aria-label={`${src.label}: ${lbMetric}`}
                    className="noc-flow-node"
                    transform={`translate(${x}, ${y})`}
                    onMouseEnter={() => setHoveredId("haproxy")}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={openHaproxy}
                    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openHaproxy(); } }}
                  >
                    <rect width={w} height={h} rx="14" className="noc-flow-card" stroke={color} strokeOpacity={hoveredId === "haproxy" ? "1" : lbConnected ? "0.65" : "0.35"} strokeWidth={hoveredId === "haproxy" ? "2" : "1.5"} />
                    <rect x="0" y="12" width="4" height={h - 24} rx="2" fill={color} />
                    <rect x="14" y={h / 2 - 16} width="32" height="32" rx="8" fill={accent} fillOpacity="0.16" stroke={accent} strokeOpacity="0.6" />
                    <text x="30" y={h / 2 + 4} textAnchor="middle" fill={accent} fontSize="11" fontWeight="700">{PROVIDER_SHORT.haproxy}</text>
                    <text x="56" y={h / 2 - 9} className="noc-flow-title">{src.label}</text>
                    <text x="56" y={h / 2 + 7} className="noc-flow-sub">{lbMetric}</text>
                    <text x="56" y={h / 2 + 23} className="noc-flow-sub">{src.objects > 0 ? `${src.objects} bindings` : "OPNsense LB tier"}</text>
                    <circle cx={w - 15} cy="18" r="4.5" fill={color} filter={lbConnected ? "url(#noc-flow-glow)" : undefined} className={src.status === "Degraded" ? "noc-flow-beacon" : undefined} />
                  </g>
                );
              })()}

              {/* Stage 4 Nodes: Live Per-Node Ingress (traefik-1, traefik-2, K3s, npm-prod, Other) */}
              {layout.leafPositions.map(({ leaf, x, y, w, h }) => {
                const accent = leaf.connected ? (PROVIDER_ACCENT[leaf.provider] || "#2dd4bf") : MUTED_GREY;
                const color = toneColor(leaf.status, accent, leaf.connected);
                return (
                  <g
                    key={leaf.key}
                    role="button"
                    tabIndex={0}
                    aria-label={`${leaf.label}: ${leaf.metricLine}`}
                    className="noc-flow-node"
                    transform={`translate(${x}, ${y})`}
                    opacity={leaf.connected ? 1 : 0.68}
                    onMouseEnter={() => setHoveredId(leaf.key)}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={() => openLeaf(leaf)}
                    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openLeaf(leaf); } }}
                  >
                    <rect width={w} height={h} rx="12" className="noc-flow-card" stroke={color} strokeOpacity={hoveredId === leaf.key ? "1" : leaf.connected ? "0.6" : "0.35"} strokeWidth={hoveredId === leaf.key ? "2" : "1.3"} />
                    <rect x="0" y="10" width="4" height={h - 20} rx="2" fill={color} />
                    <rect x="14" y="14" width="32" height="32" rx="8" fill={accent} fillOpacity={leaf.connected ? "0.16" : "0.1"} stroke={accent} strokeOpacity={leaf.connected ? "0.6" : "0.35"} />
                    <text x="30" y="34" textAnchor="middle" fill={accent} fontSize="11" fontWeight="700">{leaf.shortCode}</text>
                    <text x="56" y="25" className="noc-flow-title">{leaf.label.slice(0, 22)}</text>
                    <text x="56" y="42" className="noc-flow-sub">{leaf.metricLine.slice(0, 34)}</text>
                    <circle cx={w - 15} cy="18" r="4.5" fill={color} filter={leaf.connected ? "url(#noc-flow-glow)" : undefined} className={leaf.status === "Degraded" ? "noc-flow-beacon" : undefined} />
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
            <span className="muted">4-tier topology · Hover a lane to isolate · Click to drill down</span>
          </div>
        </div>
      )}
    </Panel>
  );
}
