import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { date, levels, useRead } from "./api";
import { type ChartId, chartSpec } from "./chart-catalog";
import { Panel, State } from "./shared";

type Point = { bucket: string | null; label: string; value: number };
type Data = { rows: Point[]; start: string; end: string; step: number };
type Bucket = { time: number; values: (number | null)[] };
type Display = ReturnType<typeof chartSpec>["display"];
const colors = ["#56b9cf", "#efa268", "#a997f0", "#78c29b", "#e18daa", "#b5ba6d", "#7ea8e8", "#d1a692", "#8aafa9", "#c29ec9", "#ada2a0", "#9fac7b"];
const timeFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", month: "short", day: "numeric" });
const number = (value: number, unit?: string) => value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + (unit ? " " + unit : "");

export function ChartWidget({ id, hours }: { id: ChartId; hours: number }) {
  const chart = chartSpec(id);
  const [table, setTable] = useState(false);
  const { value, error, refresh } = useRead<Data>(`/overview/charts/${id}?hours=${hours}`);
  useEffect(() => {
    const timer = window.setInterval(refresh, 30_000);
    return () => window.clearInterval(timer);
  }, [refresh]);
  const rows = value?.rows.map(row => chart.severity ? { ...row, label: levels[Number(row.label)] ?? row.label } : row);
  const hasTime = !!rows?.some(row => !!row.bucket);
  return <Panel title={chart.title} action={chart.display !== "table" &&
    <Button size="xs" variant="ghost" onClick={() => setTable(x => !x)} aria-pressed={table}
      aria-label={(table ? "Show chart for " : "Show data for ") + chart.title}>{table ? "Chart" : "Data"}</Button>}>
    <p className="muted widget-chart-caption">{chart.current ? "Current" : `Last ${hours}h`}{chart.description && " · " + chart.description}</p>
    {!value ? <State error={error} retry={refresh} /> : !rows?.length ? <State>No matching observations.</State> :
      table || chart.display === "table" ? <DataTable rows={rows} unit={chart.unit} /> :
      chart.display === "heatmap" ? <Heatmap data={value} /> :
      hasTime ? <TimeChart data={value} title={chart.title} display={chart.display} gaps={chart.gaps} unit={chart.unit} /> :
      <Distribution display={chart.display} rows={rows} />}
  </Panel>;
}

function DataTable({ rows, unit }: { rows: Point[]; unit?: string }) {
  const timed = rows[0]?.bucket != null;
  return <div className="table-wrap"><table className="widget-chart-table">
    <thead><tr>{timed && <th scope="col">Time (Bangkok)</th>}<th scope="col">Series</th><th scope="col">Value</th></tr></thead>
    <tbody>{(timed ? [...rows].reverse() : rows).map(row => <tr key={row.bucket + ":" + row.label}>
      {timed && <td>{date(row.bucket)}</td>}<td>{row.label}</td><td>{number(row.value, unit)}</td>
    </tr>)}</tbody>
  </table></div>;
}

function Distribution({ display, rows }: { display: Display; rows: Point[] }) {
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  const max = Math.max(1, ...rows.map(row => row.value));
  const breaks = rows.map((_, index) => rows.slice(0, index + 1).reduce((sum, row) => sum + 100 * row.value / total, 0));
  const bands = rows.map((row, index) => `${colors[index]} ${breaks[index - 1] ?? 0}% ${breaks[index]}%`);
  return <div className={"chart-dist chart-" + display}>
    {display === "donut" && <div className="chart-donut-picture" role="img" aria-label={number(total) + " total"}
      style={{ background: `conic-gradient(${bands.join(",")})` }}><strong>{number(total)}</strong></div>}
    {display === "meter" && <div className="chart-meter-picture" aria-hidden style={{ background: `linear-gradient(90deg,${bands.join(",")})` }} />}
    {display === "waffle" && <div className="chart-waffle-picture" aria-hidden>
      {Array.from({ length: 100 }, (_, index) => <i key={index}
        style={{ background: colors[Math.max(0, breaks.findIndex(value => value >= index + 0.5))] }} />)}
    </div>}
    {display === "columns" && <div className="chart-columns-picture" aria-hidden>
      {rows.map((row, index) => <i key={row.label} title={row.label + " · " + number(row.value)}
        style={{ height: `${100 * row.value / max}%`, background: colors[index] }} />)}
    </div>}
    <ul className="chart-key">{rows.map((row, index) => <li key={row.label} style={{ "--series-color": colors[index] } as CSSProperties}>
      <i aria-hidden /><span>{row.label}</span><strong>{number(row.value)}</strong>
      {display === "bars" && <b aria-hidden style={{ width: `${100 * row.value / max}%` }} />}
      {(display === "meter" || display === "donut") && <small>{number(100 * row.value / total, "%")}</small>}
    </li>)}</ul>
  </div>;
}

