import { Activity, AlertTriangle, Crosshair, Server, Shield, Sparkles } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { type Incident, type Integration, type Navigate, date, levels, useRead } from "./api";
import { type DashboardLayout, type WidgetId, widgetAccess, widgetTitles } from "./dashboard-layout";
import { SourceWidget, sourceWidgets } from "./source-widgets";
import { chartIds } from "./chart-catalog";
import { GRAPH_WIDGET_IDS, type GraphWidgetId } from "./dashboard-graphs-model";
import { Panel, Pill, State } from "./shared";
import { IngressFlowWidget } from "./ingress-flow-widget";

const ConnectionsMap = dynamic(() => import("./connections-map").then(mod => mod.ConnectionsMap), {
  ssr: false,
  loading: () => <Panel title={widgetTitles.map}><State>Loading world map…</State></Panel>,
});
const CustomDashboard = dynamic(() => import("./custom-dashboard").then(mod => mod.CustomDashboard), {
  ssr: false,
  loading: () => <State>Loading dashboard layout…</State>,
});
const FirewallWidget = dynamic(() => import("./firewall").then(mod => mod.FirewallWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles.firewall}><State>Loading firewall widget…</State></Panel>,
});
const ProxyWidget = dynamic(() => import("./haproxy").then(mod => mod.ProxyWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles.haproxy}><State>Loading HAProxy widget…</State></Panel>,
});
const ChartWidget = dynamic(() => import("./chart-widget").then(mod => mod.ChartWidget), {
  ssr: false,
  loading: () => <State>Loading chart…</State>,
});
const DashboardGraphWidget = dynamic(() => import("./dashboard-graphs").then(mod => mod.DashboardGraphWidget), {
  ssr: false,
  loading: () => <State>Loading graph…</State>,
});
const KosmosHostHealthWidget = dynamic(() => import("./host-iso-widgets").then(mod => mod.KosmosHostHealthWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles["kosmos-host-health"]}><State>Loading host VM health…</State></Panel>,
});
const Iso27001ReadinessWidget = dynamic(() => import("./host-iso-widgets").then(mod => mod.Iso27001ReadinessWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles["iso27001-readiness"]}><State>Loading ISO 27001 readiness…</State></Panel>,
});
const HostCpuWidget = dynamic(() => import("./telemetry-widgets").then(mod => mod.HostCpuWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles["host-cpu"]}><State>Loading CPU monitor…</State></Panel>,
});
const HostRamWidget = dynamic(() => import("./telemetry-widgets").then(mod => mod.HostRamWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles["host-ram"]}><State>Loading memory monitor…</State></Panel>,
});
const HostDiskWidget = dynamic(() => import("./telemetry-widgets").then(mod => mod.HostDiskWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles["host-disk"]}><State>Loading disk monitor…</State></Panel>,
});
const HostIoWidget = dynamic(() => import("./telemetry-widgets").then(mod => mod.HostIoWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles["host-io"]}><State>Loading disk I/O…</State></Panel>,
});
const HostNetworkWidget = dynamic(() => import("./telemetry-widgets").then(mod => mod.HostNetworkWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles["host-network"]}><State>Loading bandwidth monitor…</State></Panel>,
});
const LogWriteRateWidget = dynamic(() => import("./telemetry-widgets").then(mod => mod.LogWriteRateWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles["log-write-rate"]}><State>Loading log write volume…</State></Panel>,
});
const DiskForecastWidget = dynamic(() => import("./telemetry-widgets").then(mod => mod.DiskForecastWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles["disk-forecast"]}><State>Forecasting disk capacity…</State></Panel>,
});
const FirewallPeakTrafficWidget = dynamic(() => import("./telemetry-widgets").then(mod => mod.FirewallPeakTrafficWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles["firewall-peak-traffic"]}><State>Loading peak traffic…</State></Panel>,
});
const IngressTrafficRankWidget = dynamic(() => import("./telemetry-widgets").then(mod => mod.IngressTrafficRankWidget), {
  ssr: false,
  loading: () => <Panel title={widgetTitles["ingress-traffic-rank"]}><State>Loading ingress rank…</State></Panel>,
});

type OverviewData = { now: string; freshness: string; hours: number; active: number; assets: number;
  availability?: number; security: number; openIncidents: number; latestReceived?: string;
  severity: { severity: number; count: number }[]; states: { status: string; count: number }[];
  trend: { date: string; hour: number; count: number }[];
  top: { id: string; name: string; count: number }[]; recentIncidents: Incident[];
  integrations: Integration[]; ai: { calls: number; cost: number | null } };

