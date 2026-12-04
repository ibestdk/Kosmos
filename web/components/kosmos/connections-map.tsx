import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { geoContains, geoGraticule10, geoNaturalEarth1, geoPath, type GeoProjection } from "d3-geo";
import { alpha2ToNumeric } from "i18n-iso-countries";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import atlas from "world-atlas/countries-110m.json";
import { Button } from "@/components/ui/button";
import { useRead } from "./api";
import { Panel, State } from "./shared";

const topology = atlas as unknown as Topology<{ countries: GeometryCollection<{ name: string }> }>;
const world = feature(topology, topology.objects.countries);
const sphere = { type: "Sphere" } as const;
const graticule = geoGraticule10();
const countryNames = new Intl.DisplayNames(["en"], { type: "region" });
type Country = { country: string; count: number };
type Origins = { countries: Country[]; total: number; unknown: number; geoIpConfigured: boolean };
type Source = "wazuh" | "sign-ins";

export function ConnectionsMap({ hours, revision, admin }: { hours: string; revision: number; admin: boolean }) {
  const [source, setSource] = useState<Source>("wazuh");
  const [selected, setSelected] = useState<string | null>(null);
  const activeSource = admin ? source : "wazuh";
  const { value, error, refresh } = useRead<Origins>(
    "/overview/connections?" + new URLSearchParams({ source: activeSource, hours }), revision,
  );
  const countries = value?.countries;
  const mapped = useMemo(() => new Map((countries ?? []).flatMap(country => {
    const id = alpha2ToNumeric(country.country);
    return id ? [[id, country] as const] : [];
  })), [countries]);
  const current = countries?.find(row => row.country === selected);
  const noun = activeSource === "sign-ins" ? "sign-in attempts" : "Wazuh alert groups";
  const largest = countries?.[0]?.count || 1;

  function changeSource(next: Source) {
    setSource(next);
    setSelected(null);
  }

  return <Panel title="Connection origins" action={<span className="muted">Last {hours}h</span>}>
    <div className="connections-map">
      <div className="connection-map-toolbar">
        <div className="connection-map-filters" aria-label="Connection data sources">
          {admin ? <>
            <Button size="sm" variant={activeSource === "wazuh" ? "secondary" : "ghost"} aria-pressed={activeSource === "wazuh"}
              onClick={() => changeSource("wazuh")}>Wazuh</Button>
            <Button size="sm" variant={activeSource === "sign-ins" ? "secondary" : "ghost"} aria-pressed={activeSource === "sign-ins"}
              onClick={() => changeSource("sign-ins")}>Sign-ins</Button>
          </> : <span className="muted">Wazuh source IPs</span>}
        </div>
        {value && <span className="connection-map-total"><strong>{value.total.toLocaleString()}</strong> {noun}</span>}
      </div>
      {error ? <State error={error} retry={refresh} /> : <div className="connection-map-grid">
        <div className="connection-map-visual">
          <WorldMap mapped={mapped} selected={selected} onSelect={setSelected} />
          <div className="connection-map-caption">
            <span>{current ? countryName(current.country) + " · " + current.count.toLocaleString() : "Country totals from source IPs"}</span>
            <span className="muted">Natural Earth</span>
          </div>
        </div>
        <div className="connection-map-ranking">
          <h3>Origin countries</h3>
          {!value ? <span role="status" className="muted">Loading connection origins…</span> : countries?.length ?
            <ul className="connection-country-list">{countries.map(row => <li key={row.country}>
              <button type="button" aria-pressed={selected === row.country} onClick={() => setSelected(selected === row.country ? null : row.country)}>
                <span>{countryName(row.country)}</span><strong>{row.count.toLocaleString()}</strong>
                <span className="connection-country-bar" aria-hidden style={{ width: (row.count / largest * 100) + "%" }} />
              </button>
            </li>)}</ul> : <p className="muted">{value.total ? "No country information available." : "No events in this time range."}</p>}
          {value && <div className="connection-map-unknown">
            <div><span>Unknown origin</span><strong>{value.unknown.toLocaleString()}</strong></div>
            {!value.geoIpConfigured && <p>Configure GeoIP to locate source IPs.</p>}
          </div>}
        </div>
      </div>}
    </div>
  </Panel>;
}

function countryName(code: string) {
  return countryNames.of(code) || code;
}

function WorldMap({ mapped, selected, onSelect }: {
  mapped: Map<string, Country>; selected: string | null; onSelect: (country: string | null) => void;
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

  return <canvas ref={element} className="origin-canvas" role="img" aria-label="World map of connection origins by country"
    onClick={selectOnMap} />;
}