function buildSeries(data: Data, gaps: boolean) {
  const labels = [...new Set(data.rows.map(row => row.label))].sort();
  const step = data.step * 60_000;
  const start = Math.floor(new Date(data.start).getTime() / step) * step;
  const end = new Date(data.end).getTime();
  const byKey = new Map(data.rows.map(row => [new Date(row.bucket!).getTime() + row.label, row.value]));
  const buckets: Bucket[] = [];
  for (let time = start; time <= end; time += step) {
    buckets.push({ time, values: labels.map(label => byKey.get(time + label) ?? (gaps ? null : 0)) });
  }
  return { labels, buckets };
}

export function TimeChart({ data, display, gaps = false, unit, title, fixedPercentage = true }: {
  data: Data; display: Display; gaps?: boolean; unit?: string; title: string; fixedPercentage?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [active, setActive] = useState<number>();
  const { labels, buckets } = useMemo(() => buildSeries(data, gaps), [data, gaps]);
  const selected = Math.min(active ?? buckets.length - 1, buckets.length - 1);
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const lockScale = unit === "%" && fixedPercentage;
    const observer = new ResizeObserver(() => draw(node, buckets, labels.length, display, selected, lockScale));
    observer.observe(node);
    draw(node, buckets, labels.length, display, selected, lockScale);
    return () => observer.disconnect();
  }, [buckets, labels.length, display, selected, unit, fixedPercentage]);
  const latest = buckets[selected];
  return <div className="time-chart">
    <canvas ref={canvas} tabIndex={0} role="img" aria-label={title + ". Use left or right arrow to read another time bucket."}
      onPointerMove={event => {
        const { left, width } = event.currentTarget.getBoundingClientRect();
        const ratio = (event.clientX - left - 39) / Math.max(1, width - 49);
        setActive(Math.max(0, Math.min(buckets.length - 1, Math.floor(ratio * buckets.length))));
      }}
      onKeyDown={event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = { ArrowLeft: selected - 1, ArrowRight: selected + 1, Home: 0, End: buckets.length - 1 }[event.key]!;
        setActive(Math.max(0, Math.min(buckets.length - 1, next)));
      }} />
    <div className="time-chart-readout" aria-live="polite">
      <time dateTime={new Date(latest.time).toISOString()}>{timeFormat.format(latest.time)}</time>
      {labels.map((label, index) => <span key={label} style={{ "--series-color": colors[index] } as CSSProperties}>
        <i aria-hidden />{label} <strong>{latest.values[index] == null ? "No sample" : number(latest.values[index]!, unit)}</strong>
      </span>)}
    </div>
  </div>;
}

