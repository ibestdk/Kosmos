import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { geoCentroid, geoContains, geoGraticule10, geoNaturalEarth1, geoPath, type GeoProjection } from "d3-geo";
import { alpha2ToNumeric, numericToAlpha2 } from "i18n-iso-countries";
import { Check, Copy, Minus, Pause, Play, Plus, RotateCcw, Search, ShieldAlert, X } from "lucide-react";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import atlas from "world-atlas/countries-110m.json";
import { copyToClipboard } from "./clipboard";
import { notifySuccess } from "./toast";
import { Country } from "./country";
import { Button } from "@/components/ui/button";
import { useRead } from "./api";
import { Panel, State } from "./shared";
import {
  DEFAULT_MAP_VIEWPORT,
  MAX_MAP_ZOOM,
  MIN_MAP_ZOOM,
  clampMapViewport,
  panMapBy,
  screenToMapPoint,
  zoomMapAtPoint,
  type MapViewport,
} from "./map-viewport";
import {
  COUNTRY_ANCHOR_OVERRIDES,
  THAILAND_COORDS,
  arcToneColor,
  pointOnQuadratic,
  quadraticControlPoint,
} from "./map-arcs";
import { MAP_SOURCES, type MapSource } from "./map-sources";
import { computeSurgeIntensity, useLivePulse } from "./use-live-pulse";
import { computeBarPct, wellKnownPortService } from "./dashboard-graphs-model";

export type { MapSource };

const topology = atlas as unknown as Topology<{ countries: GeometryCollection<{ name: string }> }>;
const world = feature(topology, topology.objects.countries);
const sphere = { type: "Sphere" } as const;
const graticule = geoGraticule10();
const countryNames = new Intl.DisplayNames(["en"], { type: "region" });
type CountryRow = { country: string; count: number };
type Insight = { unique: number; geoRulesConfigured: boolean; mappedAddressLimit: number;
  ports: { port: number; count: number }[]; hosts: { key: string; count: number; country?: string | null }[];
  comparison?: { beforeFrom: string; beforeUntil: string; afterFrom: string; afterUntil: string;
    before: { action: string; count: number }[]; after: { action: string; count: number }[] } };
type Origins = Partial<Insight> & { countries: CountryRow[]; total: number; unknown: number; geoIpConfigured: boolean; maxMindAttribution: boolean; dbIpAttribution: boolean };
type CountryIpItem = { ip: string; count: number; blocked: number; errors: number; lastSeen: string };
type CountryIpsResponse = { source: string; country: string; hours: number; totalMatchedIps: number; items: CountryIpItem[] };
type HoveredCountry = { id: string; code?: string; name: string; count: number; x: number; y: number };

