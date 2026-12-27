import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { geoContains, geoGraticule10, geoNaturalEarth1, geoPath, type GeoProjection } from "d3-geo";
import { alpha2ToNumeric, numericToAlpha2 } from "i18n-iso-countries";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import atlas from "world-atlas/countries-110m.json";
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
type Source = "wazuh" | "sign-ins" | "opnsense";
type HoveredCountry = { id: string; code?: string; name: string; count: number; x: number; y: number };

export function ConnectionsMap({ hours, revision, admin, operate }: { hours: string; revision: number; admin: boolean; operate: boolean }) {
  const [source, setSource] = useState<Source>("wazuh");
  const [action, setAction] = useState("all");
  const [category, setCategory] = useState("all");
  const [policyInput, setPolicyInput] = useState("");
  const [policyAt, setPolicyAt] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const tabs: { id: Source; label: string; noun: string }[] = [
    { id: "wazuh", label: "Wazuh", noun: "Wazuh alert groups" },
  ];
  if (operate) tabs.push({ id: "opnsense", label: "OPNsense", noun: "inbound firewall records" });
  if (admin) tabs.push({ id: "sign-ins", label: "Sign-ins", noun: "sign-in attempts" });
  const active = tabs.find(tab => tab.id === source) ?? tabs[0];
  const { value, error, refresh } = useRead<Origins>(
    (active.id === "opnsense" ? "/overview/connections/opnsense?" + new URLSearchParams({
      hours, action, category, ...(policyAt ? { policyAt } : {}),
    }) : "/overview/connections?" + new URLSearchParams({ source: active.id, hours })), active.id === "opnsense" ? 0 : revision,
  );
  const countries = value?.countries;
  const mapped = useMemo(() => new Map((countries ?? []).flatMap(country => {
    const id = alpha2ToNumeric(country.country);
    return id ? [[id, country] as const] : [];
  })), [countries]);
  const current = countries?.find(row => row.country === selected);
  const largest = countries?.[0]?.count || 1;

  function changeSource(next: Source) {
    setSource(next);
    setSelected(null);
  }

  return <Panel title="Connection origins" action={<span className="muted">Last {hours}h</span>}>
    <div className="connections-map">
      <div className="connection-map-toolbar">
        <div className="connection-map-filters" aria-label="Connection data sources">
          {tabs.length > 1 ? tabs.map(tab =>
            <Button key={tab.id} size="sm" variant={active.id === tab.id ? "secondary" : "ghost"}
              aria-pressed={active.id === tab.id} onClick={() => changeSource(tab.id)}>{tab.label}</Button>
          ) : <span className="muted">Wazuh source IPs</span>}
        </div>
        <div className="connection-map-meta">
          {active.id === "opnsense" && <Button size="sm" variant="outline" onClick={refresh}>Refresh</Button>}
          {value && <span className="connection-map-total"><strong>{value.total.toLocaleString()}</strong> {active.noun}</span>}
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
        {value && <div className="health-grid"><div><span>Unique source IPs</span><strong>{value.unique?.toLocaleString()}</strong></div>
          <div><span>Top destination ports</span><strong>{value.ports?.map(row => row.port + " · " + row.count.toLocaleString()).join(", ") || "—"}</strong></div>
          <div><span>Top destination hosts (IP)</span><strong>{value.hosts?.length ? value.hosts.map((row, index) => <span key={row.key}>{index > 0 && ", "}<Country code={row.country} flagOnly unknown="" /> {row.key} · {row.count.toLocaleString()}</span>) : "—"}</strong></div></div>}
        <form className="actions" onSubmit={event => { event.preventDefault(); const parsed = new Date(policyInput);
          if (!Number.isNaN(parsed.valueOf())) setPolicyAt(parsed.toISOString()); }}>
          <label>Policy enabled at (browser local time) <input type="datetime-local" value={policyInput} onChange={event => setPolicyInput(event.target.value)} required /></label>
          <Button size="sm" type="submit">Compare before / after</Button>
          {policyAt && <Button size="sm" variant="ghost" type="button" onClick={() => setPolicyAt("")}>Clear</Button>}
        </form>
        {value?.comparison && <p className="muted">All inbound events; the policy time is supplied by you and is not independently verified. Results depend on retained logs.<br />Before {new Date(value.comparison.beforeFrom).toLocaleString()} – {new Date(value.comparison.beforeUntil).toLocaleString()} · {value.comparison.before.map(x => x.action + " " + x.count.toLocaleString()).join(", ") || "No events"}<br />
          After {new Date(value.comparison.afterFrom).toLocaleString()} – {new Date(value.comparison.afterUntil).toLocaleString()} · {value.comparison.after.map(x => x.action + " " + x.count.toLocaleString()).join(", ") || "No events"}</p>}
      </div>}
      {error ? <State error={error} retry={refresh} /> : <div className="connection-map-grid">
        <div className="connection-map-visual">
          <WorldMap mapped={mapped} selected={selected} onSelect={setSelected} />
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
            </li>)}</ul> : <p className="muted">{value.total ? "No country information available." : "No events in this time range."}</p>}
          {value && <div className="connection-map-unknown">
            <div><span>{active.id === "sign-ins" ? "Unknown origin" : "Unknown or beyond top 1,000 IPs"}</span><strong>{value.unknown.toLocaleString()}</strong></div>
            {!value.geoIpConfigured && <p>Configure GeoIP to locate source IPs.</p>}
          </div>}
        </div>
      </div>}
    </div>
  </Panel>;
}