function draw(node: HTMLCanvasElement, buckets: Bucket[], series: number, display: Display, selected: number, fixedPercentage: boolean) {
  const width = node.clientWidth;
  const height = node.clientHeight;
  const context = node.getContext("2d");
  if (!context || width < 60 || height < 35) return;
  const density = window.devicePixelRatio || 1;
  const foreground = getComputedStyle(node).color;
  node.width = width * density;
  node.height = height * density;
  context.scale(density, density);
  const left = 39;
  const plot = width - 49;
  const bottom = height - 23;
  const band = plot / buckets.length;
  const peak = Math.max(1, ...buckets.map(bucket => display === "stacked" ?
    bucket.values.reduce<number>((sum, value) => sum + (value ?? 0), 0) : Math.max(0, ...bucket.values.map(value => value ?? 0))));
  const max = fixedPercentage ? 100 : peak;
  const y = (value: number) => bottom - value / max * (bottom - 10);
  const x = (index: number) => left + (index + 0.5) * band;
  context.font = "10px system-ui, sans-serif";
  context.fillStyle = foreground;
  context.strokeStyle = foreground;
  context.globalAlpha = 0.25;
  for (const value of [0, max / 2, max]) {
    context.beginPath(); context.moveTo(left, y(value)); context.lineTo(width - 10, y(value)); context.stroke();
  }
  context.globalAlpha = 0.8;
  context.fillText(max >= 1000 ? (max / 1000).toFixed(1) + "k" : number(max), 2, 13);
  context.fillText("0", 2, bottom);
  context.fillText(timeFormat.format(buckets[0].time), left, height - 5);
  const last = timeFormat.format(buckets.at(-1)!.time);
  if (width > 220) context.fillText(last, width - 10 - context.measureText(last).width, height - 5);
  context.globalAlpha = 0.16;
  context.fillRect(x(selected) - band / 2, 8, band, bottom - 8);
  context.globalAlpha = 1;
  if (display === "stacked") {
    buckets.forEach((bucket, index) => {
      let sum = 0;
      bucket.values.forEach((value, series) => {
        if (!value) return;
        context.fillStyle = colors[series];
        context.fillRect(x(index) - band * 0.39, y(sum + value), band * 0.78, y(sum) - y(sum + value));
        sum += value;
      });
    });
    return;
  }
  for (let metric = 0; metric < series; metric++) {
    const color = colors[metric];
    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineWidth = 2;
    if (display === "lollipop") {
      buckets.forEach((bucket, index) => {
        const value = bucket.values[metric];
        if (!value) return;
        context.beginPath(); context.moveTo(x(index), bottom); context.lineTo(x(index), y(value)); context.stroke();
        context.beginPath(); context.arc(x(index), y(value), 2.5, 0, Math.PI * 2); context.fill();
      });
      continue;
    }
    context.beginPath();
    let connected = false;
    buckets.forEach((bucket, index) => {
      const value = bucket.values[metric];
      if (value == null) { connected = false; return; }
      if (!connected) context.moveTo(x(index), y(value));
      else context.lineTo(x(index), y(value));
      connected = true;
    });
    context.stroke();
    if (display === "area") {
      context.lineTo(x(buckets.length - 1), bottom);
      context.lineTo(x(0), bottom);
      context.globalAlpha = 0.16; context.fill(); context.globalAlpha = 1;
    }
    const focus = buckets[selected].values[metric];
    if (focus != null) {
      context.beginPath(); context.arc(x(selected), y(focus), 3, 0, Math.PI * 2); context.fill();
    }
  }
}

function Heatmap({ data }: { data: Data }) {
  const { buckets } = buildSeries(data, false);
  const max = Math.max(1, ...buckets.map(bucket => bucket.values[0] ?? 0));
  const days = new Map<string, Map<number, number>>();
  for (const bucket of buckets) {
    const day = dayFormat.format(bucket.time);
    const hours = days.get(day) ?? new Map<number, number>();
    hours.set(new Date(bucket.time + 7 * 3_600_000).getUTCHours(), bucket.values[0] ?? 0);
    days.set(day, hours);
  }
  return <div className="widget-heatmap">
    <p className="muted">Asia/Bangkok · hourly blocks</p>
    <table><thead><tr><th scope="col">Day</th>{Array.from({ length: 24 }, (_, hour) =>
      <th scope="col" key={hour}>{hour % 6 === 0 ? hour : <span className="sr-only">{hour}</span>}</th>)}</tr></thead>
      <tbody>{[...days].map(([day, hours]) => <tr key={day}><th scope="row">{day}</th>
        {Array.from({ length: 24 }, (_, hour) => {
          const value = hours.get(hour);
          return <td key={hour} title={value === undefined ? "Outside range" : `${day} ${hour}:00 · ${value} blocks`}
            style={{ "--heat": value ? Math.max(13, 100 * value / max) + "%" : "0%" } as CSSProperties} data-sampled={value !== undefined}>
            <span className="sr-only">{value ?? "Outside range"}</span></td>;
        })}
      </tr>)}</tbody>
    </table>
  </div>;
}
