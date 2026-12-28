import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { date, levels, request } from "./api";
import {
  type GraphWidgetId,
  buildDonutSlices,
  buildGaugeArcPath,
  buildRadarGeometry,
  buildTreemapRects,
} from "./dashboard-graphs-model";
import { widgetTitles } from "./dashboard-layout";
import { Panel, Pill, State } from "./shared";

type TimelineItem = {
  id: string;
  at: string;
  kind: "alert" | "incident";
  severity: number;
  title: string;
  subtitle: string;
  status: string;
};

type UsageBucket = {
  bucket: string;
  cpu: number | null;
  ram: number | null;
  disk: number | null;
  networkMbps: number | null;
};

type SiteBar = {
  site: string;
  activeAlerts: number;
  problemAssets: number;
  healthyAssets: number;
  totalAssets: number;
};

type LatencyBucket = {
  bucket: string;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  packetLossPct: number | null;
};

type SeveritySlice = { severity: number; count: number };

type TrafficBucket = {
  bucket: string;
  passed: number;
  blocked: number;
  suricata: number;
  haproxy: number;
};

type NeuralNode = {
  id: string;
  layer: number;
  label: string;
  sublabel: string;
  status: "healthy" | "warn" | "problem";
  weight: number;
};

type NeuralEdge = {
  from: string;
  to: string;
  tone: "active" | "warn" | "critical";
  strength: number;
};

type GraphsSummary = {
  hours: number;
  generatedAt: string;
  operate: boolean;
  timeline: TimelineItem[];
  usageTimeline: UsageBucket[];
  siteBars: SiteBar[];
  latencyTrend: LatencyBucket[];
  severityPie: SeveritySlice[];
  areaTraffic: TrafficBucket[];
  neuralTopology: {
    layers: string[];
    nodes: NeuralNode[];
    edges: NeuralEdge[];
  };
  postureRadar: { label: string; score: number }[];
  slaGauge: {
    assetHealthPct: number;
    serviceSlaPct: number;
    healthyAssets: number;
    totalAssets: number;
    enabledProbes: number;
    upProbes: number;
    activeCriticalHigh: number;
  };
  treemap: { id: string; label: string; category: string; value: number }[];
};

type CacheEntry = {
  data?: GraphsSummary;
  error?: string;
  promise?: Promise<GraphsSummary>;
  fetchedAt: number;
};

const summaryCache = new Map<string, CacheEntry>();

function fetchGraphsSummary(hours: number, revision: number, force = false): Promise<GraphsSummary> {
  const key = `${hours}:${revision}`;
  const existing = summaryCache.get(key);
  if (!force && existing?.data && Date.now() - existing.fetchedAt < 15_000) {
    return Promise.resolve(existing.data);
  }
  if (!force && existing?.promise) {
    return existing.promise;
  }
  const promise = request<GraphsSummary>(`/overview/graphs/summary?hours=${hours}`)
    .then(data => {
      summaryCache.set(key, { data, fetchedAt: Date.now() });
      return data;
    })
    .catch(err => {
      const message = err instanceof Error ? err.message : "Could not load graph telemetry.";
      summaryCache.set(key, { error: message, fetchedAt: Date.now() });
      throw err;
    });
  summaryCache.set(key, { ...(existing ?? { fetchedAt: 0 }), promise });
  return promise;
}

function useGraphsSummary(hours: number, revision: number) {
  const [state, setState] = useState<{ data?: GraphsSummary; error?: string }>({});
  const load = useCallback((force = false) => {
    let active = true;
    void fetchGraphsSummary(hours, revision, force)
      .then(data => { if (active) setState({ data }); })
      .catch(err => {
        if (active) setState({ error: err instanceof Error ? err.message : "Could not load graph telemetry." });
      });
    return () => { active = false; };
  }, [hours, revision]);

  useEffect(() => load(false), [load]);
  const retry = useCallback(() => { load(true); }, [load]);
  return { ...state, retry };
}

const shortTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Bangkok",
  hour: "2-digit",
  minute: "2-digit",
});

