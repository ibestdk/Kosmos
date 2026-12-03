import { Activity, AlertTriangle, Crosshair, Server, Shield, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { type Incident, type Integration, type Navigate, date, levels, useRead } from "./api";
import { Panel, Pill, State } from "./shared";

type OverviewData = { now: string; freshness: string; hours: number; active: number; assets: number;
  availability?: number; security: number; openIncidents: number; latestReceived?: string;
  severity: { severity: number; count: number }[]; states: { status: string; count: number }[];
  trend: { date: string; hour: number; count: number }[];
  top: { id: string; name: string; count: number }[]; recentIncidents: Incident[];
  integrations: Integration[]; ai: { calls: number; cost: number | null } };

export function Overview({ hours, revision, navigate }: { hours: string; revision: number; navigate: Navigate }) {
  const { value: data, error, refresh } = useRead<OverviewData>("/overview?hours=" + encodeURIComponent(hours), revision);
  if (!data) return <State error={error} retry={refresh} />;
  const cards = [
    { label: "Open incidents", value: data.openIncidents, icon: TriangleIcon, view: "incidents" },
    { label: "Active alerts", value: data.active, icon: Activity, view: "alerts" },
    { label: "Monitored assets", value: data.assets, icon: Server, view: "noc" },
    { label: "Availability", value: data.availability != null ? data.availability.toFixed(1) + "%" : "Unknown", icon: Crosshair, view: "noc" },
    { label: "Security alerts", value: data.security, icon: Shield, view: "soc" },
  ];
  const trend = new Map(data.trend.map(x => [new Date(x.date).getTime() + x.hour * 3_600_000, x.count]));
  const step = Math.ceil(data.hours / 42);
  const thisHour = Math.floor(new Date(data.now).getTime() / 3_600_000) * 3_600_000;
  const series = Array.from({ length: Math.ceil(data.hours / step) }, (_, i) => {
    const t = thisHour - (Math.ceil(data.hours / step) - i - 1) * step * 3_600_000;
    const count = Array.from({ length: step }, (_, j) => trend.get(t - j * 3_600_000) || 0).reduce((a, b) => a + b, 0);
    return { t, count };
  });
  const max = Math.max(1, ...series.map(x => x.count));
  return <>
    <div className="page-heading"><div><h1>Operations overview</h1><p>Security and infrastructure at a glance</p></div>
      <span className="muted last-update">Last event received {date(data.latestReceived)}</span></div>
    <section className="kpis" aria-label="Key metrics">{cards.map(({ label, value, icon: Icon, view }) =>
      <button className="metric-card" key={label} type="button" onClick={() => navigate(view, view === "alerts" ? { status: "Active" } : view === "soc" ? { hours } : {})}>
        <span><Icon size={17} />{label}</span><strong>{value}</strong>
      </button>)}</section>
    <div className="dashboard-grid">
      <Panel title="Alert volume" action={<span className="muted">Last {data.hours}h</span>}>
        {series.some(x => x.count > 0) ? <>
          <div className="chart" aria-label="Alert deliveries over time">{series.map(({ t, count }) =>
            <div key={t} title={date(new Date(t).toISOString()) + " · " + count + " alerts"}
              style={{ height: `${Math.max(3, count / max * 100)}%` }} />)}</div>
          <div className="chart-axis"><span>{date(new Date(series[0].t).toISOString())}</span><span>Now</span></div>
        </> : <State>No alerts in this time range.</State>}
      </Panel>
      <Panel title="Active alert severity">
        <div className="severity-list">{[4, 3, 2, 1, 0].map(level => {
          const count = data.severity.find(x => x.severity === level)?.count || 0;
          return <button type="button" key={level} onClick={() => navigate("alerts", { status: "Active", severity: String(level) })}>
            <Pill>{levels[level]}</Pill><div><span data-tone={levels[level].toLowerCase()} style={{ width: `${data.active ? count / data.active * 100 : 0}%` }} /></div><strong>{count}</strong>
          </button>;
        })}</div>
      </Panel>
      <Panel title="Asset health" action={<span className="muted">Status cutoff {date(data.freshness)}</span>}>
        <div className="health-grid">{["Healthy", "Problem", "Unknown", "Stale"].map(status =>
          <div key={status}><Pill>{status}</Pill><strong>{data.states.find(x => x.status === status)?.count || 0}</strong></div>)}</div>
      </Panel>
      <Panel title="Top affected assets">
        {data.top.length ? <div className="mini-list">{data.top.map(x => <button key={x.id} onClick={() => navigate("asset", { id: x.id })}>
          <span><Server size={15} />{x.name}</span><strong>{x.count}</strong></button>)}</div> : <State>No assets with active alerts.</State>}
      </Panel>
      <Panel title="Recent incidents" action={<Button size="sm" variant="ghost" onClick={() => navigate("incidents")}>View all</Button>}>
        {data.recentIncidents.length ? <div className="mini-list">{data.recentIncidents.map(x => <button key={x.id} onClick={() => navigate("incident", { id: x.id })}>
          <span>{x.title}</span><Pill>{x.status}</Pill></button>)}</div> : <State>No incidents have been created.</State>}
      </Panel>
      <Panel title="Integration health">
        {data.integrations.length ? <div className="mini-list">{data.integrations.map(x => <div key={x.id}>
          <span>{x.name}</span><small>{!x.lastReceived ? "Waiting for data" :
            new Date(x.lastReceived) < new Date(data.freshness) ? "Stale" : x.lastProcessed ? "Receiving" : "Queued"} · {date(x.lastReceived)}</small>
        </div>)}</div> : <State>No integrations configured.</State>}
      </Panel>
      <Panel title="AI usage today (UTC)" action={<Sparkles size={17} />}>
        <div className="health-grid"><div><span>Provider calls</span><strong>{data.ai.calls}</strong></div>
          <div><span>Estimated cost</span><strong>{data.ai.cost == null ? "Unknown" : "$" + data.ai.cost.toFixed(4)}</strong></div></div>
      </Panel>
    </div>
  </>;
}
const TriangleIcon = AlertTriangle;
