import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, Search, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { chartSpec, charts, type ChartId } from "./chart-catalog";
import { type WidgetId, widgetGroups, widgetTitles } from "./dashboard-layout";

export type PreviewKind =
  | "kpi"
  | "map"
  | "flow"
  | "timeline"
  | "usage"
  | "bar"
  | "line"
  | "pie"
  | "area"
  | "neural"
  | "radar"
  | "gauge"
  | "treemap"
  | "heatmap"
  | "table";

const WIDGET_META: Partial<Record<WidgetId, { description: string; preview: PreviewKind; accent?: string }>> = {
  "graph-timeline": { description: "Chronological feed of recent alerts & incidents with severity markers.", preview: "timeline", accent: "#38bdf8" },
  "graph-usage-timeline": { description: "Multi-series CPU, RAM, Disk & Network Mbps utilization over time.", preview: "usage", accent: "#a855f7" },
  "graph-bar-sites": { description: "Grouped bar comparison of active alerts, problem & healthy assets per site.", preview: "bar", accent: "#10b981" },
  "graph-line-latency": { description: "Dual-axis hourly Avg/p95 latency (ms) and packet loss (%) trend.", preview: "line", accent: "#38bdf8" },
  "graph-pie-severity": { description: "Interactive donut/pie breakdown of Critical, High, Medium & Low alerts.", preview: "pie", accent: "#f43f5e" },
  "graph-area-traffic": { description: "Layered area chart of Passed, Blocked, Suricata & HAProxy traffic.", preview: "area", accent: "#10b981" },
  "graph-neural-topology": { description: "Animated 4-layer neural network diagram: Gateways → Services → Assets → Alerts.", preview: "neural", accent: "#38bdf8" },
  "graph-radar-posture": { description: "6-axis NOC/SOC operational posture radar scoring SLA, health & link quality.", preview: "radar", accent: "#38bdf8" },
  "graph-gauge-sla": { description: "Dual radial semi-circle gauges for fleet asset health & service SLA %.", preview: "gauge", accent: "#10b981" },
  "graph-treemap-sources": { description: "Proportional treemap highlighting top alert & traffic concentration sources.", preview: "treemap", accent: "#6366f1" },

  map: { description: "Interactive WorldMap with live Thailand flight arcs across all sources.", preview: "map", accent: "#38bdf8" },
  "map-wazuh": { description: "Dedicated WorldMap showing Wazuh SIEM alert origin countries.", preview: "map", accent: "#a855f7" },
  "map-opnsense": { description: "Dedicated OPNsense firewall map with top ports & destination host cards.", preview: "map", accent: "#f59e0b" },
  "map-haproxy": { description: "Dedicated HAProxy ingress traffic origin WorldMap.", preview: "map", accent: "#0ea5e9" },
  "map-suricata": { description: "Dedicated Suricata IDS threat origin WorldMap.", preview: "map", accent: "#f43f5e" },
  "map-sign-ins": { description: "Dedicated authentication sign-in origin WorldMap (Admin).", preview: "map", accent: "#10b981" },
  "map-other": { description: "Dedicated WorldMap for non-Wazuh / custom telemetry sources.", preview: "map", accent: "#6366f1" },

  "ingress-flow": { description: "Animated Internet → Firewall → Traefik/NPM/K3s live traffic topology.", preview: "flow", accent: "#38bdf8" },
  incidents: { description: "KPI counter of currently open incidents.", preview: "kpi", accent: "#f43f5e" },
  "active-alerts": { description: "KPI counter of active infrastructure & security alerts.", preview: "kpi", accent: "#f59e0b" },
  assets: { description: "KPI counter of total monitored infrastructure assets.", preview: "kpi", accent: "#38bdf8" },
  availability: { description: "KPI percentage of fleet availability.", preview: "kpi", accent: "#10b981" },
  "security-alerts": { description: "KPI counter of active SOC security alerts.", preview: "kpi", accent: "#a855f7" },
  trend: { description: "Hourly bar trend of alert deliveries in the active time range.", preview: "bar", accent: "#38bdf8" },
  severity: { description: "Active alert counts segmented by severity bars.", preview: "bar", accent: "#f43f5e" },
  health: { description: "Asset health breakdown (Healthy, Problem, Unknown, Stale).", preview: "kpi", accent: "#10b981" },
  "affected-assets": { description: "Top assets ranked by active alert count.", preview: "table", accent: "#f59e0b" },
  "recent-incidents": { description: "Latest opened incidents with quick drill-down links.", preview: "timeline", accent: "#f43f5e" },
  integrations: { description: "Live ingestion freshness status of connected telemetry sources.", preview: "table", accent: "#10b981" },
  ai: { description: "Today's OpenRouter AI call volume and estimated spend.", preview: "kpi", accent: "#a855f7" },
  firewall: { description: "OPNsense top blocked sources and recent firewall events.", preview: "table", accent: "#f59e0b" },
  haproxy: { description: "HAProxy frontend/backend traffic & live HTTP request inspector.", preview: "table", accent: "#38bdf8" },
  "firewall-ports": { description: "Ranked table of top blocked destination ports on OPNsense.", preview: "bar", accent: "#f59e0b" },
  "ids-signatures": { description: "Most triggered Suricata IDS signatures.", preview: "table", accent: "#f43f5e" },
  "proxy-errors": { description: "HAProxy 5xx/4xx errors grouped by backend.", preview: "bar", accent: "#f43f5e" },
  "proxy-latency": { description: "HAProxy p95 backend latency rankings.", preview: "line", accent: "#38bdf8" },
  "wazuh-rules": { description: "Top triggering Wazuh SIEM rule IDs.", preview: "table", accent: "#a855f7" },
  "zabbix-sites": { description: "Active Zabbix problems grouped by monitored site.", preview: "bar", accent: "#10b981" },
  "incident-queue": { description: "Open incidents grouped by triage status.", preview: "pie", accent: "#f59e0b" },
  "sign-in-outcomes": { description: "Authentication success, failure & denied breakdown.", preview: "bar", accent: "#10b981" },
  "kosmos-host-health": { description: "Combined CPU, RAM, Disk, Network RX/TX Mbps & PostgreSQL status of the VM running KOSMOS.", preview: "usage", accent: "#38bdf8" },
  "iso27001-readiness": { description: "Live ISO/IEC 27001:2022 Annex A compliance score and control readiness across 8 domains.", preview: "gauge", accent: "#10b981" },
  "host-cpu": { description: "Dedicated real-time CPU %, core count, 1/5/15m load averages & live sparkline.", preview: "area", accent: "#38bdf8" },
  "host-ram": { description: "Dedicated real-time RAM %, Used/Free GiB & live memory utilization sparkline.", preview: "area", accent: "#a855f7" },
  "host-disk": { description: "Dedicated Host Disk usage %, free space & PostgreSQL storage breakdown.", preview: "gauge", accent: "#f59e0b" },
  "host-io": { description: "Real-time Disk Read/Write MB/s & IOPS sampled from Linux /proc/diskstats.", preview: "line", accent: "#22d3ee" },
  "host-network": { description: "Real-time Network RX/TX bandwidth (Mbps), peak throughput & cumulative traffic.", preview: "usage", accent: "#10b981" },
  "log-write-rate": { description: "Interactive log ingestion volume & rate across 1h, 2h, 4h, 8h, 12h, 24h, 7d, 14d & 30d.", preview: "bar", accent: "#38bdf8" },
  "disk-forecast": { description: "Predicts if disk will fill up, exhaustion risk %, days remaining & retention steady-state.", preview: "gauge", accent: "#f43f5e" },
  "firewall-peak-traffic": { description: "Interactive 1h / 2h / 4h / 6h / 8h / 10h / 12h / 24h chart highlighting peak firewall connection times.", preview: "bar", accent: "#f59e0b" },
  "ingress-traffic-rank": { description: "Ranked leaderboard of Top Domains, Ingress Nodes, Client IPs (with flags) & Backends.", preview: "table", accent: "#22d3ee" },
};