export function Overview({ hours, revision, navigate, admin, operate, mode }: {
  hours: string; revision: number; navigate: Navigate; admin: boolean; operate: boolean; mode?: string;
}) {
  const wallboard = useRef<HTMLDivElement>(null);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [wallboardSlide, setWallboardSlide] = useState<"all" | "flow" | "maps" | "kpis" | "trends" | "ops">("all");
  const [autoRotate, setAutoRotate] = useState(false);
  const { value: data, error, refresh } = useRead<OverviewData>("/overview?hours=" + encodeURIComponent(hours), revision);
  const preferences = useRead<DashboardLayout | null>("/overview/layout");

  useEffect(() => {
    if (mode !== "TV / Wallboard Mode" || !autoRotate) return;
    const order: ("flow" | "maps" | "kpis" | "trends" | "ops")[] = ["flow", "maps", "kpis", "trends", "ops"];
    const timer = window.setInterval(() => {
      setWallboardSlide(prev => {
        const idx = order.indexOf(prev as "flow" | "maps" | "kpis" | "trends" | "ops");
        return order[(idx + 1) % order.length];
      });
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [mode, autoRotate]);

  if (!data) return <State error={error} retry={refresh} />;
  if (preferences.value === undefined) return <State error={preferences.error} retry={preferences.refresh}>Loading dashboard layout…</State>;

  const canAdd = (id: WidgetId) => widgetAccess(id, operate, admin);
  const systemWidgets = Object.fromEntries(sourceWidgets.map(id => [id, canAdd(id) ?
    <SourceWidget id={id} hours={data.hours} revision={revision} navigate={navigate} /> :
    <Panel title={widgetTitles[id]}><State>Access restricted.</State></Panel>])) as Record<typeof sourceWidgets[number], ReactNode>;
  const chartWidgets = Object.fromEntries(chartIds.map(id => [id, canAdd(id) ?
    <ChartWidget id={id} hours={data.hours} /> :
    <Panel title={widgetTitles[id]}><State>Access restricted.</State></Panel>])) as Record<typeof chartIds[number], ReactNode>;
  const graphWidgets = Object.fromEntries(GRAPH_WIDGET_IDS.map(id => [id, canAdd(id) ?
    <DashboardGraphWidget id={id} hours={data.hours} revision={revision} /> :
    <Panel title={widgetTitles[id]}><State>Available to operators and administrators.</State></Panel>])) as Record<GraphWidgetId, ReactNode>;
  const investigate = (ip: string, firewall = "") => navigate("investigation", { ip, firewall, hours: String(data.hours) });
  const openFirewallIp = (ip: string) => navigate("firewall", { sourceIp: ip, hours: String(data.hours) });
  const mapNavProps = operate ? { investigate: (ip: string) => investigate(ip), openFirewallIp } : {};
  const widgets: Record<WidgetId, ReactNode> = {
    ...systemWidgets,
    ...chartWidgets,
    ...graphWidgets,
    firewall: operate ? <FirewallWidget hours={data.hours} revision={revision} investigate={investigate}
      openEvents={() => navigate("firewall", { hours: String(data.hours) })} /> :
      <Panel title={widgetTitles.firewall}><State>Available to operators and administrators.</State></Panel>,
    haproxy: operate ? <ProxyWidget hours={data.hours} revision={revision} investigate={investigate} /> :
      <Panel title={widgetTitles.haproxy}><State>Available to operators and administrators.</State></Panel>,
    incidents: <Metric id="incidents" value={data.openIncidents} icon={AlertTriangle} onClick={() => navigate("incidents")} />,
    "active-alerts": <Metric id="active-alerts" value={data.active} icon={Activity} onClick={() => navigate("alerts", { status: "Active" })} />,
    assets: <Metric id="assets" value={data.assets} icon={Server} onClick={() => navigate("noc")} />,
    availability: <Metric id="availability" value={data.availability != null ? data.availability.toFixed(1) + "%" : "Unknown"}
      icon={Crosshair} onClick={() => navigate("noc")} />,
    "security-alerts": <Metric id="security-alerts" value={data.security} icon={Shield} onClick={() => navigate("soc", { hours })} />,
    map: <ConnectionsMap hours={String(data.hours)} revision={revision} admin={admin} operate={operate} {...mapNavProps} />,
    "map-wazuh": <ConnectionsMap hours={String(data.hours)} revision={revision} admin={admin} operate={operate}
      lockedSource="wazuh" title={widgetTitles["map-wazuh"]} {...mapNavProps} />,
    "map-opnsense": operate
      ? <ConnectionsMap hours={String(data.hours)} revision={revision} admin={admin} operate={operate}
          lockedSource="opnsense" title={widgetTitles["map-opnsense"]} {...mapNavProps} />
      : <Panel title={widgetTitles["map-opnsense"]}><State>Available to operators and administrators.</State></Panel>,
    "map-haproxy": operate
      ? <ConnectionsMap hours={String(data.hours)} revision={revision} admin={admin} operate={operate}
          lockedSource="haproxy" title={widgetTitles["map-haproxy"]} {...mapNavProps} />
      : <Panel title={widgetTitles["map-haproxy"]}><State>Available to operators and administrators.</State></Panel>,
    "map-suricata": operate
      ? <ConnectionsMap hours={String(data.hours)} revision={revision} admin={admin} operate={operate}
          lockedSource="suricata" title={widgetTitles["map-suricata"]} {...mapNavProps} />
      : <Panel title={widgetTitles["map-suricata"]}><State>Available to operators and administrators.</State></Panel>,
    "map-sign-ins": admin
      ? <ConnectionsMap hours={String(data.hours)} revision={revision} admin={admin} operate={operate}
          lockedSource="sign-ins" title={widgetTitles["map-sign-ins"]} {...mapNavProps} />
      : <Panel title={widgetTitles["map-sign-ins"]}><State>Available to administrators.</State></Panel>,
    "map-other": <ConnectionsMap hours={String(data.hours)} revision={revision} admin={admin} operate={operate}
      lockedSource="other" title={widgetTitles["map-other"]} {...mapNavProps} />,
    "ingress-flow": <IngressFlowWidget hours={data.hours} revision={revision} navigate={navigate} operate={operate} />,
    trend: <Trend data={data} />,
    severity: <Panel title={widgetTitles.severity}>
      <div className="severity-list">{[4, 3, 2, 1, 0].map(level => {
        const count = data.severity.find(x => x.severity === level)?.count || 0;
        return <button type="button" key={level} onClick={() => navigate("alerts", { status: "Active", severity: String(level) })}>
          <Pill>{levels[level]}</Pill><div><span data-tone={levels[level].toLowerCase()} style={{ width: `${data.active ? count / data.active * 100 : 0}%` }} /></div><strong>{count}</strong>
        </button>;
      })}</div>
    </Panel>,
    health: <Panel title={widgetTitles.health} action={<span className="muted">Status cutoff {date(data.freshness)}</span>}>
      <div className="health-grid">{["Healthy", "Problem", "Unknown", "Stale"].map(status =>
        <div key={status}><Pill>{status}</Pill><strong>{data.states.find(x => x.status === status)?.count || 0}</strong></div>)}</div>
    </Panel>,
    "affected-assets": <Panel title={widgetTitles["affected-assets"]}>
      {data.top.length ? <div className="mini-list">{data.top.map(x => <button key={x.id} onClick={() => navigate("asset", { id: x.id })}>
        <span><Server size={15} />{x.name}</span><strong>{x.count}</strong></button>)}</div> : <State>No assets with active alerts.</State>}
    </Panel>,
    "recent-incidents": <Panel title={widgetTitles["recent-incidents"]} action={<Button size="sm" variant="ghost" onClick={() => navigate("incidents")}>View all</Button>}>
      {data.recentIncidents.length ? <div className="mini-list">{data.recentIncidents.map(x => <button key={x.id} onClick={() => navigate("incident", { id: x.id })}>
        <span>{x.title}</span><Pill>{x.status}</Pill></button>)}</div> : <State>No incidents have been created.</State>}
    </Panel>,
    integrations: <Panel title={widgetTitles.integrations}>
      {data.integrations.length ? <div className="mini-list">{data.integrations.map(x => <div key={x.id}>
        <span>{x.name}</span><small>{!x.lastReceived ? "Waiting for data" :
          new Date(x.lastReceived) < new Date(data.freshness) ? "Stale" : x.lastProcessed ? "Receiving" : "Queued"} · {date(x.lastReceived)}</small>
      </div>)}</div> : <State>No integrations configured.</State>}
    </Panel>,
    ai: <Panel title={widgetTitles.ai} action={<Sparkles size={17} />}>
      <div className="health-grid"><div><span>Provider calls</span><strong>{data.ai.calls}</strong></div>
        <div><span>Estimated cost</span><strong>{data.ai.cost == null ? "Unknown" : "$" + data.ai.cost.toFixed(4)}</strong></div></div>
    </Panel>,
    "kosmos-host-health": operate
      ? <KosmosHostHealthWidget revision={revision} />
      : <Panel title={widgetTitles["kosmos-host-health"]}><State>Available to operators and administrators.</State></Panel>,
    "iso27001-readiness": operate
      ? <Iso27001ReadinessWidget revision={revision} navigate={navigate} />
      : <Panel title={widgetTitles["iso27001-readiness"]}><State>Available to operators and administrators.</State></Panel>,
    "host-cpu": operate
      ? <HostCpuWidget revision={revision} />
      : <Panel title={widgetTitles["host-cpu"]}><State>Available to operators and administrators.</State></Panel>,
    "host-ram": operate
      ? <HostRamWidget revision={revision} />
      : <Panel title={widgetTitles["host-ram"]}><State>Available to operators and administrators.</State></Panel>,
    "host-disk": operate
      ? <HostDiskWidget revision={revision} />
      : <Panel title={widgetTitles["host-disk"]}><State>Available to operators and administrators.</State></Panel>,
    "host-io": operate
      ? <HostIoWidget revision={revision} />
      : <Panel title={widgetTitles["host-io"]}><State>Available to operators and administrators.</State></Panel>,
    "host-network": operate
      ? <HostNetworkWidget revision={revision} />
      : <Panel title={widgetTitles["host-network"]}><State>Available to operators and administrators.</State></Panel>,
    "log-write-rate": operate
      ? <LogWriteRateWidget revision={revision} />
      : <Panel title={widgetTitles["log-write-rate"]}><State>Available to operators and administrators.</State></Panel>,
    "disk-forecast": operate
      ? <DiskForecastWidget revision={revision} />
      : <Panel title={widgetTitles["disk-forecast"]}><State>Available to operators and administrators.</State></Panel>,
    "firewall-peak-traffic": operate
      ? <FirewallPeakTrafficWidget revision={revision} openEvents={() => navigate("firewall", { hours })} />
      : <Panel title={widgetTitles["firewall-peak-traffic"]}><State>Available to operators and administrators.</State></Panel>,
    "ingress-traffic-rank": operate
      ? <IngressTrafficRankWidget hours={data.hours} revision={revision} navigate={navigate} investigate={ip => navigate("investigation", { ip, hours })} />
      : <Panel title={widgetTitles["ingress-traffic-rank"]}><State>Available to operators and administrators.</State></Panel>,
  };

  if (mode === "TV / Wallboard Mode") return <div ref={wallboard} className="noc-wallboard stack">
    <div className="page-heading"><div><h1>NOC Wallboard</h1><p>Last event received {date(data.latestReceived)}</p></div>
      <div className="actions">
        <Button type="button" size="sm" variant={wallboardSlide === "all" ? "secondary" : "outline"} onClick={() => { setAutoRotate(false); setWallboardSlide("all"); }}>All</Button>
        <Button type="button" size="sm" variant={wallboardSlide === "flow" ? "secondary" : "outline"} onClick={() => setWallboardSlide("flow")}>Flow</Button>
        <Button type="button" size="sm" variant={wallboardSlide === "maps" ? "secondary" : "outline"} onClick={() => setWallboardSlide("maps")}>Maps</Button>
        <Button type="button" size="sm" variant={wallboardSlide === "kpis" ? "secondary" : "outline"} onClick={() => setWallboardSlide("kpis")}>KPIs</Button>
        <Button type="button" size="sm" variant={wallboardSlide === "trends" ? "secondary" : "outline"} onClick={() => setWallboardSlide("trends")}>Trends</Button>
        <Button type="button" size="sm" variant={wallboardSlide === "ops" ? "secondary" : "outline"} onClick={() => setWallboardSlide("ops")}>Operations</Button>
        <Button type="button" size="sm" variant={autoRotate ? "secondary" : "outline"} onClick={() => {
          setAutoRotate(on => {
            if (!on && wallboardSlide === "all") setWallboardSlide("flow");
            return !on;
          });
        }}>{autoRotate ? "Stop rotate" : "Auto-rotate"}</Button>
        <Button variant="outline" onClick={() => {
          const action = document.fullscreenElement ? document.exitFullscreen() : wallboard.current?.requestFullscreen();
          setFullscreenError(!action);
          void action?.catch(() => setFullscreenError(true));
        }}>Toggle fullscreen</Button>
      </div>
    </div>
    {fullscreenError && <p role="status">Fullscreen is unavailable in this browser.</p>}
    {(wallboardSlide === "all" || wallboardSlide === "kpis") && (
      <div className="kpis">{widgets.assets}{widgets.availability}{widgets["active-alerts"]}{widgets.incidents}</div>
    )}
    {(wallboardSlide === "all" || wallboardSlide === "flow") && widgets["ingress-flow"]}
    {wallboardSlide === "maps" && (
      <div className="noc-maps-grid">
        {widgets["map-wazuh"]}
        {operate && widgets["map-opnsense"]}
        {operate && widgets["map-haproxy"]}
        {widgets["map-other"]}
      </div>
    )}
    {wallboardSlide === "all" && (
      <div className="detail-grid">{widgets.health}{widgets.trend}{widgets["affected-assets"]}{widgets["recent-incidents"]}</div>
    )}
    {wallboardSlide === "kpis" && (
      <div className="detail-grid">{widgets.health}{widgets.severity}</div>
    )}
    {wallboardSlide === "trends" && (
      <div className="detail-grid">{widgets.trend}{widgets["affected-assets"]}</div>
    )}
    {wallboardSlide === "ops" && (
      <div className="detail-grid">{widgets["recent-incidents"]}{widgets.integrations}</div>
    )}
  </div>;

  if (mode === "NOC Dashboard") return <div className="stack">
    <div className="page-heading"><div><h1>NOC Dashboard</h1><p>Infrastructure health and active operations</p></div></div>
    <div className="kpis">{widgets.assets}{widgets.availability}{widgets["active-alerts"]}{widgets.incidents}</div>
    {widgets["ingress-flow"]}
    <div className="noc-maps-grid" aria-label="Connection origin maps by source">
      {widgets["map-wazuh"]}
      {operate && widgets["map-opnsense"]}
      {operate && widgets["map-haproxy"]}
      {widgets["map-other"]}
    </div>
    <div className="detail-grid">{widgets.health}{widgets.trend}{widgets.integrations}{widgets["affected-assets"]}</div>
  </div>;

  return <>
    <div className="page-heading overview-heading"><div><h1>{mode === "Overview" ? "NOC Overview" : mode || "Operations overview"}</h1>
      <p>Security and infrastructure at a glance</p></div>
      <span className="muted last-update">Last event received {date(data.latestReceived)}</span></div>
    <CustomDashboard initialLayout={preferences.value} widgets={widgets} canAdd={canAdd} startEditing={mode === "Custom Dashboard"} />
  </>;
}

function Metric({ id, value, icon: Icon, onClick }: {
  id: WidgetId; value: number | string; icon: typeof Activity; onClick: () => void;
}) {
  return <button className="metric-card" type="button" onClick={onClick}>
    <span><Icon size={17} />{widgetTitles[id]}</span><strong>{value}</strong>
  </button>;
}

function Trend({ data }: { data: OverviewData }) {
  const trend = new Map(data.trend.map(x => [new Date(x.date).getTime() + x.hour * 3_600_000, x.count]));
  const step = Math.ceil(data.hours / 42);
  const thisHour = Math.floor(new Date(data.now).getTime() / 3_600_000) * 3_600_000;
  const series = Array.from({ length: Math.ceil(data.hours / step) }, (_, i) => {
    const t = thisHour - (Math.ceil(data.hours / step) - i - 1) * step * 3_600_000;
    const count = Array.from({ length: step }, (_, j) => trend.get(t - j * 3_600_000) || 0).reduce((a, b) => a + b, 0);
    return { t, count };
  });
  const max = Math.max(1, ...series.map(x => x.count));
  return <Panel title={widgetTitles.trend} action={<span className="muted">Last {data.hours}h</span>}>
    {series.some(x => x.count > 0) ? <>
      <div className="chart" aria-label="Alert deliveries over time">{series.map(({ t, count }) =>
        <div key={t} title={date(new Date(t).toISOString()) + " · " + count + " alerts"}
          style={{ height: `${Math.max(3, count / max * 100)}%` }} />)}</div>
      <div className="chart-axis"><span>{date(new Date(series[0].t).toISOString())}</span><span>Now</span></div>
    </> : <State>No alerts in this time range.</State>}
  </Panel>;
}