export function countryName(code: string) {
  return countryNames.of(code) || code;
}

export function WorldMap({ mapped, selected, onSelect, label = "World map of connection origins by country" }: {
  mapped: Map<string, CountryRow>; selected: string | null; onSelect: (country: string | null) => void; label?: string;
}) {
  const element = useRef<HTMLCanvasElement>(null);
  const projectionRef = useRef<GeoProjection | null>(null);
  const [viewport, setViewport] = useState<MapViewport>(DEFAULT_MAP_VIEWPORT);
  const viewportRef = useRef<MapViewport>(viewport);
  const [hovered, setHovered] = useState<HoveredCountry | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointerId: number; startX: number; startY: number; origin: MapViewport; moved: boolean } | null>(null);

  useEffect(() => {
    viewportRef.current = viewport;
  }, [viewport]);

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

    function draw() {
      if (!canvas || !context) return;
      const { width, height } = canvas.getBoundingClientRect();
      if (width < 16 || height < 16) return;
      const clamped = clampMapViewport(viewport, width, height);
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);

      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);

      const projection = geoNaturalEarth1().fitExtent([[10, 10], [width - 10, height - 10]], sphere);
      projectionRef.current = projection;
      const path = geoPath(projection, context);

      const computed = getComputedStyle(canvas);
      const color = (name: string) => computed.getPropertyValue("--map-" + name).trim();
      const palette = {
        ocean: color("ocean"), grid: color("grid"), land: color("land"), border: color("border"),
        outline: color("outline"), active: color("active"), selected: color("selected"),
      };
      const largest = Math.max(1, ...Array.from(mapped.values(), row => row.count));
      const strokeScale = 1 / Math.pow(clamped.scale, 0.72);

      context.save();
      context.translate(clamped.tx, clamped.ty);
      context.scale(clamped.scale, clamped.scale);

      // Ocean gradient inside Natural Earth sphere
      context.save();
      context.beginPath(); path(sphere);
      const oceanGrad = context.createRadialGradient(width * 0.5, height * 0.44, width * 0.06, width * 0.5, height * 0.5, width * 0.62);
      oceanGrad.addColorStop(0, palette.ocean);
      oceanGrad.addColorStop(1, palette.border);
      context.fillStyle = oceanGrad;
      context.fill();
      context.clip();

      context.beginPath(); path(graticule);
      context.strokeStyle = palette.grid;
      context.globalAlpha = 0.55;
      context.lineWidth = 0.45 * strokeScale;
      context.stroke();
      context.globalAlpha = 1;

      let hoveredFeature: (typeof world.features)[number] | null = null;
      let selectedFeature: (typeof world.features)[number] | null = null;

      for (const country of world.features) {
        const id = String(country.id);
        const row = mapped.get(id);
        const count = row?.count || 0;
        const isSelected = Boolean(selected && row?.country === selected);
        const isHovered = hovered?.id === id;
        if (isHovered) hoveredFeature = country;
        if (isSelected) selectedFeature = country;

        context.beginPath(); path(country);
        context.fillStyle = palette.land;
        context.fill();

        if (count) {
          const strength = 0.36 + Math.sqrt(count / largest) * 0.64;
          context.fillStyle = isSelected ? palette.selected : palette.active;
          context.globalAlpha = isSelected ? 1 : strength;
          context.fill();
          context.globalAlpha = 1;
        } else if (isHovered) {
          context.fillStyle = palette.outline;
          context.globalAlpha = 0.35;
          context.fill();
          context.globalAlpha = 1;
        }

        context.lineWidth = 0.55 * strokeScale;
        context.strokeStyle = palette.border;
        context.stroke();
      }

      if (hoveredFeature) {
        context.beginPath(); path(hoveredFeature);
        context.strokeStyle = palette.selected;
        context.lineWidth = 1.25 * strokeScale;
        context.stroke();
      }

      if (selectedFeature) {
        context.beginPath(); path(selectedFeature);
        context.strokeStyle = palette.selected;
        context.lineWidth = 1.75 * strokeScale;
        context.stroke();
      }

      context.restore();

      context.beginPath(); path(sphere);
      context.strokeStyle = palette.outline;
      context.lineWidth = 0.9 * strokeScale;
      context.stroke();
      context.restore();
    }

    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    draw();
    return () => { resize.disconnect(); theme.disconnect(); projectionRef.current = null; };
  }, [mapped, selected, viewport, hovered]);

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
          setViewport(panMapBy(activeDrag.origin, dx, dy, width, height));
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