const SEVERITY_COLORS: Record<number, string> = {
  4: "#f43f5e",
  3: "#f97316",
  2: "#eab308",
  1: "#38bdf8",
  0: "#64748b",
};

const TREEMAP_PALETTE = [
  "#0ea5e9", "#6366f1", "#14b8a6", "#f59e0b", "#ec4899",
  "#8b5cf6", "#10b981", "#f97316", "#06b6d4", "#84cc16",
];

function fmtBucket(iso: string) {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.valueOf()) ? iso : shortTime.format(parsed);
}

export function DashboardGraphWidget({ id, hours, revision }: { id: GraphWidgetId; hours: number; revision: number }) {
  const { data, error, retry } = useGraphsSummary(hours, revision);
  const title = widgetTitles[id];

  return (
    <Panel title={title} action={<span className="muted">Last {hours}h</span>}>
      {!data ? (
        <State error={error} retry={retry}>Loading graph telemetry…</State>
      ) : (
        <GraphBody id={id} data={data} />
      )}
    </Panel>
  );
}

function GraphBody({ id, data }: { id: GraphWidgetId; data: GraphsSummary }) {
  switch (id) {
    case "graph-timeline":
      return <EventTimelineGraph items={data.timeline} />;
    case "graph-usage-timeline":
      return <UsageTimelineGraph rows={data.usageTimeline} />;
    case "graph-bar-sites":
      return <SiteBarGraph rows={data.siteBars} />;
    case "graph-line-latency":
      return <LatencyLineGraph rows={data.latencyTrend} />;
    case "graph-pie-severity":
      return <SeverityPieGraph rows={data.severityPie} />;
    case "graph-area-traffic":
      return <TrafficAreaGraph rows={data.areaTraffic} />;
    case "graph-neural-topology":
      return <NeuralTopologyGraph topology={data.neuralTopology} />;
    case "graph-radar-posture":
      return <PostureRadarGraph axes={data.postureRadar} />;
    case "graph-gauge-sla":
      return <SlaGaugeGraph gauge={data.slaGauge} />;
    case "graph-treemap-sources":
      return <ConcentrationTreemapGraph items={data.treemap} />;
  }
}