export function ConnectionsMap({
  hours,
  revision,
  admin,
  operate,
  lockedSource,
  title,
  investigate,
  openFirewallIp,
}: {
  hours: string;
  revision: number;
  admin: boolean;
  operate: boolean;
  lockedSource?: MapSource;
  title?: string;
  investigate?: (ip: string) => void;
  openFirewallIp?: (ip: string) => void;
}) {
  const [source, setSource] = useState<MapSource>(lockedSource ?? "wazuh");
  const [action, setAction] = useState("all");
  const [category, setCategory] = useState("all");
  const [policyInput, setPolicyInput] = useState("");
  const [policyAt, setPolicyAt] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [copiedIp, setCopiedIp] = useState<string | null>(null);
  const { surging, pulseCount } = useLivePulse(revision);
  const tabs = [MAP_SOURCES.wazuh];
  if (operate) {
    tabs.push(MAP_SOURCES.opnsense, MAP_SOURCES.haproxy, MAP_SOURCES.suricata);
  }
  if (admin) tabs.push(MAP_SOURCES["sign-ins"]);
  tabs.push(MAP_SOURCES.other);

  const effectiveSource = lockedSource ?? source;
  const active = tabs.find(tab => tab.id === effectiveSource) ?? MAP_SOURCES[effectiveSource];
  const { value, error, refresh } = useRead<Origins>(
    (active.id === "opnsense" ? "/overview/connections/opnsense?" + new URLSearchParams({
      hours, action, category, ...(policyAt ? { policyAt } : {}),
    }) : "/overview/connections?" + new URLSearchParams({ source: active.id, hours })), revision,
  );
  const drilldown = useRead<CountryIpsResponse>(
    selected ? "/overview/connections/country-ips?" + new URLSearchParams({ source: active.id, country: selected, hours, limit: "8" }) : null,
    revision,
  );
  const drilldownItems = Array.isArray(drilldown.value?.items) ? drilldown.value.items : null;
  const copyIp = useCallback((ip: string) => {
    void copyToClipboard(ip).then(ok => {
      if (ok) {
        setCopiedIp(ip);
        notifySuccess(`Copied ${ip}`);
        window.setTimeout(() => setCopiedIp(cur => (cur === ip ? null : cur)), 1600);
      }
    });
  }, []);
  const countries = Array.isArray(value?.countries) ? value.countries : undefined;
  const totalCount = typeof value?.total === "number" ? value.total : null;
  const unknownCount = typeof value?.unknown === "number" ? value.unknown : 0;
  const mapped = useMemo(() => new Map((countries ?? []).flatMap(country => {
    const id = alpha2ToNumeric(country.country);
    return id ? [[id, country] as const] : [];
  })), [countries]);
  const current = countries?.find(row => row.country === selected);
  const largest = countries?.[0]?.count || 1;

  function changeSource(next: MapSource) {
    setSource(next);
    setSelected(null);
  }

  const panelTitle = title ?? "Connection origins";
  const mapAriaLabel = lockedSource
    ? `World map of ${active.label} connection origins by country`
    : "World map of connection origins by country";

  const opnsensePolicyForm = (
    <>
      <form className="actions" onSubmit={event => { event.preventDefault(); const parsed = new Date(policyInput);
        if (!Number.isNaN(parsed.valueOf())) setPolicyAt(parsed.toISOString()); }}>
        <label>Policy enabled at (browser local time) <input type="datetime-local" value={policyInput} onChange={event => setPolicyInput(event.target.value)} required /></label>
        <Button size="sm" type="submit">Compare before / after</Button>
        {policyAt && <Button size="sm" variant="ghost" type="button" onClick={() => setPolicyAt("")}>Clear</Button>}
      </form>
      {value?.comparison && <p className="muted">All inbound events; the policy time is supplied by you and is not independently verified. Results depend on retained logs.<br />Before {new Date(value.comparison.beforeFrom).toLocaleString()} – {new Date(value.comparison.beforeUntil).toLocaleString()} · {value.comparison.before.map(x => x.action + " " + x.count.toLocaleString()).join(", ") || "No events"}<br />
        After {new Date(value.comparison.afterFrom).toLocaleString()} – {new Date(value.comparison.afterUntil).toLocaleString()} · {value.comparison.after.map(x => x.action + " " + x.count.toLocaleString()).join(", ") || "No events"}</p>}
    </>
  );

  return <Panel title={panelTitle} action={<span className="muted">Last {hours}h</span>}>
    <div className="connections-map" data-map-source={active.id}>
      <div className="connection-map-toolbar">
        <div className="connection-map-filters" aria-label={lockedSource ? `${active.label} data source` : "Connection data sources"}>
          {lockedSource ? (
            <span className="connection-source-badge" data-tone={active.tone}>{active.badge}</span>
          ) : tabs.length > 1 ? tabs.map(tab =>
            <Button key={tab.id} size="sm" variant={active.id === tab.id ? "secondary" : "ghost"}
              aria-pressed={active.id === tab.id} onClick={() => changeSource(tab.id)}>{tab.label}</Button>
          ) : <span className="muted">Wazuh source IPs</span>}
        </div>
        <div className="connection-map-meta">
          <span
            className={`noc-live-pill${surging ? " is-surging" : ""}`}
            title={pulseCount > 0 ? `${pulseCount} live SignalR updates received` : "Live SignalR telemetry stream"}
          >
            <i aria-hidden="true" />
            {surging ? "Live · Surge" : "Live"}
          </span>
          {active.id === "opnsense" && <Button size="sm" variant="outline" onClick={refresh}>Refresh</Button>}
          {totalCount !== null && <span className="connection-map-total"><strong>{totalCount.toLocaleString()}</strong> {active.noun}</span>}
        </div>
      </div>
      {active.id === "opnsense" && <div className="stack">
        <div className="connection-map-filters" aria-label="Firewall action">
          {["all", "Passed", "Blocked"].map(item => <Button key={item} size="sm" variant={action === item ? "secondary" : "ghost"}
            aria-pressed={action === item} onClick={() => { setAction(item); setCategory("all"); setSelected(null); }}>{item === "all" ? "All" : item}</Button>)}
          <Button size="sm" variant={category === "geoip" ? "secondary" : "outline"} aria-pressed={category === "geoip"}
            onClick={() => { setCategory(category === "geoip" ? "all" : "geoip"); setAction("all"); }}>GeoIP Blocked</Button>
          <Button size="sm" variant={category === "ioc" ? "secondary" : "outline"} aria-pressed={category === "ioc"}
            onClick={() => { setCategory(category === "ioc" ? "all" : "ioc"); setAction("all"); }}>IOC Blocked</Button>
        </div>
        {category === "geoip" && !value?.geoRulesConfigured && <p className="muted">Configure OPNsense GeoIP blocking rule IDs to use this filter.</p>}
        {category === "ioc" && <p className="muted">Blocked source IPs matched against the current KOSMOS indicator list. A match does not identify the blocking rule.</p>}
        {value && typeof value.unique === "number" && (() => {
          const topPorts = (value.ports ?? []).slice(0, 8);
          const topHosts = (value.hosts ?? []).slice(0, 8);
          const maxPortCount = Math.max(1, ...topPorts.map(p => p.count));
          const totalPortCount = Math.max(1, topPorts.reduce((sum, p) => sum + p.count, 0));
          const maxHostCount = Math.max(1, ...topHosts.map(h => h.count));
          const totalHostCount = Math.max(1, topHosts.reduce((sum, h) => sum + h.count, 0));
          const avgPerIp = value.unique > 0 && totalCount !== null ? totalCount / value.unique : null;
          const activeFilterLabel = category === "geoip" ? "GeoIP Blocked" : category === "ioc" ? "IOC Blocked" : action === "all" ? "All actions" : action;
          return (
            <div className="connection-insights-grid" aria-label="OPNsense connection summary">
              <div className="insight-card insight-card-kpi">
                <div className="insight-card-head">
                  <span className="insight-card-title">Unique source IPs</span>
                  <span className="insight-filter-pill">{activeFilterLabel}</span>
                </div>
                <strong className="insight-kpi-value">{value.unique.toLocaleString()}</strong>
                <div className="insight-kpi-meta">
                  <div>
                    <span>Avg / source IP</span>
                    <strong>{avgPerIp !== null ? avgPerIp.toLocaleString(undefined, { maximumFractionDigits: 1 }) : "—"}</strong>
                  </div>
                  <div>
                    <span>Top ports tracked</span>
                    <strong>{topPorts.length}</strong>
                  </div>
                  <div>
                    <span>Top hosts tracked</span>
                    <strong>{topHosts.length}</strong>
                  </div>
                </div>
              </div>

              <div className="insight-card">
                <div className="insight-card-head">
                  <span className="insight-card-title">Top destination ports</span>
                  <span className="muted">{topPorts.length ? `Top ${topPorts.length}` : "No ports"}</span>
                </div>
                {topPorts.length ? (
                  <ul className="insight-rank-list" aria-label="Top destination ports">
                    {topPorts.map(row => {
                      const service = wellKnownPortService(row.port);
                      const share = Math.round((row.count / totalPortCount) * 1000) / 10;
                      return (
                        <li key={row.port} className="insight-rank-row">
                          <div className="insight-rank-main">
                            <span className="insight-port-badge">{row.port}</span>
                            {service && <span className="insight-service-tag">{service}</span>}
                          </div>
                          <div className="insight-rank-nums">
                            <strong>{row.count.toLocaleString()}</strong>
                            <small>{share}%</small>
                          </div>
                          <div className="insight-rank-track" aria-hidden="true">
                            <span className="insight-rank-bar insight-rank-bar-port" style={{ width: `${computeBarPct(row.count, maxPortCount)}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="muted">No destination port traffic in this range.</p>}
              </div>

              <div className="insight-card">
                <div className="insight-card-head">
                  <span className="insight-card-title">Top destination hosts (IP)</span>
                  <span className="muted">{topHosts.length ? `Top ${topHosts.length}` : "No hosts"}</span>
                </div>
                {topHosts.length ? (
                  <ul className="insight-rank-list" aria-label="Top destination hosts (IP)">
                    {topHosts.map(row => {
                      const share = Math.round((row.count / totalHostCount) * 1000) / 10;
                      return (
                        <li key={row.key} className="insight-rank-row insight-rank-row-host">
                          <div className="insight-rank-main">
                            <Country code={row.country} flagOnly unknown="" />
                            <code className="insight-host-ip" title={row.key}>{row.key}</code>
                          </div>
                          <div className="insight-rank-nums">
                            <strong>{row.count.toLocaleString()}</strong>
                            <small>{share}%</small>
                            {investigate && (
                              <button
                                type="button"
                                className="insight-host-action"
                                title={`Investigate ${row.key}`}
                                aria-label={`Investigate ${row.key}`}
                                onClick={() => investigate(row.key)}
                              >
                                <Search size={12} />
                              </button>
                            )}
                          </div>
                          <div className="insight-rank-track" aria-hidden="true">
                            <span className="insight-rank-bar insight-rank-bar-host" style={{ width: `${computeBarPct(row.count, maxHostCount)}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="muted">No destination hosts in this range.</p>}
              </div>
            </div>
          );
        })()}
        {lockedSource ? (
          <details className="connection-policy-details">
            <summary>Policy before / after comparison</summary>
            {opnsensePolicyForm}
          </details>
        ) : opnsensePolicyForm}
      </div>}
      {error ? <State error={error} retry={refresh} /> : <div className="connection-map-grid">
        <div className={`connection-map-visual${surging ? " is-surging" : ""}`}>
          <WorldMap mapped={mapped} selected={selected} onSelect={setSelected} label={mapAriaLabel} surgeSignal={revision} />
          <div className="connection-map-caption">
            <span className="connection-map-selection">{current ? <><Country code={current.country} /> · <strong>{current.count.toLocaleString()}</strong></> : "Drag to pan · scroll or use controls to zoom"}</span>
            <span className="connection-map-legend-wrap">
              <span className="map-legend" aria-hidden="true"><span>Low</span><i /><span>High</span></span>
              <span className="muted">{value?.maxMindAttribution && <>GeoLite2 by <a href="https://www.maxmind.com">MaxMind</a> · </>}{value?.dbIpAttribution && <>
                <a href="https://db-ip.com/">IP Geolocation by DB-IP</a> · </>
              }Natural Earth</span>
            </span>
          </div>
        </div>
        <div className="connection-map-ranking">
          <h3>Origin countries</h3>
          {!value ? <span role="status" className="muted">Loading connection origins…</span> : countries?.length ?
            <ul className="connection-country-list">{countries.map(row => <li key={row.country}>
              <button type="button" aria-pressed={selected === row.country} onClick={() => setSelected(selected === row.country ? null : row.country)}>
                <span><Country code={row.country} /></span><strong>{row.count.toLocaleString()}</strong>
                <span className="connection-country-track" aria-hidden>
                  <span className="connection-country-bar" style={{ width: (row.count / largest * 100) + "%" }} />
                </span>
              </button>
            </li>)}</ul> : <p className="muted">{totalCount ? "No country information available." : "No events in this time range."}</p>}
          {totalCount !== null && <div className="connection-map-unknown">
            <div><span>{active.id === "sign-ins" ? "Unknown origin" : "Unknown or beyond top 1,000 IPs"}</span><strong>{unknownCount.toLocaleString()}</strong></div>
            {value?.geoIpConfigured === false && <p>Configure GeoIP to locate source IPs.</p>}
          </div>}
        </div>
      </div>}
      {selected && (
        <div className="connection-country-drilldown" role="region" aria-label={`Top source IPs in ${countryName(selected)}`}>
          <div className="connection-drilldown-head">
            <div className="connection-drilldown-title">
              <Country code={selected} />
              <span className="muted">
                · Top source IPs ({active.label})
                {typeof drilldown.value?.totalMatchedIps === "number" ? ` · ${drilldown.value.totalMatchedIps.toLocaleString()} matched` : ""}
              </span>
            </div>
            <Button type="button" size="icon-xs" variant="ghost" aria-label="Close country IP drill-down" onClick={() => setSelected(null)}>
              <X size={13} />
            </Button>
          </div>
          {drilldown.error ? (
            <p className="muted">{drilldown.error}</p>
          ) : !drilldownItems ? (
            <p className="muted" role="status">Loading top source IPs for {countryName(selected)}…</p>
          ) : drilldownItems.length === 0 ? (
            <p className="muted">No source IPs matched {countryName(selected)} in this window.</p>
          ) : (
            <ul className="connection-ip-list">
              {drilldownItems.map(item => (
                <li key={item.ip} className="connection-ip-row">
                  <div className="connection-ip-main">
                    <code className="connection-ip-addr">{item.ip}</code>
                    <span className="connection-ip-count"><strong>{item.count.toLocaleString()}</strong> events</span>
                    {item.blocked > 0 && <span className="connection-ip-tag" data-tone="warn">{item.blocked.toLocaleString()} blocked</span>}
                    {item.errors > 0 && <span className="connection-ip-tag" data-tone="err">{item.errors.toLocaleString()} {active.id === "haproxy" ? "5xx" : "high/err"}</span>}
                  </div>
                  <div className="connection-ip-actions">
                    <Button type="button" size="xs" variant="ghost" aria-label={`Copy ${item.ip}`} onClick={() => copyIp(item.ip)}>
                      {copiedIp === item.ip ? <Check size={12} /> : <Copy size={12} />}
                      {copiedIp === item.ip ? "Copied" : "Copy"}
                    </Button>
                    {operate && openFirewallIp && (active.id === "opnsense" || active.id === "haproxy" || active.id === "suricata") && (
                      <Button type="button" size="xs" variant="outline" onClick={() => openFirewallIp(item.ip)}>
                        <ShieldAlert size={12} />
                        Firewall
                      </Button>
                    )}
                    {operate && investigate && (
                      <Button type="button" size="xs" variant="secondary" onClick={() => investigate(item.ip)}>
                        <Search size={12} />
                        Investigate
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  </Panel>;
}

export function countryName(code: string) {
  return countryNames.of(code) || code;
}

export function WorldMap({ mapped, selected, onSelect, label = "World map of connection origins by country", surgeSignal = 0 }: {
  mapped: Map<string, CountryRow>; selected: string | null; onSelect: (country: string | null) => void; label?: string; surgeSignal?: number;
}) {
  const element = useRef<HTMLCanvasElement>(null);
  const projectionRef = useRef<GeoProjection | null>(null);
  const [viewport, setViewport] = useState<MapViewport>(DEFAULT_MAP_VIEWPORT);
  const viewportRef = useRef<MapViewport>(viewport);
  const [hovered, setHovered] = useState<HoveredCountry | null>(null);
  const [dragging, setDragging] = useState(false);
  const [arcsPaused, setArcsPaused] = useState(false);
  const surgeUntilRef = useRef(0);
  const prevSurgeRef = useRef(surgeSignal);
  const mappedRef = useRef(mapped);
  const selectedRef = useRef(selected);
  const hoveredRef = useRef(hovered);
  const arcsPausedRef = useRef(arcsPaused);
  const rebuildRef = useRef<(() => void) | null>(null);
  const syncLoopRef = useRef<(() => void) | null>(null);
  const drag = useRef<{ pointerId: number; startX: number; startY: number; origin: MapViewport; moved: boolean } | null>(null);

  useEffect(() => {
    if (surgeSignal > prevSurgeRef.current) {
      surgeUntilRef.current = performance.now() + 2400;
    }
    prevSurgeRef.current = surgeSignal;
  }, [surgeSignal]);

  useEffect(() => {
    mappedRef.current = mapped;
    selectedRef.current = selected;
    viewportRef.current = viewport;
    hoveredRef.current = hovered;
    rebuildRef.current?.();
  }, [mapped, selected, viewport, hovered]);

  useEffect(() => {
    arcsPausedRef.current = arcsPaused;
    syncLoopRef.current?.();
  }, [arcsPaused]);

  const hitTest = useCallback((clientX: number, clientY: number) => {
    const canvas = element.current;
    const projection = projectionRef.current;
    if (!canvas || !projection?.invert) return null;
    const bounds = canvas.getBoundingClientRect();
    const localX = clientX - bounds.left;
    const localY = clientY - bounds.top;
    const [mapX, mapY] = screenToMapPoint(localX, localY, viewportRef.current);
    const coordinate = projection.invert([mapX, mapY]);
    if (!coordinate) return null;
    const match = world.features.find(country => geoContains(country, coordinate));
    if (!match) return null;
    const id = String(match.id);
    const row = mapped.get(id);
    const alpha2 = row?.country ?? numericToAlpha2(id);
    const name = alpha2 ? countryName(alpha2) : match.properties?.name || "Unknown";
    return { id, code: alpha2, name, count: row?.count ?? 0, x: localX, y: localY };
  }, [mapped]);

  const zoomBy = useCallback((factor: number, focal?: [number, number]) => {
    const canvas = element.current;
    if (!canvas) return;
    const { width, height } = canvas.getBoundingClientRect();
    const [fx, fy] = focal ?? [width / 2, height / 2];
    setViewport(current => zoomMapAtPoint(current, current.scale * factor, fx, fy, width, height));
  }, []);

  const resetView = useCallback(() => {
    setViewport(DEFAULT_MAP_VIEWPORT);
  }, []);

  useEffect(() => {
    const canvas = element.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      const { left, top, width, height } = canvas.getBoundingClientRect();
      const factor = event.deltaY < 0 ? 1.22 : 1 / 1.22;
      const current = viewportRef.current;
      const next = zoomMapAtPoint(current, current.scale * factor, event.clientX - left, event.clientY - top, width, height);
      if (next.scale !== current.scale || current.scale > 1) {
        event.preventDefault();
        setViewport(next);
      }
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    const canvas = element.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    type RenderedArc = {
      code: string;
      x0: number;
      y0: number;
      cx: number;
      cy: number;
      x1: number;
      y1: number;
      ratio: number;
      highlighted: boolean;
      dimmed: boolean;
      phase: number;
      speed: number;
    };

    const baseCanvas = document.createElement("canvas");
    const baseCtx = baseCanvas.getContext("2d");
    let rafId = 0;
    let arcs: RenderedArc[] = [];
    let thPoint: [number, number] | null = null;
    let currentScale = 1;
    let currentTx = 0;
    let currentTy = 0;
    let currentRatio = 1;
    let currentW = 0;
    let currentH = 0;

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    function paintFrame(nowMs: number) {
      if (!canvas || !context || !baseCtx || currentW < 16 || currentH < 16) return;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(baseCanvas, 0, 0);

      if (!thPoint) return;
      const strokeScale = 1 / Math.pow(currentScale, 0.72);
      const [tx, ty] = thPoint;

      context.save();
      context.setTransform(currentRatio, 0, 0, currentRatio, 0, 0);
      context.translate(currentTx, currentTy);
      context.scale(currentScale, currentScale);

      // Draw curved arcs from each origin country into Thailand
      for (const arc of arcs) {
        const col = arcToneColor(arc.ratio, arc.highlighted);
        const alpha = arc.dimmed ? 0.16 : arc.highlighted ? 0.96 : 0.72;

        // Soft outer glow
        context.save();
        context.beginPath();
        context.moveTo(arc.x0, arc.y0);
        context.quadraticCurveTo(arc.cx, arc.cy, arc.x1, arc.y1);
        context.strokeStyle = col;
        context.globalAlpha = alpha * 0.28;
        context.lineWidth = (arc.highlighted ? 4.4 : 3.0) * strokeScale;
        context.stroke();

        // Crisp curved gradient arc
        const grad = context.createLinearGradient(arc.x0, arc.y0, arc.x1, arc.y1);
        grad.addColorStop(0, col);
        grad.addColorStop(0.75, "#38bdf8");
        grad.addColorStop(1, "#e0f2fe");
        context.beginPath();
        context.moveTo(arc.x0, arc.y0);
        context.quadraticCurveTo(arc.cx, arc.cy, arc.x1, arc.y1);
        context.strokeStyle = grad;
        context.globalAlpha = alpha;
        context.lineWidth = (arc.highlighted ? 1.9 : 1.15 + arc.ratio * 0.6) * strokeScale;
        context.stroke();

        // Origin beacon dot
        context.beginPath();
        context.arc(arc.x0, arc.y0, (arc.highlighted ? 3.2 : 2.2) * strokeScale, 0, Math.PI * 2);
        context.fillStyle = col;
        context.globalAlpha = alpha;
        context.fill();

        // Animated comet gliding from origin country -> Thailand
        if (!arc.dimmed) {
          const paused = prefersReducedMotion || arcsPausedRef.current;
          const t = paused
            ? 0.58
            : (nowMs * arc.speed + arc.phase) % 1;
          const tailSteps = 6;
          for (let s = tailSteps; s >= 1; s--) {
            const tt = t - s * 0.016;
            if (tt < 0) continue;
            const [px, py] = pointOnQuadratic(arc.x0, arc.y0, arc.cx, arc.cy, arc.x1, arc.y1, tt);
            context.beginPath();
            context.arc(px, py, (2.6 - s * 0.3) * strokeScale, 0, Math.PI * 2);
            context.fillStyle = col;
            context.globalAlpha = ((tailSteps - s + 1) / (tailSteps + 1)) * 0.65;
            context.fill();
          }
          const [hx, hy] = pointOnQuadratic(arc.x0, arc.y0, arc.cx, arc.cy, arc.x1, arc.y1, t);
          context.beginPath();
          context.arc(hx, hy, (arc.highlighted ? 3.5 : 2.6) * strokeScale, 0, Math.PI * 2);
          context.fillStyle = "#ffffff";
          context.globalAlpha = 0.95;
          context.fill();
        }
        context.restore();
      }

      // Pulsing destination hub beacon on Thailand (Bangkok) + SignalR live arrival shockwave
      const paused = prefersReducedMotion || arcsPausedRef.current;
      const pulse = paused ? 0.35 : ((nowMs * 0.00055) % 1);
      const surge = paused ? 0 : computeSurgeIntensity(nowMs, surgeUntilRef.current, 2400);
      context.save();
      if (surge > 0.01) {
        const wave = 1 - surge;
        context.beginPath();
        context.arc(tx, ty, (8 + wave * 34) * strokeScale, 0, Math.PI * 2);
        context.strokeStyle = "#38bdf8";
        context.globalAlpha = surge * 0.85;
        context.lineWidth = (2.2 * surge + 0.8) * strokeScale;
        context.stroke();
      }
      context.beginPath();
      context.arc(tx, ty, (5 + pulse * 13) * strokeScale, 0, Math.PI * 2);
      context.strokeStyle = "#2dd4bf";
      context.globalAlpha = (1 - pulse) * 0.72;
      context.lineWidth = 1.4 * strokeScale;
      context.stroke();

      context.beginPath();
      context.arc(tx, ty, 5.2 * strokeScale, 0, Math.PI * 2);
      context.fillStyle = "rgba(45, 212, 191, 0.28)";
      context.fill();

      context.beginPath();
      context.arc(tx, ty, 2.9 * strokeScale, 0, Math.PI * 2);
      context.fillStyle = "#2dd4bf";
      context.fill();

      context.beginPath();
      context.arc(tx, ty, 1.3 * strokeScale, 0, Math.PI * 2);
      context.fillStyle = "#ffffff";
      context.fill();
      context.restore();

      context.restore();
    }

    function stopLoop() {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    function syncLoop() {
      const shouldAnimate = !prefersReducedMotion && !arcsPausedRef.current && !!thPoint && arcs.length > 0;
      paintFrame(performance.now());
      if (!shouldAnimate) {
        stopLoop();
        return;
      }
      if (rafId) return;
      const tick = (now: number) => {
        rafId = 0;
        if (prefersReducedMotion || arcsPausedRef.current || !thPoint || arcs.length === 0) return;
        paintFrame(now);
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }

    function draw() {
      if (!canvas || !context || !baseCtx) return;
      const { width, height } = canvas.getBoundingClientRect();
      if (width < 16 || height < 16) return;
      const clamped = clampMapViewport(viewportRef.current, width, height);
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const pxW = Math.round(width * ratio);
      const pxH = Math.round(height * ratio);
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }
      if (baseCanvas.width !== pxW || baseCanvas.height !== pxH) {
        baseCanvas.width = pxW;
        baseCanvas.height = pxH;
      }

      currentScale = clamped.scale;
      currentTx = clamped.tx;
      currentTy = clamped.ty;
      currentRatio = ratio;
      currentW = width;
      currentH = height;

      baseCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
      baseCtx.clearRect(0, 0, width, height);

      const projection = geoNaturalEarth1().fitExtent([[10, 10], [width - 10, height - 10]], sphere);
      projectionRef.current = projection;
      const path = geoPath(projection, baseCtx);

      const computed = getComputedStyle(canvas);
      const color = (name: string) => computed.getPropertyValue("--map-" + name).trim();
      const palette = {
        ocean: color("ocean"), grid: color("grid"), land: color("land"), border: color("border"),
        outline: color("outline"), active: color("active"), selected: color("selected"),
      };
      const currentMapped = mappedRef.current;
      const currentSelected = selectedRef.current;
      const currentHovered = hoveredRef.current;
      const largest = Math.max(1, ...Array.from(currentMapped.values(), row => row.count));
      const strokeScale = 1 / Math.pow(clamped.scale, 0.72);

      baseCtx.save();
      baseCtx.translate(clamped.tx, clamped.ty);
      baseCtx.scale(clamped.scale, clamped.scale);

      // Ocean gradient inside Natural Earth sphere
      baseCtx.save();
      baseCtx.beginPath(); path(sphere);
      const oceanGrad = baseCtx.createRadialGradient(width * 0.5, height * 0.44, width * 0.06, width * 0.5, height * 0.5, width * 0.62);
      oceanGrad.addColorStop(0, palette.ocean);
      oceanGrad.addColorStop(1, palette.border);
      baseCtx.fillStyle = oceanGrad;
      baseCtx.fill();
      baseCtx.clip();

      baseCtx.beginPath(); path(graticule);
      baseCtx.strokeStyle = palette.grid;
      baseCtx.globalAlpha = 0.55;
      baseCtx.lineWidth = 0.45 * strokeScale;
      baseCtx.stroke();
      baseCtx.globalAlpha = 1;

      let hoveredFeature: (typeof world.features)[number] | null = null;
      let selectedFeature: (typeof world.features)[number] | null = null;
      const featureById = new Map<string, (typeof world.features)[number]>();

      for (const country of world.features) {
        const id = String(country.id);
        featureById.set(id, country);
        const row = currentMapped.get(id);
        const count = row?.count || 0;
        const isSelected = Boolean(currentSelected && row?.country === currentSelected);
        const isHovered = currentHovered?.id === id;
        if (isHovered) hoveredFeature = country;
        if (isSelected) selectedFeature = country;

        baseCtx.beginPath(); path(country);
        baseCtx.fillStyle = palette.land;
        baseCtx.fill();

        if (count) {
          const strength = 0.36 + Math.sqrt(count / largest) * 0.64;
          baseCtx.fillStyle = isSelected ? palette.selected : palette.active;
          baseCtx.globalAlpha = isSelected ? 1 : strength;
          baseCtx.fill();
          baseCtx.globalAlpha = 1;
        } else if (isHovered) {
          baseCtx.fillStyle = palette.outline;
          baseCtx.globalAlpha = 0.35;
          baseCtx.fill();
          baseCtx.globalAlpha = 1;
        }

        baseCtx.lineWidth = 0.55 * strokeScale;
        baseCtx.strokeStyle = palette.border;
        baseCtx.stroke();
      }

      if (hoveredFeature) {
        baseCtx.beginPath(); path(hoveredFeature);
        baseCtx.strokeStyle = palette.selected;
        baseCtx.lineWidth = 1.25 * strokeScale;
        baseCtx.stroke();
      }

      if (selectedFeature) {
        baseCtx.beginPath(); path(selectedFeature);
        baseCtx.strokeStyle = palette.selected;
        baseCtx.lineWidth = 1.75 * strokeScale;
        baseCtx.stroke();
      }

      baseCtx.restore();

      baseCtx.beginPath(); path(sphere);
      baseCtx.strokeStyle = palette.outline;
      baseCtx.lineWidth = 0.9 * strokeScale;
      baseCtx.stroke();
      baseCtx.restore();

      // Build origin-country -> Thailand arc geometry
      thPoint = projection(THAILAND_COORDS) ?? null;
      const focusCode = currentSelected ?? (currentHovered && currentHovered.count > 0 ? currentHovered.code ?? null : null);
      const nextArcs: RenderedArc[] = [];
      if (thPoint) {
        const [tx, ty] = thPoint;
        const entries = [...currentMapped.entries()]
          .filter(([, row]) => row.count > 0 && row.country !== "TH")
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, 24);

        entries.forEach(([id, row], idx) => {
          const code = row.country;
          const override = COUNTRY_ANCHOR_OVERRIDES[code];
          const feat = featureById.get(id);
          const lonLat = override ?? (feat ? geoCentroid(feat) : null);
          if (!lonLat || !Number.isFinite(lonLat[0]) || !Number.isFinite(lonLat[1])) return;
          const originPt = projection(lonLat);
          if (!originPt || !Number.isFinite(originPt[0]) || !Number.isFinite(originPt[1])) return;
          const [x0, y0] = originPt;
          const [cx, cy] = quadraticControlPoint(x0, y0, tx, ty, height);
          const ratioVal = row.count / largest;
          const isFocus = focusCode !== null && focusCode === code;
          nextArcs.push({
            code,
            x0,
            y0,
            cx,
            cy,
            x1: tx,
            y1: ty,
            ratio: ratioVal,
            highlighted: isFocus,
            dimmed: focusCode !== null && focusCode !== "TH" && !isFocus,
            phase: (idx * 0.173) % 1,
            speed: 0.00024 + ratioVal * 0.00018,
          });
        });
      }
      arcs = nextArcs;
      syncLoop();
    }

    rebuildRef.current = draw;
    syncLoopRef.current = syncLoop;
    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    draw();
    return () => {
      stopLoop();
      resize.disconnect();
      theme.disconnect();
      rebuildRef.current = null;
      syncLoopRef.current = null;
      projectionRef.current = null;
    };
  }, []);

  function onPointerDown(event: PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: viewportRef.current,
      moved: false,
    };
  }

  function onPointerMove(event: PointerEvent<HTMLCanvasElement>) {
    const activeDrag = drag.current;
    if (activeDrag && activeDrag.pointerId === event.pointerId) {
      const dx = event.clientX - activeDrag.startX;
      const dy = event.clientY - activeDrag.startY;
      if (Math.hypot(dx, dy) > 4) {
        activeDrag.moved = true;
        if (activeDrag.origin.scale > 1.001) {
          setDragging(true);
          const { width, height } = event.currentTarget.getBoundingClientRect();
          const next = panMapBy(activeDrag.origin, dx, dy, width, height);
          viewportRef.current = next;
          rebuildRef.current?.();
          setViewport(next);
        }
      }
      return;
    }
    const hit = hitTest(event.clientX, event.clientY);
    setHovered(hit);
  }

  function onPointerUp(event: PointerEvent<HTMLCanvasElement>) {
    const activeDrag = drag.current;
    if (!activeDrag || activeDrag.pointerId !== event.pointerId) return;
    const wasDrag = activeDrag.moved;
    drag.current = null;
    setDragging(false);
    if (!wasDrag) {
      const hit = hitTest(event.clientX, event.clientY);
      const code = hit && hit.count > 0 ? hit.code ?? null : null;
      onSelect(code && selected !== code ? code : null);
    }
  }

  function onDoubleClick(event: MouseEvent<HTMLCanvasElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const focal: [number, number] = [event.clientX - bounds.left, event.clientY - bounds.top];
    if (viewportRef.current.scale >= MAX_MAP_ZOOM - 0.25) resetView();
    else zoomBy(1.6, focal);
  }

  function onKeyDown(event: KeyboardEvent<HTMLCanvasElement>) {
    const canvas = element.current;
    if (!canvas) return;
    const { width, height } = canvas.getBoundingClientRect();
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoomBy(1.35);
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      zoomBy(1 / 1.35);
    } else if (event.key === "0") {
      event.preventDefault();
      resetView();
    } else if (viewportRef.current.scale > 1 && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      const step = 48;
      const delta: Record<string, [number, number]> = {
        ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step],
      };
      const [dx, dy] = delta[event.key]!;
      setViewport(current => panMapBy(current, dx, dy, width, height));
    }
  }

  const isZoomed = viewport.scale > 1.001;

  return (
    <div className="connection-map-stage">
      <canvas
        ref={element}
        className="origin-canvas"
        data-zoomed={isZoomed || undefined}
        data-dragging={dragging || undefined}
        tabIndex={0}
        role="img"
        aria-label={label}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => { setHovered(null); setDragging(false); }}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
      />
      <div className="map-zoom-controls" role="group" aria-label="Map zoom controls">
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          aria-label="Zoom out map"
          disabled={viewport.scale <= MIN_MAP_ZOOM}
          onClick={() => zoomBy(1 / 1.4)}
        >
          <Minus />
        </Button>
        <span className="map-zoom-level" aria-live="polite">{Math.round(viewport.scale * 100)}%</span>
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          aria-label="Zoom in map"
          disabled={viewport.scale >= MAX_MAP_ZOOM}
          onClick={() => zoomBy(1.4)}
        >
          <Plus />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="Reset map view"
          disabled={!isZoomed}
          onClick={resetView}
        >
          <RotateCcw />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={arcsPaused ? "Play arc animation" : "Pause arc animation"}
          title={arcsPaused ? "Play flight arcs" : "Pause flight arcs"}
          onClick={() => setArcsPaused(p => !p)}
        >
          {arcsPaused ? <Play /> : <Pause />}
        </Button>
      </div>
      {hovered && !dragging && (
        <div className="map-tooltip" role="status" aria-live="polite">
          {hovered.code ? <Country code={hovered.code} /> : <span>{hovered.name}</span>}
          <strong>{hovered.count > 0 ? hovered.count.toLocaleString() : "No events"}</strong>
        </div>
      )}
    </div>
  );
}