export function inferWidgetPreview(id: WidgetId): { description: string; preview: PreviewKind; accent: string } {
  const custom = WIDGET_META[id];
  if (custom) return { description: custom.description, preview: custom.preview, accent: custom.accent ?? "#38bdf8" };
  if (Object.hasOwn(charts, id)) {
    const spec = chartSpec(id as ChartId);
    const preview: PreviewKind =
      spec.display === "donut" ? "pie"
      : spec.display === "area" ? "area"
      : spec.display === "line" ? "line"
      : spec.display === "heatmap" ? "heatmap"
      : spec.display === "table" ? "table"
      : "bar";
    return {
      description: spec.description || `${spec.group} analytics chart (${spec.display}).`,
      preview,
      accent: spec.group === "SOC" ? "#a855f7" : spec.group === "OPNsense" ? "#f59e0b" : "#38bdf8",
    };
  }
  return { description: "Operational dashboard widget.", preview: "bar", accent: "#38bdf8" };
}

export function WidgetPreviewSvg({ kind, accent = "#38bdf8" }: { kind: PreviewKind; accent?: string }) {
  switch (kind) {
    case "map":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <ellipse cx="80" cy="44" rx="66" ry="34" fill="rgba(56,189,248,0.08)" stroke="rgba(148,163,184,0.28)" />
          <path d="M28 38 Q42 26 56 34 T76 32 Q95 28 118 38 T136 48 Q122 58 106 54 T76 58 Q50 62 34 52 Z" fill="rgba(148,163,184,0.24)" />
          <path d="M40 36 Q78 14 112 46" fill="none" stroke={accent} strokeWidth="1.8" />
          <path d="M56 54 Q88 28 112 46" fill="none" stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="3 2" />
          <path d="M128 34 Q120 34 112 46" fill="none" stroke="#38bdf8" strokeWidth="1.5" />
          <circle cx="40" cy="36" r="2.6" fill={accent} />
          <circle cx="56" cy="54" r="2.2" fill="#f59e0b" />
          <circle cx="112" cy="46" r="4.5" fill="rgba(45,212,191,0.3)" />
          <circle cx="112" cy="46" r="2.4" fill="#2dd4bf" />
        </svg>
      );
    case "flow":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <path d="M36 44 C52 44, 52 24, 68 24 M36 44 C52 44, 52 64, 68 64 M96 24 C112 24, 112 44, 126 44 M96 64 C112 64, 112 44, 126 44"
            fill="none" stroke={accent} strokeWidth="1.7" strokeDasharray="4 3" />
          <rect x="12" y="34" width="24" height="20" rx="5" fill="rgba(56,189,248,0.2)" stroke={accent} />
          <rect x="68" y="14" width="28" height="20" rx="5" fill="rgba(245,158,11,0.2)" stroke="#f59e0b" />
          <rect x="68" y="54" width="28" height="20" rx="5" fill="rgba(168,85,247,0.2)" stroke="#a855f7" />
          <rect x="126" y="34" width="24" height="20" rx="5" fill="rgba(16,185,129,0.2)" stroke="#10b981" />
        </svg>
      );
    case "timeline":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <line x1="26" y1="14" x2="26" y2="74" stroke="rgba(148,163,184,0.35)" strokeWidth="1.6" />
          {[
            { y: 20, c: "#f43f5e", w: 96 },
            { y: 44, c: "#f59e0b", w: 82 },
            { y: 68, c: accent, w: 104 },
          ].map((item, i) => (
            <g key={i}>
              <circle cx="26" cy={item.y} r="4" fill={item.c} />
              <rect x="38" y={item.y - 6} width={item.w} height="7" rx="3" fill="rgba(148,163,184,0.35)" />
              <rect x="38" y={item.y + 4} width={item.w * 0.55} height="4" rx="2" fill="rgba(148,163,184,0.18)" />
            </g>
          ))}
        </svg>
      );
    case "usage":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <line x1="16" y1="70" x2="146" y2="70" stroke="rgba(148,163,184,0.2)" />
          <line x1="16" y1="44" x2="146" y2="44" stroke="rgba(148,163,184,0.14)" />
          <polyline points="18,54 44,42 72,48 100,28 124,34 144,24" fill="none" stroke="#38bdf8" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <polyline points="18,62 44,58 72,50 100,46 124,42 144,44" fill="none" stroke="#a855f7" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <polyline points="18,66 44,64 72,62 100,60 124,57 144,56" fill="none" stroke="#f59e0b" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "bar":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          {[
            { x: 18, h: 36, c: accent },
            { x: 34, h: 52, c: "#10b981" },
            { x: 58, h: 44, c: "#f43f5e" },
            { x: 74, h: 28, c: "#f59e0b" },
            { x: 98, h: 58, c: accent },
            { x: 114, h: 34, c: "#10b981" },
            { x: 132, h: 46, c: "#a855f7" },
          ].map((b, idx) => (
            <rect key={idx} x={b.x} y={74 - b.h} width="12" height={b.h} rx="3" fill={b.c} fillOpacity="0.88" />
          ))}
        </svg>
      );
    case "line":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <line x1="16" y1="68" x2="146" y2="68" stroke="rgba(148,163,184,0.22)" />
          <polyline points="18,52 42,38 66,46 92,22 118,32 144,18" fill="none" stroke={accent} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          <polyline points="18,62 42,56 66,58 92,40 118,48 144,36" fill="none" stroke="#818cf8" strokeWidth="1.6" strokeDasharray="3 2" />
          <circle cx="92" cy="22" r="3.4" fill={accent} />
          <circle cx="144" cy="18" r="3.4" fill={accent} />
        </svg>
      );
    case "pie":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <circle cx="52" cy="44" r="24" fill="none" stroke="#f43f5e" strokeWidth="11" strokeDasharray="48 103" strokeDashoffset="0" />
          <circle cx="52" cy="44" r="24" fill="none" stroke="#f59e0b" strokeWidth="11" strokeDasharray="36 115" strokeDashoffset="-48" />
          <circle cx="52" cy="44" r="24" fill="none" stroke="#38bdf8" strokeWidth="11" strokeDasharray="42 109" strokeDashoffset="-84" />
          <circle cx="52" cy="44" r="24" fill="none" stroke="#10b981" strokeWidth="11" strokeDasharray="26 125" strokeDashoffset="-126" />
          <rect x="92" y="24" width="48" height="6" rx="3" fill="#f43f5e" fillOpacity="0.7" />
          <rect x="92" y="38" width="40" height="6" rx="3" fill="#f59e0b" fillOpacity="0.7" />
          <rect x="92" y="52" width="44" height="6" rx="3" fill="#38bdf8" fillOpacity="0.7" />
          <rect x="92" y="66" width="32" height="6" rx="3" fill="#10b981" fillOpacity="0.7" />
        </svg>
      );
    case "area":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <path d="M16 72 L16 46 L46 32 L78 40 L110 20 L144 28 L144 72 Z" fill="rgba(16,185,129,0.28)" />
          <polyline points="16,46 46,32 78,40 110,20 144,28" fill="none" stroke="#10b981" strokeWidth="2.2" />
          <path d="M16 72 L16 58 L46 50 L78 56 L110 42 L144 48 L144 72 Z" fill="rgba(245,158,11,0.32)" />
          <polyline points="16,58 46,50 78,56 110,42 144,48" fill="none" stroke="#f59e0b" strokeWidth="1.8" />
        </svg>
      );
    case "neural":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          {[24, 44, 64].map(y1 => [18, 44, 70].map(y2 => (
            <line key={`a-${y1}-${y2}`} x1="26" y1={y1} x2="64" y2={y2} stroke="rgba(56,189,248,0.35)" strokeWidth="1" />
          )))}
          {[18, 44, 70].map(y1 => [24, 44, 64].map(y2 => (
            <line key={`b-${y1}-${y2}`} x1="64" y1={y1} x2="102" y2={y2} stroke="rgba(168,85,247,0.35)" strokeWidth="1" />
          )))}
          {[24, 44, 64].map(y1 => [30, 58].map(y2 => (
            <line key={`c-${y1}-${y2}`} x1="102" y1={y1} x2="136" y2={y2} stroke="rgba(244,63,94,0.4)" strokeWidth="1" />
          )))}
          {[24, 44, 64].map(y => <circle key={`l0-${y}`} cx="26" cy={y} r="4.5" fill="#38bdf8" />)}
          {[18, 44, 70].map(y => <circle key={`l1-${y}`} cx="64" cy={y} r="4.5" fill="#a855f7" />)}
          {[24, 44, 64].map(y => <circle key={`l2-${y}`} cx="102" cy={y} r="4.5" fill="#10b981" />)}
          {[30, 58].map(y => <circle key={`l3-${y}`} cx="136" cy={y} r="4.5" fill="#f43f5e" />)}
        </svg>
      );
    case "radar":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <polygon points="80,14 108,30 108,60 80,76 52,60 52,30" fill="none" stroke="rgba(148,163,184,0.28)" />
          <polygon points="80,28 96,37 96,53 80,62 64,53 64,37" fill="none" stroke="rgba(148,163,184,0.22)" />
          <polygon points="80,18 104,34 98,58 80,68 58,54 62,32" fill="rgba(56,189,248,0.28)" stroke="#38bdf8" strokeWidth="1.8" />
        </svg>
      );
    case "gauge":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <path d="M22 64 A26 26 0 0 1 74 64" fill="none" stroke="rgba(148,163,184,0.24)" strokeWidth="8" strokeLinecap="round" />
          <path d="M22 64 A26 26 0 0 1 68 48" fill="none" stroke="#10b981" strokeWidth="8" strokeLinecap="round" />
          <path d="M88 64 A26 26 0 0 1 140 64" fill="none" stroke="rgba(148,163,184,0.24)" strokeWidth="8" strokeLinecap="round" />
          <path d="M88 64 A26 26 0 0 1 136 52" fill="none" stroke="#38bdf8" strokeWidth="8" strokeLinecap="round" />
        </svg>
      );
    case "treemap":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <rect x="12" y="12" width="66" height="64" rx="4" fill="#0ea5e9" fillOpacity="0.8" />
          <rect x="82" y="12" width="66" height="34" rx="4" fill="#6366f1" fillOpacity="0.8" />
          <rect x="82" y="50" width="36" height="26" rx="4" fill="#14b8a6" fillOpacity="0.8" />
          <rect x="122" y="50" width="26" height="26" rx="4" fill="#f59e0b" fillOpacity="0.8" />
        </svg>
      );
    case "heatmap":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          {Array.from({ length: 4 }, (_, r) =>
            Array.from({ length: 8 }, (_, c) => {
              const opacity = 0.15 + (((r * 5 + c * 3) % 7) / 7) * 0.78;
              return <rect key={`${r}-${c}`} x={14 + c * 17} y={14 + r * 16} width="13" height="12" rx="2" fill={accent} fillOpacity={opacity} />;
            }),
          )}
        </svg>
      );
    case "kpi":
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <rect x="18" y="18" width="56" height="7" rx="3" fill="rgba(148,163,184,0.38)" />
          <rect x="18" y="34" width="76" height="18" rx="4" fill={accent} fillOpacity="0.85" />
          <polyline points="18,72 44,64 72,68 102,56 142,60" fill="none" stroke={accent} strokeWidth="2" strokeOpacity="0.7" />
        </svg>
      );
    case "table":
    default:
      return (
        <svg viewBox="0 0 160 88" className="wpm-thumb-svg" aria-hidden="true">
          <rect width="160" height="88" rx="6" fill="var(--wpm-canvas-bg)" />
          <rect x="14" y="14" width="132" height="10" rx="3" fill="rgba(148,163,184,0.25)" />
          {[32, 48, 64].map((y, idx) => (
            <g key={y}>
              <rect x="14" y={y} width={68 - idx * 8} height="8" rx="2.5" fill="rgba(148,163,184,0.34)" />
              <rect x="108" y={y} width="38" height="8" rx="2.5" fill={accent} fillOpacity={0.75 - idx * 0.15} />
            </g>
          ))}
        </svg>
      );
  }
}

