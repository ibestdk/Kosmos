"use client";

import { useMemo, useState } from "react";
import { RefreshCw, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { searchString, useRead, type Navigate } from "./api";
import { Panel, Pill, State } from "./shared";
import { statusTone } from "./noc-records-panel";
import { formatDaysToFull } from "./noc-capacity-forecast-model";

type ForecastPoint = { dayOffset: number; at: string; value: number };

type MetricForecast = {
  metric: "cpu" | "ram" | "disk";
  points: number;
  currentPct?: number | null;
  slopePerDay?: number | null;
  projected7dPct?: number | null;
  projected30dPct?: number | null;
  daysTo90Pct?: number | null;
  daysTo100Pct?: number | null;
  risk: string;
  series: ForecastPoint[];
};

type AssetForecastItem = {
  id: string;
  name: string;
  site: string;
  status: string;
  dominantMetric: "cpu" | "ram" | "disk";
  risk: string;
  daysTo90Pct?: number | null;
  daysTo100Pct?: number | null;
  cpu: MetricForecast;
  ram: MetricForecast;
  disk: MetricForecast;
};

type CapacityForecastResponse = {
  days: number;
  site?: string | null;
  sites: string[];
  generatedAt: string;
  summary: {
    totalAssets: number;
    critical30d: number;
    warning30d: number;
    growingDiskCount: number;
    growingRamCount: number;
    growingCpuCount: number;
  };
  items: AssetForecastItem[];
};

const METRIC_LABELS: Record<"cpu" | "ram" | "disk", string> = {
  disk: "Disk",
  ram: "RAM",
  cpu: "CPU",
};

const METRIC_COLORS: Record<"cpu" | "ram" | "disk", string> = {
  disk: "#f59e0b",
  ram: "#a78bfa",
  cpu: "#38bdf8",
};

export function NocCapacityForecastPanel({
  revision,
  navigate,
}: {
  revision: number;
  navigate: Navigate;
}) {
  const [days, setDays] = useState("14");
  const [site, setSite] = useState("");
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [selectedMetric, setSelectedMetric] = useState<"disk" | "ram" | "cpu">("disk");

  const data = useRead<CapacityForecastResponse>(
    "/noc/capacity/forecast?" + searchString({ days, site }),
    revision,
  );

  const items = useMemo(() => data.value?.items ?? [], [data.value]);
  const activeAsset = useMemo(() => {
    if (!items.length) return null;
    return items.find(a => a.id === selectedAssetId) ?? items[0];
  }, [items, selectedAssetId]);

  const activeMetricData = activeAsset ? activeAsset[selectedMetric] : null;

  const chart = useMemo(() => {
    if (!activeMetricData || !activeMetricData.series.length) return null;
    const W = 560;
    const H = 190;
    const padL = 38;
    const padR = 16;
    const padT = 14;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const histDays = Math.max(1, Number(days) || 14);
    const totalX = histDays + 30; // historical window + 30-day projection
    const toX = (d: number) => padL + (Math.max(0, Math.min(totalX, d)) / totalX) * plotW;
    const toY = (pct: number) => padT + (1 - Math.max(0, Math.min(100, pct)) / 100) * plotH;

    const actualCoords = activeMetricData.series.map(p => ({
      x: toX(p.dayOffset),
      y: toY(p.value),
      val: p.value,
      day: p.dayOffset,
    }));
    const actualPath = actualCoords.map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");

    const lastActual = actualCoords[actualCoords.length - 1];
    const proj7 = activeMetricData.projected7dPct ?? activeMetricData.currentPct ?? 0;
    const proj30 = activeMetricData.projected30dPct ?? activeMetricData.currentPct ?? 0;
    const xNow = lastActual.x;
    const x7 = toX(lastActual.day + 7);
    const x30 = toX(lastActual.day + 30);
    const forecastPath = `M${xNow.toFixed(1)},${lastActual.y.toFixed(1)} L${x7.toFixed(1)},${toY(proj7).toFixed(1)} L${x30.toFixed(1)},${toY(proj30).toFixed(1)}`;

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      y90: toY(90),
      y75: toY(75),
      y50: toY(50),
      xNow,
      actualPath,
      forecastPath,
      lastActual,
      endProj: { x: x30, y: toY(proj30), val: proj30 },
    };
  }, [activeMetricData, days]);

  function selectAsset(item: AssetForecastItem) {
    setSelectedAssetId(item.id);
    setSelectedMetric(item.dominantMetric);
  }

  return (
    <Panel
      title="Capacity Forecasting & Days-to-Full Predictor"
      action={
        <div className="actions">
          {(["7", "14", "30"] as const).map(d => (
            <Button
              key={d}
              type="button"
              size="xs"
              variant={days === d ? "secondary" : "outline"}
              onClick={() => setDays(d)}
            >
              {d}d window
            </Button>
          ))}
          <Button type="button" size="xs" variant="ghost" onClick={data.refresh}>
            <RefreshCw size={12} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      }
    >
      {!data.value ? (
        <State error={data.error} retry={data.refresh}>Computing linear-regression capacity forecasts…</State>
      ) : (
        <div className="stack">
          {data.value.sites.length > 0 && (
            <div className="actions">
              <Button type="button" size="xs" variant={site === "" ? "secondary" : "outline"} onClick={() => setSite("")}>
                All sites
              </Button>
              {data.value.sites.map(s => (
                <Button key={s} type="button" size="xs" variant={site === s ? "secondary" : "outline"} onClick={() => setSite(s)}>
                  {s}
                </Button>
              ))}
            </div>
          )}

          <div className="health-grid" aria-label="Forecast summary">
            <div><span>Assets analyzed</span><strong>{data.value.summary.totalAssets}</strong></div>
            <div><span>Exhaustion ≤ 7d (Critical)</span><strong>{data.value.summary.critical30d}</strong></div>
            <div><span>Warning ≤ 30d</span><strong>{data.value.summary.warning30d}</strong></div>
            <div>
              <span>Growing trends</span>
              <strong>
                Disk {data.value.summary.growingDiskCount} · RAM {data.value.summary.growingRamCount} · CPU {data.value.summary.growingCpuCount}
              </strong>
            </div>
          </div>

          {!items.length ? (
            <State>No monitored assets with telemetry available for forecasting.</State>
          ) : (
            <div className="detail-grid">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Asset</th>
                      <th scope="col">Bottleneck</th>
                      <th scope="col">Current</th>
                      <th scope="col">Slope / day</th>
                      <th scope="col">30d Proj</th>
                      <th scope="col">Days to 90%</th>
                      <th scope="col">Risk</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.slice(0, 15).map(item => {
                      const dom = item[item.dominantMetric];
                      const selected = activeAsset?.id === item.id;
                      return (
                        <tr
                          key={item.id}
                          className={selected ? "noc-forecast-row-active" : undefined}
                          onClick={() => selectAsset(item)}
                          style={{ cursor: "pointer" }}
                        >
                          <td>
                            <button
                              type="button"
                              className="link-button"
                              onClick={e => {
                                e.stopPropagation();
                                selectAsset(item);
                              }}
                            >
                              {item.name}
                            </button>
                            <div className="muted">{item.site}</div>
                          </td>
                          <td>{METRIC_LABELS[item.dominantMetric]}</td>
                          <td>{dom.currentPct == null ? "—" : `${dom.currentPct.toFixed(1)}%`}</td>
                          <td>
                            {dom.slopePerDay == null
                              ? "—"
                              : `${dom.slopePerDay >= 0 ? "+" : ""}${dom.slopePerDay.toFixed(2)}%/d`}
                          </td>
                          <td>{dom.projected30dPct == null ? "—" : `${dom.projected30dPct.toFixed(1)}%`}</td>
                          <td><strong>{formatDaysToFull(item.daysTo90Pct)}</strong></td>
                          <td><Pill tone={statusTone(item.risk)}>{item.risk}</Pill></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {activeAsset && activeMetricData && (
                <div className="noc-forecast-card" aria-label="Selected asset forecast projection">
                  <div className="noc-forecast-head">
                    <div>
                      <strong>
                        <TrendingUp size={14} aria-hidden="true" />{" "}
                        {activeAsset.name} · {METRIC_LABELS[selectedMetric]} Forecast
                      </strong>
                      <div className="muted">
                        {activeAsset.site} · {activeMetricData.points} hourly buckets ·{" "}
                        <button type="button" className="link-button" onClick={() => navigate("asset", { id: activeAsset.id })}>
                          Open asset detail
                        </button>
                      </div>
                    </div>
                    <div className="actions">
                      {(["disk", "ram", "cpu"] as const).map(m => (
                        <Button
                          key={m}
                          type="button"
                          size="xs"
                          variant={selectedMetric === m ? "secondary" : "outline"}
                          onClick={() => setSelectedMetric(m)}
                        >
                          {METRIC_LABELS[m]}
                        </Button>
                      ))}
                    </div>
                  </div>

                  {chart ? (
                    <svg
                      viewBox={`0 0 ${chart.W} ${chart.H}`}
                      className="noc-forecast-svg"
                      role="img"
                      aria-label={`${activeAsset.name} ${METRIC_LABELS[selectedMetric]} historical and 30-day linear forecast`}
                    >
                      <line x1={chart.padL} y1={chart.y90} x2={chart.W - chart.padR} y2={chart.y90} stroke="#f43f5e" strokeDasharray="4 4" strokeOpacity={0.7} />
                      <text x={6} y={chart.y90 + 3} fontSize="10" fill="#f43f5e">90%</text>

                      <line x1={chart.padL} y1={chart.y75} x2={chart.W - chart.padR} y2={chart.y75} stroke="#f59e0b" strokeDasharray="3 4" strokeOpacity={0.55} />
                      <text x={6} y={chart.y75 + 3} fontSize="10" fill="#f59e0b">75%</text>

                      <line x1={chart.padL} y1={chart.y50} x2={chart.W - chart.padR} y2={chart.y50} stroke="currentColor" strokeOpacity={0.18} />
                      <text x={6} y={chart.y50 + 3} fontSize="10" fill="currentColor" opacity={0.55}>50%</text>

                      <line x1={chart.xNow} y1={chart.padT} x2={chart.xNow} y2={chart.H - chart.padB} stroke="currentColor" strokeDasharray="2 3" strokeOpacity={0.35} />
                      <text x={chart.xNow - 10} y={chart.H - 8} fontSize="10" fill="currentColor" opacity={0.65}>Now</text>
                      <text x={chart.W - chart.padR - 26} y={chart.H - 8} fontSize="10" fill="currentColor" opacity={0.65}>+30d</text>

                      <path d={chart.actualPath} fill="none" stroke={METRIC_COLORS[selectedMetric]} strokeWidth="2.4" strokeLinejoin="round" />
                      <path d={chart.forecastPath} fill="none" stroke={METRIC_COLORS[selectedMetric]} strokeWidth="2.2" strokeDasharray="6 4" strokeOpacity={0.9} />
                      <circle cx={chart.lastActual.x} cy={chart.lastActual.y} r="3.8" fill={METRIC_COLORS[selectedMetric]} />
                      <circle cx={chart.endProj.x} cy={chart.endProj.y} r="3.8" fill="none" stroke={METRIC_COLORS[selectedMetric]} strokeWidth="2" />
                    </svg>
                  ) : (
                    <State>Not enough historical samples yet for {METRIC_LABELS[selectedMetric]} regression.</State>
                  )}

                  <div className="health-grid">
                    <div><span>Current</span><strong>{activeMetricData.currentPct == null ? "—" : `${activeMetricData.currentPct}%`}</strong></div>
                    <div><span>+7d Forecast</span><strong>{activeMetricData.projected7dPct == null ? "—" : `${activeMetricData.projected7dPct}%`}</strong></div>
                    <div><span>+30d Forecast</span><strong>{activeMetricData.projected30dPct == null ? "—" : `${activeMetricData.projected30dPct}%`}</strong></div>
                    <div><span>Days to 90% / 100%</span><strong>{formatDaysToFull(activeMetricData.daysTo90Pct)} / {formatDaysToFull(activeMetricData.daysTo100Pct)}</strong></div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