function EventTimelineGraph({ items }: { items: TimelineItem[] }) {
  if (!items.length) return <State>No alerts or incidents recorded in this window.</State>;
  return (
    <ol className="dg-timeline" aria-label="Unified event timeline">
      {items.map(item => {
        const tone = item.severity >= 4 ? "critical" : item.severity >= 3 ? "high" : item.severity >= 2 ? "medium" : "info";
        return (
          <li key={item.id} className="dg-timeline-item" data-tone={tone}>
            <span className="dg-timeline-dot" aria-hidden="true" />
            <div className="dg-timeline-body">
              <div className="dg-timeline-head">
                <strong title={item.title}>{item.title}</strong>
                <time dateTime={item.at}>{date(item.at)}</time>
              </div>
              <div className="dg-timeline-meta">
                <Pill>{item.kind === "incident" ? "Incident" : levels[item.severity] ?? "Alert"}</Pill>
                <span className="muted">{item.subtitle}</span>
                <span className="dg-timeline-status">{item.status}</span>
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function UsageTimelineGraph({ rows }: { rows: UsageBucket[] }) {
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  if (!rows.length) return <State>No CPU, RAM, disk, or throughput samples in this window.</State>;

  const w = 520;
  const h = 190;
  const padL = 36;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const seriesDefs = [
    { key: "cpu" as const, label: "CPU %", color: "#38bdf8" },
    { key: "ram" as const, label: "RAM %", color: "#a855f7" },
    { key: "disk" as const, label: "Disk %", color: "#f59e0b" },
  ];

  const xOf = (idx: number) => padL + (rows.length === 1 ? plotW / 2 : (idx / (rows.length - 1)) * plotW);
  const yOf = (val: number) => padT + plotH - (Math.max(0, Math.min(100, val)) / 100) * plotH;
  const focus = rows[selectedIdx ?? rows.length - 1];

  function pathFor(key: "cpu" | "ram" | "disk") {
    let d = "";
    rows.forEach((row, idx) => {
      const val = row[key];
      if (val == null) return;
      d += `${d ? " L" : "M"} ${xOf(idx).toFixed(1)} ${yOf(val).toFixed(1)}`;
    });
    return d;
  }

  return (
    <div className="dg-chart-wrap">
      <div className="dg-legend">
        {seriesDefs.map(s => (
          <span key={s.key} className="dg-legend-item">
            <i style={{ background: s.color }} />
            {s.label}: <strong>{focus[s.key] != null ? `${focus[s.key]}%` : "—"}</strong>
          </span>
        ))}
        {focus.networkMbps != null && (
          <span className="dg-legend-item">
            <i style={{ background: "#10b981" }} />
            Net: <strong>{focus.networkMbps} Mbps</strong>
          </span>
        )}
      </div>
      <svg className="dg-svg" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Resource usage timeline graph">
        {[0, 25, 50, 75, 100].map(tick => (
          <g key={tick}>
            <line x1={padL} y1={yOf(tick)} x2={w - padR} y2={yOf(tick)} className="dg-grid-line" />
            <text x={padL - 6} y={yOf(tick) + 3} textAnchor="end" className="dg-axis-text">{tick}%</text>
          </g>
        ))}
        {seriesDefs.map(s => {
          const d = pathFor(s.key);
          if (!d) return null;
          return (
            <path key={s.key} d={d} fill="none" stroke={s.color} strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
          );
        })}
        {rows.map((row, idx) => (
          <g key={row.bucket} onMouseEnter={() => setSelectedIdx(idx)}>
            <rect
              x={xOf(idx) - Math.max(8, plotW / Math.max(rows.length, 1) / 2)}
              y={padT}
              width={Math.max(16, plotW / Math.max(rows.length, 1))}
              height={plotH}
              fill="transparent"
            />
            {(selectedIdx ?? rows.length - 1) === idx && (
              <>
                <line x1={xOf(idx)} y1={padT} x2={xOf(idx)} y2={padT + plotH} className="dg-cursor-line" />
                {seriesDefs.map(s => row[s.key] != null && (
                  <circle key={s.key} cx={xOf(idx)} cy={yOf(row[s.key]!)} r={3.6} fill={s.color} stroke="#0f172a" strokeWidth={1.2} />
                ))}
              </>
            )}
          </g>
        ))}
        <text x={padL} y={h - 6} className="dg-axis-text">{fmtBucket(rows[0].bucket)}</text>
        <text x={w - padR} y={h - 6} textAnchor="end" className="dg-axis-text">{fmtBucket(rows[rows.length - 1].bucket)}</text>
      </svg>
    </div>
  );
}

function SiteBarGraph({ rows }: { rows: SiteBar[] }) {
  if (!rows.length) return <State>No site metrics available yet.</State>;
  const w = 520;
  const h = 200;
  const padL = 34;
  const padR = 14;
  const padT = 14;
  const padB = 42;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(1, ...rows.flatMap(r => [r.activeAlerts, r.problemAssets, r.healthyAssets]));
  const groupW = plotW / rows.length;
  const barW = Math.min(18, Math.max(6, (groupW - 14) / 3));

  return (
    <div className="dg-chart-wrap">
      <div className="dg-legend">
        <span className="dg-legend-item"><i style={{ background: "#f43f5e" }} />Active alerts</span>
        <span className="dg-legend-item"><i style={{ background: "#f59e0b" }} />Problem assets</span>
        <span className="dg-legend-item"><i style={{ background: "#10b981" }} />Healthy assets</span>
      </div>
      <svg className="dg-svg" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Site alerts and health bar graph">
        {[0, 0.5, 1].map(frac => {
          const y = padT + plotH - frac * plotH;
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} className="dg-grid-line" />
              <text x={padL - 6} y={y + 3} textAnchor="end" className="dg-axis-text">{Math.round(maxVal * frac)}</text>
            </g>
          );
        })}
        {rows.map((row, idx) => {
          const cx = padL + idx * groupW + groupW / 2;
          const bars = [
            { val: row.activeAlerts, color: "#f43f5e", label: "Active alerts" },
            { val: row.problemAssets, color: "#f59e0b", label: "Problem assets" },
            { val: row.healthyAssets, color: "#10b981", label: "Healthy assets" },
          ];
          const startX = cx - (barW * 3 + 4) / 2;
          return (
            <g key={row.site}>
              {bars.map((b, bIdx) => {
                const bh = b.val > 0 ? Math.max(3, (b.val / maxVal) * plotH) : 0;
                return (
                  <rect
                    key={b.label}
                    x={startX + bIdx * (barW + 2)}
                    y={padT + plotH - bh}
                    width={barW}
                    height={bh}
                    rx={3}
                    fill={b.color}
                  >
                    <title>{`${row.site} · ${b.label}: ${b.val}`}</title>
                  </rect>
                );
              })}
              <text x={cx} y={padT + plotH + 15} textAnchor="middle" className="dg-axis-text">
                {row.site.length > 10 ? row.site.slice(0, 9) + "…" : row.site}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function LatencyLineGraph({ rows }: { rows: LatencyBucket[] }) {
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  if (!rows.length) return <State>No latency or packet loss samples recorded in this window.</State>;

  const w = 520;
  const h = 190;
  const padL = 42;
  const padR = 36;
  const padT = 16;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxMs = Math.max(10, ...rows.flatMap(r => [r.avgLatencyMs ?? 0, r.p95LatencyMs ?? 0]));
  const maxLoss = Math.max(5, ...rows.map(r => r.packetLossPct ?? 0));

  const xOf = (idx: number) => padL + (rows.length === 1 ? plotW / 2 : (idx / (rows.length - 1)) * plotW);
  const yMs = (val: number) => padT + plotH - (val / maxMs) * plotH;
  const yLoss = (val: number) => padT + plotH - (val / maxLoss) * plotH;
  const focus = rows[selectedIdx ?? rows.length - 1];

  const avgPath = rows
    .map((r, i) => (r.avgLatencyMs != null ? `${i === 0 ? "M" : "L"} ${xOf(i).toFixed(1)} ${yMs(r.avgLatencyMs).toFixed(1)}` : ""))
    .filter(Boolean)
    .join(" ");
  const p95Path = rows
    .map((r, i) => (r.p95LatencyMs != null ? `${i === 0 ? "M" : "L"} ${xOf(i).toFixed(1)} ${yMs(r.p95LatencyMs).toFixed(1)}` : ""))
    .filter(Boolean)
    .join(" ");
  const lossPath = rows
    .map((r, i) => (r.packetLossPct != null ? `${i === 0 ? "M" : "L"} ${xOf(i).toFixed(1)} ${yLoss(r.packetLossPct).toFixed(1)}` : ""))
    .filter(Boolean)
    .join(" ");

  return (
    <div className="dg-chart-wrap">
      <div className="dg-legend">
        <span className="dg-legend-item"><i style={{ background: "#38bdf8" }} />Avg: <strong>{focus.avgLatencyMs != null ? `${focus.avgLatencyMs} ms` : "—"}</strong></span>
        <span className="dg-legend-item"><i style={{ background: "#818cf8" }} />p95: <strong>{focus.p95LatencyMs != null ? `${focus.p95LatencyMs} ms` : "—"}</strong></span>
        <span className="dg-legend-item"><i style={{ background: "#f43f5e" }} />Loss: <strong>{focus.packetLossPct != null ? `${focus.packetLossPct}%` : "—"}</strong></span>
      </div>
      <svg className="dg-svg" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Network latency and packet loss line graph">
        {[0, 0.5, 1].map(frac => {
          const y = padT + plotH - frac * plotH;
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} className="dg-grid-line" />
              <text x={padL - 6} y={y + 3} textAnchor="end" className="dg-axis-text">{Math.round(maxMs * frac)}ms</text>
              <text x={w - padR + 6} y={y + 3} textAnchor="start" className="dg-axis-text">{(maxLoss * frac).toFixed(0)}%</text>
            </g>
          );
        })}
        {p95Path && <path d={p95Path} fill="none" stroke="#818cf8" strokeWidth={1.8} strokeDasharray="4 3" />}
        {avgPath && <path d={avgPath} fill="none" stroke="#38bdf8" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />}
        {lossPath && <path d={lossPath} fill="none" stroke="#f43f5e" strokeWidth={1.8} strokeLinecap="round" />}
        {rows.map((r, idx) => (
          <g key={r.bucket} onMouseEnter={() => setSelectedIdx(idx)}>
            <rect
              x={xOf(idx) - Math.max(8, plotW / Math.max(rows.length, 1) / 2)}
              y={padT}
              width={Math.max(16, plotW / Math.max(rows.length, 1))}
              height={plotH}
              fill="transparent"
            />
            {(selectedIdx ?? rows.length - 1) === idx && r.avgLatencyMs != null && (
              <circle cx={xOf(idx)} cy={yMs(r.avgLatencyMs)} r={4} fill="#38bdf8" stroke="#0f172a" strokeWidth={1.2} />
            )}
          </g>
        ))}
        <text x={padL} y={h - 6} className="dg-axis-text">{fmtBucket(rows[0].bucket)}</text>
        <text x={w - padR} y={h - 6} textAnchor="end" className="dg-axis-text">{fmtBucket(rows[rows.length - 1].bucket)}</text>
      </svg>
    </div>
  );
}

function SeverityPieGraph({ rows }: { rows: SeveritySlice[] }) {
  const [hovered, setHovered] = useState<string | null>(null);
  const slices = useMemo(() => {
    const inputs = rows.map(r => ({
      label: levels[r.severity] ?? `Level ${r.severity}`,
      value: r.count,
      color: SEVERITY_COLORS[r.severity] ?? "#64748b",
    }));
    return buildDonutSlices(inputs, 92, 92, 74, 44);
  }, [rows]);

  const total = slices.reduce((sum, s) => sum + s.value, 0);
  if (total === 0) return <State>No alerts found for pie breakdown.</State>;
  const activeSlice = slices.find(s => s.label === hovered);

  return (
    <div className="dg-pie-layout">
      <svg className="dg-pie-svg" viewBox="0 0 184 184" role="img" aria-label="Alert severity pie chart">
        {slices.map(slice => (
          <path
            key={slice.label}
            d={slice.path}
            fill={slice.color}
            opacity={hovered && hovered !== slice.label ? 0.35 : 0.96}
            className="dg-pie-slice"
            onMouseEnter={() => setHovered(slice.label)}
            onMouseLeave={() => setHovered(null)}
          >
            <title>{`${slice.label}: ${slice.value.toLocaleString()} (${slice.pct}%)`}</title>
          </path>
        ))}
        <text x={92} y={88} textAnchor="middle" className="dg-pie-total">
          {activeSlice ? activeSlice.value.toLocaleString() : total.toLocaleString()}
        </text>
        <text x={92} y={105} textAnchor="middle" className="dg-axis-text">
          {activeSlice ? `${activeSlice.label} · ${activeSlice.pct}%` : "Total alerts"}
        </text>
      </svg>
      <ul className="dg-pie-legend">
        {slices.map(slice => (
          <li
            key={slice.label}
            className={hovered === slice.label ? "is-active" : undefined}
            onMouseEnter={() => setHovered(slice.label)}
            onMouseLeave={() => setHovered(null)}
          >
            <span className="dg-legend-item"><i style={{ background: slice.color }} />{slice.label}</span>
            <strong>{slice.value.toLocaleString()} <small>({slice.pct}%)</small></strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TrafficAreaGraph({ rows }: { rows: TrafficBucket[] }) {
  const gradId = useId().replace(/:/g, "");
  if (!rows.length) return <State>No firewall, Suricata, or HAProxy traffic recorded in this window.</State>;

  const w = 520;
  const h = 195;
  const padL = 42;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const series = [
    { key: "passed" as const, label: "Passed", color: "#10b981" },
    { key: "haproxy" as const, label: "HAProxy", color: "#38bdf8" },
    { key: "blocked" as const, label: "Blocked", color: "#f59e0b" },
    { key: "suricata" as const, label: "Suricata IDS", color: "#f43f5e" },
  ];

  const maxVal = Math.max(1, ...rows.flatMap(r => [r.passed, r.blocked, r.suricata, r.haproxy]));
  const xOf = (idx: number) => padL + (rows.length === 1 ? plotW / 2 : (idx / (rows.length - 1)) * plotW);
  const yOf = (val: number) => padT + plotH - (val / maxVal) * plotH;

  function buildArea(key: "passed" | "blocked" | "suricata" | "haproxy") {
    const line = rows.map((r, i) => `${i === 0 ? "M" : "L"} ${xOf(i).toFixed(1)} ${yOf(r[key]).toFixed(1)}`).join(" ");
    const baseY = (padT + plotH).toFixed(1);
    const area = `${line} L ${xOf(rows.length - 1).toFixed(1)} ${baseY} L ${xOf(0).toFixed(1)} ${baseY} Z`;
    return { line, area };
  }

  return (
    <div className="dg-chart-wrap">
      <div className="dg-legend">
        {series.map(s => (
          <span key={s.key} className="dg-legend-item">
            <i style={{ background: s.color }} />
            {s.label}: <strong>{rows.reduce((sum, r) => sum + r[s.key], 0).toLocaleString()}</strong>
          </span>
        ))}
      </div>
      <svg className="dg-svg" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Firewall and traffic volume area graph">
        <defs>
          {series.map(s => (
            <linearGradient key={s.key} id={`${gradId}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity="0.42" />
              <stop offset="100%" stopColor={s.color} stopOpacity="0.02" />
            </linearGradient>
          ))}
        </defs>
        {[0, 0.5, 1].map(frac => {
          const y = padT + plotH - frac * plotH;
          const v = Math.round(maxVal * frac);
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} className="dg-grid-line" />
              <text x={padL - 6} y={y + 3} textAnchor="end" className="dg-axis-text">
                {v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v}
              </text>
            </g>
          );
        })}
        {series.map(s => {
          const { line, area } = buildArea(s.key);
          return (
            <g key={s.key}>
              <path d={area} fill={`url(#${gradId}-${s.key})`} />
              <path d={line} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />
            </g>
          );
        })}
        <text x={padL} y={h - 6} className="dg-axis-text">{fmtBucket(rows[0].bucket)}</text>
        <text x={w - padR} y={h - 6} textAnchor="end" className="dg-axis-text">{fmtBucket(rows[rows.length - 1].bucket)}</text>
      </svg>
    </div>
  );
}

function NeuralTopologyGraph({ topology }: { topology: GraphsSummary["neuralTopology"] }) {
  const [activeNode, setActiveNode] = useState<string | null>(null);
  const { layers, nodes, edges } = topology;

  const positioned = useMemo(() => {
    const w = 720;
    const h = 290;
    const colXs = [92, 268, 452, 628];
    const byLayer = [0, 1, 2, 3].map(layer => nodes.filter(n => n.layer === layer));
    const map = new Map<string, NeuralNode & { x: number; y: number }>();

    byLayer.forEach((layerNodes, layerIdx) => {
      const top = 46;
      const usable = h - 72;
      const step = layerNodes.length > 1 ? usable / (layerNodes.length - 1) : 0;
      layerNodes.forEach((node, idx) => {
        const y = layerNodes.length === 1 ? top + usable / 2 : top + idx * step;
        map.set(node.id, { ...node, x: colXs[layerIdx], y });
      });
    });
    return { w, h, colXs, map };
  }, [nodes]);

  const connectedToActive = useMemo(() => {
    if (!activeNode) return null;
    const set = new Set<string>([activeNode]);
    edges.forEach(e => {
      if (e.from === activeNode) set.add(e.to);
      if (e.to === activeNode) set.add(e.from);
    });
    return set;
  }, [activeNode, edges]);

  if (!nodes.length) return <State>No topology entities discovered yet. Add integrations, services, or assets.</State>;

  const statusColor = (status: NeuralNode["status"]) =>
    status === "problem" ? "#f43f5e" : status === "warn" ? "#f59e0b" : "#38bdf8";

  return (
    <div className="dg-neural-wrap">
      <svg
        className="dg-svg dg-neural-svg"
        viewBox={`0 0 ${positioned.w} ${positioned.h}`}
        role="img"
        aria-label="Neural network service topology diagram"
      >
        {layers.map((label, idx) => (
          <text key={label} x={positioned.colXs[idx]} y={18} textAnchor="middle" className="dg-neural-layer-label">
            {label}
          </text>
        ))}

        {edges.map((edge, idx) => {
          const from = positioned.map.get(edge.from);
          const to = positioned.map.get(edge.to);
          if (!from || !to) return null;
          const highlighted = !activeNode || edge.from === activeNode || edge.to === activeNode;
          const midX = (from.x + to.x) / 2;
          const path = `M ${from.x} ${from.y} C ${midX} ${from.y}, ${midX} ${to.y}, ${to.x} ${to.y}`;
          const color = edge.tone === "critical" ? "#f43f5e" : edge.tone === "warn" ? "#f59e0b" : "#38bdf8";
          return (
            <g key={`${edge.from}->${edge.to}-${idx}`} opacity={highlighted ? 0.92 : 0.14}>
              <path d={path} fill="none" stroke={color} strokeWidth={highlighted ? 1.8 : 1.1} strokeOpacity={0.45} />
              <path
                d={path}
                fill="none"
                stroke={color}
                strokeWidth={2}
                strokeDasharray="5 14"
                className="dg-neural-pulse"
                style={{ animationDelay: `${(idx % 6) * 0.25}s` }}
              />
            </g>
          );
        })}

        {[...positioned.map.values()].map(node => {
          const col = statusColor(node.status);
          const dimmed = connectedToActive !== null && !connectedToActive.has(node.id);
          const isSelected = activeNode === node.id;
          return (
            <g
              key={node.id}
              className="dg-neural-node"
              opacity={dimmed ? 0.28 : 1}
              onMouseEnter={() => setActiveNode(node.id)}
              onMouseLeave={() => setActiveNode(null)}
            >
              <circle cx={node.x} cy={node.y} r={isSelected ? 18 : 14} fill={col} fillOpacity={0.16} />
              <circle cx={node.x} cy={node.y} r={isSelected ? 10 : 8} fill={col} stroke="#0f172a" strokeWidth={2} />
              <text x={node.x} y={node.y + 21} textAnchor="middle" className="dg-neural-label">
                {node.label.length > 15 ? node.label.slice(0, 14) + "…" : node.label}
              </text>
              <text x={node.x} y={node.y + 32} textAnchor="middle" className="dg-neural-sub">
                {node.sublabel}
              </text>
              <title>{`${node.label} (${node.sublabel}) · ${node.status}`}</title>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function PostureRadarGraph({ axes }: { axes: { label: string; score: number }[] }) {
  const geom = useMemo(() => buildRadarGeometry(axes, 150, 118, 76), [axes]);
  const avgScore = axes.length ? Math.round(axes.reduce((s, a) => s + a.score, 0) / axes.length) : 0;

  return (
    <div className="dg-radar-layout">
      <svg className="dg-radar-svg" viewBox="0 0 300 236" role="img" aria-label="Operational posture radar chart">
        {geom.rings.map((ring, idx) => (
          <polygon key={idx} points={ring} fill="none" className="dg-grid-line" />
        ))}
        {geom.points.map(pt => (
          <line key={pt.label} x1={150} y1={118} x2={pt.axisX} y2={pt.axisY} className="dg-grid-line" />
        ))}
        <polygon points={geom.polygonPoints} fill="rgba(56, 189, 248, 0.24)" stroke="#38bdf8" strokeWidth={2.2} />
        {geom.points.map(pt => (
          <g key={pt.label}>
            <circle cx={pt.x} cy={pt.y} r={4} fill="#38bdf8" stroke="#0f172a" strokeWidth={1.3} />
            <text x={pt.labelX} y={pt.labelY} textAnchor="middle" className="dg-axis-text">
              {pt.label}
            </text>
          </g>
        ))}
        <text x={150} y={116} textAnchor="middle" className="dg-pie-total">{avgScore}</text>
        <text x={150} y={131} textAnchor="middle" className="dg-axis-text">Posture</text>
      </svg>
      <ul className="dg-radar-scores">
        {axes.map(axis => (
          <li key={axis.label}>
            <span>{axis.label}</span>
            <strong>{axis.score}%</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SlaGaugeGraph({ gauge }: { gauge: GraphsSummary["slaGauge"] }) {
  const items = [
    {
      label: "Fleet asset health",
      pct: gauge.assetHealthPct,
      detail: `${gauge.healthyAssets} / ${gauge.totalAssets} healthy`,
      color: gauge.assetHealthPct >= 95 ? "#10b981" : gauge.assetHealthPct >= 80 ? "#f59e0b" : "#f43f5e",
    },
    {
      label: "Service SLA availability",
      pct: gauge.serviceSlaPct,
      detail: `${gauge.upProbes} / ${gauge.enabledProbes} probes up`,
      color: gauge.serviceSlaPct >= 99 ? "#38bdf8" : gauge.serviceSlaPct >= 95 ? "#f59e0b" : "#f43f5e",
    },
  ];

  return (
    <div className="dg-gauge-grid" aria-label="Fleet availability and SLA gauges">
      {items.map(item => (
        <div key={item.label} className="dg-gauge-card">
          <svg className="dg-gauge-svg" viewBox="0 0 180 104" role="img" aria-label={`${item.label}: ${item.pct}%`}>
            <path d={buildGaugeArcPath(90, 88, 66, 100)} fill="none" className="dg-gauge-track" strokeWidth={12} strokeLinecap="round" />
            <path d={buildGaugeArcPath(90, 88, 66, item.pct)} fill="none" stroke={item.color} strokeWidth={12} strokeLinecap="round" />
            <text x={90} y={76} textAnchor="middle" className="dg-gauge-val">{item.pct.toFixed(1)}%</text>
            <text x={90} y={94} textAnchor="middle" className="dg-axis-text">{item.detail}</text>
          </svg>
          <span className="dg-gauge-label">{item.label}</span>
        </div>
      ))}
    </div>
  );
}

function ConcentrationTreemapGraph({ items }: { items: GraphsSummary["treemap"] }) {
  const rects = useMemo(() => buildTreemapRects(items, 520, 196), [items]);
  if (!rects.length) return <State>No source or site event concentration data in this window.</State>;

  return (
    <div className="dg-chart-wrap">
      <svg className="dg-svg" viewBox="0 0 520 196" role="img" aria-label="Event concentration treemap">
        {rects.map((rect, idx) => {
          const fill = TREEMAP_PALETTE[idx % TREEMAP_PALETTE.length];
          const showLabel = rect.w >= 68 && rect.h >= 34;
          return (
            <g key={rect.id}>
              <rect
                x={rect.x + 1.5}
                y={rect.y + 1.5}
                width={Math.max(4, rect.w - 3)}
                height={Math.max(4, rect.h - 3)}
                rx={6}
                fill={fill}
                fillOpacity={0.82}
                stroke="rgba(15, 23, 42, 0.55)"
                strokeWidth={1.2}
              >
                <title>{`${rect.label}: ${rect.value.toLocaleString()} (${rect.share.toFixed(1)}%)`}</title>
              </rect>
              {showLabel && (
                <>
                  <text x={rect.x + 9} y={rect.y + 20} className="dg-treemap-label">
                    {rect.label.length > Math.floor(rect.w / 7.2) ? rect.label.slice(0, Math.max(4, Math.floor(rect.w / 7.2) - 1)) + "…" : rect.label}
                  </text>
                  <text x={rect.x + 9} y={rect.y + 35} className="dg-treemap-sub">
                    {rect.value.toLocaleString()} · {rect.share.toFixed(0)}%
                  </text>
                </>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
