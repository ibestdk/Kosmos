import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { geoContains, geoGraticule10, geoNaturalEarth1, geoPath, type GeoProjection } from "d3-geo";
import { alpha2ToNumeric } from "i18n-iso-countries";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import atlas from "world-atlas/countries-110m.json";
import { Country } from "./country";
import { Button } from "@/components/ui/button";
import { useRead } from "./api";
import { Panel, State } from "./shared";

const topology = atlas as unknown as Topology<{ countries: GeometryCollection<{ name: string }> }>;
const world = feature(topology, topology.objects.countries);
const sphere = { type: "Sphere" } as const;
const graticule = geoGraticule10();
const countryNames = new Intl.DisplayNames(["en"], { type: "region" });
type Country = { country: string; count: number };
type Insight = { unique: number; geoRulesConfigured: boolean; mappedAddressLimit: number;
  ports: { port: number; count: number }[]; hosts: { key: string; count: number; country?: string | null }[];
  comparison?: { beforeFrom: string; beforeUntil: string; afterFrom: string; afterUntil: string;
    before: { action: string; count: number }[]; after: { action: string; count: number }[] } };
type Origins = Partial<Insight> & { countries: Country[]; total: number; unknown: number; geoIpConfigured: boolean; maxMindAttribution: boolean; dbIpAttribution: boolean };
type Source = "wazuh" | "sign-ins" | "opnsense";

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
        {active.id === "opnsense" && <Button size="sm" variant="outline" onClick={refresh}>Refresh</Button>}
        {value && <span className="connection-map-total"><strong>{value.total.toLocaleString()}</strong> {active.noun}</span>}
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
            <span>{current ? <><Country code={current.country} /> · {current.count.toLocaleString()}</> : "Country totals from source IPs"}</span>
            <span className="muted">{value?.maxMindAttribution && <>GeoLite2 by <a href="https://www.maxmind.com">MaxMind</a> · </>}{value?.dbIpAttribution && <>
              <a href="https://db-ip.com/">IP Geolocation by DB-IP</a> · </>
            }Natural Earth</span>
          </div>
        </div>
        <div className="connection-map-ranking">
          <h3>Origin countries</h3>
          {!value ? <span role="status" className="muted">Loading connection origins…</span> : countries?.length ?
            <ul className="connection-country-list">{countries.map(row => <li key={row.country}>
              <button type="button" aria-pressed={selected === row.country} onClick={() => setSelected(selected === row.country ? null : row.country)}>
                <span><Country code={row.country} /></span><strong>{row.count.toLocaleString()}</strong>
                <span className="connection-country-bar" aria-hidden style={{ width: (row.count / largest * 100) + "%" }} />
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
  mapped: Map<string, Country>; selected: string | null; onSelect: (country: string | null) => void; label?: string;
}) {
  const element = useRef<HTMLCanvasElement>(null);
  const projectionRef = useRef<GeoProjection | null>(null);

  useEffect(() => {
    const canvas = element.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    function draw() {
      if (!canvas || !context) return;
      const { width, height } = canvas.getBoundingClientRect();
      if (width < 16 || height < 16) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const projection = geoNaturalEarth1().fitExtent([[7, 7], [width - 7, height - 7]], sphere);
      projectionRef.current = projection;
      const path = geoPath(projection, context);
      const computed = getComputedStyle(canvas);
      const color = (name: string) => computed.getPropertyValue("--map-" + name).trim();
      const palette = {
        ocean: color("ocean"), grid: color("grid"), land: color("land"), border: color("border"),
        outline: color("outline"), active: color("active"), selected: color("selected"),
      };
      const largest = Math.max(1, ...Array.from(mapped.values(), row => row.count));

      context.beginPath(); path(sphere);
      context.fillStyle = palette.ocean;
      context.fill();
      context.beginPath(); path(graticule);
      context.strokeStyle = palette.grid;
      context.lineWidth = .45;
      context.stroke();

      for (const country of world.features) {
        const row = mapped.get(String(country.id));
        const count = row?.count || 0;
        const strength = count ? .31 + Math.sqrt(count / largest) * .60 : 0;
        context.beginPath(); path(country);
        context.fillStyle = palette.land;
        context.fill();
        if (count) {
          const highlighted = selected === row?.country;
          context.fillStyle = highlighted ? palette.selected : palette.active;
          context.globalAlpha = highlighted ? 1 : strength;
          context.fill();
          context.globalAlpha = 1;
        }
        context.lineWidth = .55;
        context.strokeStyle = palette.border;
        context.stroke();
      }
      context.beginPath(); path(sphere);
      context.strokeStyle = palette.outline;
      context.lineWidth = .8;
      context.stroke();
    }

    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    draw();
    return () => { resize.disconnect(); theme.disconnect(); projectionRef.current = null; };
  }, [mapped, selected]);

  function selectOnMap(event: MouseEvent<HTMLCanvasElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const coordinate = projectionRef.current?.invert?.([event.clientX - bounds.left, event.clientY - bounds.top]);
    if (!coordinate) return;
    const match = world.features.find(country => mapped.has(String(country.id)) && geoContains(country, coordinate));
    const code = match ? mapped.get(String(match.id))?.country : null;
    onSelect(code && selected !== code ? code : null);
  }

  return <canvas ref={element} className="origin-canvas" role="img" aria-label={label}
    onClick={selectOnMap} />;
}