export function WidgetPickerModal({
  open,
  onClose,
  onAdd,
  canAdd,
  placedIds,
  disabled,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (id: WidgetId) => void;
  canAdd: (id: WidgetId) => boolean;
  placedIds: Set<WidgetId>;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("All");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const frame = window.requestAnimationFrame(() => searchRef.current?.focus());
    return () => {
      window.removeEventListener("keydown", onKey);
      window.cancelAnimationFrame(frame);
    };
  }, [open, onClose]);

  const catalog = useMemo(() => {
    const entries: { id: WidgetId; group: string; title: string; description: string; preview: PreviewKind; accent: string; placed: boolean }[] = [];
    for (const [group, ids] of Object.entries(widgetGroups)) {
      for (const id of ids) {
        if (!canAdd(id)) continue;
        const meta = inferWidgetPreview(id);
        entries.push({
          id,
          group,
          title: widgetTitles[id],
          description: meta.description,
          preview: meta.preview,
          accent: meta.accent,
          placed: placedIds.has(id),
        });
      }
    }
    return entries;
  }, [canAdd, placedIds]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of catalog) {
      counts.set(item.group, (counts.get(item.group) ?? 0) + 1);
    }
    return [
      { name: "All", count: catalog.length },
      ...Object.keys(widgetGroups)
        .filter(group => (counts.get(group) ?? 0) > 0)
        .map(name => ({ name, count: counts.get(name) ?? 0 })),
    ];
  }, [catalog]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return catalog.filter(item => {
      if (category !== "All" && item.group !== category) return false;
      if (!needle) return true;
      return (
        item.title.toLowerCase().includes(needle) ||
        item.description.toLowerCase().includes(needle) ||
        item.group.toLowerCase().includes(needle) ||
        item.id.toLowerCase().includes(needle)
      );
    });
  }, [catalog, category, query]);

  if (!open) return null;

  return (
    <div
      className="wpm-backdrop"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="wpm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wpm-dialog-title"
      >
        <div className="wpm-header">
          <div>
            <h2 id="wpm-dialog-title"><Sparkles size={18} /> Add dashboard widget</h2>
            <p className="muted">Browse visual previews by category and click any widget to place it onto your board.</p>
          </div>
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Close widget picker" onClick={onClose}>
            <X size={16} />
          </Button>
        </div>

        <div className="wpm-controls">
          <label className="wpm-search">
            <Search size={15} aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              placeholder="Search widgets (e.g. neural, pie, timeline, opnsense, latency)…"
              aria-label="Search widgets"
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
          </label>
          <div className="wpm-tabs" role="tablist" aria-label="Widget categories">
            {categories.map(tab => (
              <button
                key={tab.name}
                type="button"
                role="tab"
                aria-selected={category === tab.name}
                className={category === tab.name ? "wpm-tab is-active" : "wpm-tab"}
                onClick={() => setCategory(tab.name)}
              >
                <span>{tab.name}</span>
                <small>{tab.count}</small>
              </button>
            ))}
          </div>
        </div>

        <div className="wpm-grid" aria-label="Available widgets">
          {filtered.length === 0 ? (
            <div className="wpm-empty">No widgets match “{query}”. Try clearing your search or switching category.</div>
          ) : (
            filtered.map(item => (
              <div
                key={item.id}
                className={item.placed ? "wpm-card is-placed" : "wpm-card"}
                data-widget-id={item.id}
              >
                <div className="wpm-thumb">
                  <WidgetPreviewSvg kind={item.preview} accent={item.accent} />
                  <span className="wpm-group-pill">{item.group}</span>
                </div>
                <div className="wpm-card-body">
                  <strong>{item.title}</strong>
                  <p>{item.description}</p>
                </div>
                <div className="wpm-card-foot">
                  {item.placed ? (
                    <span className="wpm-placed-badge"><Check size={13} /> On dashboard</span>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      disabled={disabled}
                      aria-label={`Add ${item.title}`}
                      onClick={() => onAdd(item.id)}
                    >
                      <Plus size={14} /> Add widget
                    </Button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="wpm-footer">
          <span className="muted">
            {catalog.filter(c => !c.placed).length} available · {catalog.filter(c => c.placed).length} on dashboard
          </span>
          <Button type="button" variant="outline" onClick={onClose}>Done</Button>
        </div>
      </div>
    </div>
  );
}
