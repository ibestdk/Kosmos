import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { alpha2ToNumeric } from "i18n-iso-countries";
import { Country } from "./country";
import { Button } from "@/components/ui/button";
import { date, request, searchString, useRead, type Navigate, type Query, type User } from "./api";
import { ActionForm, field, Panel, State } from "./shared";
import { watchlistFilters } from "./watchlist-filters";
import { previewIndicatorImport } from "./ioc-import-preview";

const WorldMap = dynamic(() => import("./connections-map").then(mod => mod.WorldMap), {
  ssr: false,
  loading: () => <State>Loading world map…</State>,
});
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const countryName = (code: string) => regionNames.of(code) || code;

const sources = [
  { key: "firewall", label: "OPNsense", filter: "Firewall" },
  { key: "suricata", label: "Suricata", filter: "Suricata" },
  { key: "haProxy", label: "HAProxy", filter: "HAProxy" },
  { key: "wazuh", label: "Wazuh", filter: "Wazuh" },
] as const;
const pageSize = 25;
type Indicator = {
  id: string; ip: string; label: string; source: string; country?: string;
  addedAt: string; lastSeen?: string; firewall: number; suricata: number; haProxy: number; wazuh: number;
};
type Result = { indicators: Indicator[]; limit: number; geoIpConfigured: boolean; maxMindAttribution: boolean; dbIpAttribution: boolean };
const endpoint = "/threat-intelligence";
const number = (value: number) => value.toLocaleString();

export function ThreatIntelligence({ query, navigate, user }: { query: Query; navigate: Navigate; user: User }) {
  const hours = query.hours || "24";
  const { value, error, refresh } = useRead<Result>(endpoint + "?" + new URLSearchParams({ hours }));
  const [importOpen, setImportOpen] = useState(false);
  const [imported, setImported] = useState("");
  const [addresses, setAddresses] = useState("");
  const [remove, setRemove] = useState<string | null>(null);
  const admin = user.role === "Admin";
  const filters = watchlistFilters({ ...query, hours });
  const { country } = filters;
  const preview = importOpen ? previewIndicatorImport(addresses, (value?.indicators ?? []).map(row => row.ip)) : null;

  function updateFilters(changes: Query) {
    navigate("threat-intelligence", watchlistFilters({ ...filters, page: "", ...changes }));
  }

  useEffect(() => {
    const timer = window.setInterval(refresh, 45_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const countries = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of value?.indicators ?? []) {
      if (row.lastSeen) {
        const code = row.country || "unknown";
        counts.set(code, (counts.get(code) ?? 0) + 1);
      }
    }
    return Array.from(counts, ([code, count]) => ({ country: code, count })).sort((a, b) => b.count - a.count);
  }, [value]);
  const mapped = useMemo(() => new Map(countries.flatMap(row => {
    const id = alpha2ToNumeric(row.country);
    return id ? [[id, row] as const] : [];
  })), [countries]);

  function selectCountry(code: string | null) {
    updateFilters({ country: code || "" });
  }

  const scoped = (value?.indicators ?? []).filter(row => !country || (row.country || "unknown") === country);
  const matches = scoped.filter(row => row.lastSeen).length;
  const totals = sources.map(({ key, label }) => ({ label, count: scoped.reduce((sum, row) => sum + row[key], 0) }));
  const needle = filters.q.trim().toLowerCase();
  const source = sources.find(item => item.filter === filters.source);
  const filtered = scoped.filter(row => (!filters.matches || row.lastSeen) && (!source || row[source.key] > 0) &&
    [row.ip, row.label, row.source].some(part => part.toLowerCase().includes(needle)));
  if (filters.sort) filtered.sort((a, b) => Date.parse(b.lastSeen || "1970-01-01") - Date.parse(a.lastSeen || "1970-01-01"));
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(Number(filters.page || 1), pages);

  function openEvidence(ip: string, source = "") {
    navigate("investigation", { ip, hours, source, watchlist: searchString({ ...filters, page: String(current) }) });
  }

  return <div className="stack">
    <div className="page-heading">
      <div><h1>Threat Intelligence</h1><p>Match your IP watchlist against local security telemetry.</p></div>
      <div className="actions">
        <Button size="sm" variant="outline" onClick={refresh}>Refresh</Button>
        {admin && <Button size="sm" aria-expanded={importOpen} onClick={() => setImportOpen(x => !x)}>Import indicators</Button>}
      </div>
    </div>
    {importOpen && admin && <Panel title="Import IP indicators">
      <ActionForm submit="Add to watchlist" onSaved={() => { setAddresses(""); refresh(); if (filters.page) updateFilters({}); }}
        onSubmit={async form => {
          if (!preview?.count || preview.count > 100 || preview.invalid.length) {
            throw new Error("Fix invalid addresses and provide between 1 and 100 entries before importing.");
          }
          const result = await request<{ added: number; duplicates: number }>(endpoint + "/indicators", "POST",
            { addresses: field(form, "addresses"), label: field(form, "label"), source: field(form, "source") });
          setImported(`${result.added} added · ${result.duplicates} duplicates skipped`);
        }}>
        <label className="field"><span>Label</span><input name="label" required maxLength={160} placeholder="Campaign or advisory" /></label>
        <label className="field"><span>Intelligence source</span><input name="source" required maxLength={160} placeholder="Publisher or report URL" /></label>
        <label className="field wide"><span>IPv4 or IPv6 addresses</span>
          <textarea name="addresses" required maxLength={10000} rows={4} placeholder="Paste up to 100 IPs, separated by a new line or comma"
            value={addresses} onChange={event => { setAddresses(event.target.value); setImported(""); }} /></label>
        {preview && preview.count > 0 && <div className="wide" aria-live="polite">
          {preview.count > 100 ? <p>Enter at most 100 IP addresses. {preview.count} entries were pasted.</p> : <>
            <p>{preview.newCount} candidate addresses · {preview.duplicates} duplicates in this input or the loaded watchlist</p>
            {preview.invalid.length > 0 && <p>Invalid addresses ({preview.invalid.length}): {preview.invalid.slice(0, 10).join(", ")}{preview.invalid.length > 10 && " …"}</p>}
          </>}
        </div>}
      </ActionForm>
      {imported && <p role="status" className="muted">{imported}</p>}
    </Panel>}
    {!value ? <State error={error} retry={refresh} /> : <>
      <div className="health-grid">
        <div><span>Watchlist IPs</span><strong>{number(scoped.length)}</strong></div>
        <div><span>Matched IPs</span><strong>{number(matches)}</strong></div>
        {totals.map(row => <div key={row.label}><span>{row.label}{row.label === "Wazuh" ? " alert groups" : " records"}</span>
          <strong>{number(row.count)}</strong></div>)}
      </div>
      <Panel title="IP watchlist" action={<span className="muted">{number(value.indicators.length)} / {number(value.limit)}</span>}>
        {error && <State error={error} retry={refresh} />}
        <p className="muted">Select an IP for all evidence, or a nonzero count for one source. Matches are observations and do not indicate a blocking decision.</p>
        <form key={searchString(filters)} className="filters" onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          updateFilters({ q: field(form, "q"), country: field(form, "country"), matches: form.has("matches") ? "1" : "",
            source: field(form, "source"), sort: field(form, "sort") });
        }}>
          <label className="field"><span>Search indicators</span>
            <input name="q" type="search" maxLength={160} defaultValue={filters.q} placeholder="IP, label or source" /></label>
          <label className="field"><span>Origin country</span>
            <select name="country" defaultValue={country}>
              <option value="">All countries</option>
              {[...new Set(["TH", ...countries.map(row => row.country), ...(country ? [country] : [])])].filter(code => code !== "unknown")
                .map(code => <option key={code} value={code}>{countryName(code)}</option>)}
              <option value="unknown">Unknown origin</option>
            </select>
          </label>
          <label className="field"><span>Evidence source</span><select name="source" defaultValue={filters.source}>
            <option value="">All sources</option>
            {sources.map(item => <option key={item.key} value={item.filter}>{item.label}</option>)}
          </select></label>
          <label className="field"><span>Sort indicators</span><select name="sort" defaultValue={filters.sort}>
            <option value="">Default order</option><option value="recent">Last seen first</option>
          </select></label>
          <label className="session-switch"><input name="matches" type="checkbox" defaultChecked={!!filters.matches} /> Matches only</label>
          <Button type="submit" variant="outline">Apply filters</Button>
        </form>
        {filtered.length ? <>
          <div className="table-wrap"><table>
            <thead><tr><th>Source IP</th><th>Indicator</th><th>Country</th><th>Local matches</th><th>Last seen</th>{admin && <th>Manage</th>}</tr></thead>
            <tbody>{filtered.slice((current - 1) * pageSize, current * pageSize).map(row => {
              const matchingSources = sources.filter(({ key }) => row[key] > 0);
              return <tr key={row.id}>
                <td><Button size="sm" variant="ghost" onClick={() => openEvidence(row.ip)}>{row.ip}</Button></td>
                <td>{row.label}<div className="muted">{row.source}</div></td>
                <td><Country code={row.country} /></td>
                <td>{matchingSources.length ? <div className="actions">{matchingSources.map(({ key, label, filter }) =>
                  <Button key={key} type="button" size="sm" variant="outline"
                    aria-label={`${label}: ${number(row[key])} matches for ${row.ip}`}
                    onClick={() => openEvidence(row.ip, filter)}>
                    {label} {number(row[key])}
                  </Button>)}</div> : "—"}</td>
                <td>{date(row.lastSeen)}</td>
                {admin && <td>{remove === row.id ? <div className="actions">
                  <ActionForm submit="Confirm removal" onSubmit={() => request(endpoint + "/indicators/" + row.id, "DELETE")}
                    onSaved={() => { setRemove(null); refresh(); }} />
                  <Button size="sm" variant="ghost" onClick={() => setRemove(null)}>Cancel</Button>
                </div> : <Button size="sm" variant="ghost" onClick={() => setRemove(row.id)} aria-label={"Remove " + row.ip}>Remove</Button>}</td>}
              </tr>;
            })}</tbody>
          </table></div>
          {pages > 1 && <div className="actions" aria-label="Watchlist pages">
            <Button size="sm" variant="outline" disabled={current === 1} onClick={() => updateFilters({ page: String(current - 1) })}>Previous</Button>
            <span>{current} / {pages}</span>
            <Button size="sm" variant="outline" disabled={current === pages} onClick={() => updateFilters({ page: String(current + 1) })}>Next</Button>
          </div>}
        </> : <State>{value.indicators.length ? "No indicators match these filters." : "Import IP indicators to start matching local events."}</State>}
      </Panel>
      <Panel title="Matched IP origins" action={<span className="muted">Last {hours}h</span>}>
        <div className="connection-map-grid threat-map-grid">
          <div className="connection-map-visual">
            <WorldMap mapped={mapped} selected={country || null} onSelect={selectCountry} label="World map of matched IPs by country" />
            <div className="connection-map-caption"><span>Distinct matched IPs by GeoIP</span><span className="muted">
              {value.maxMindAttribution && <>GeoLite2 by <a href="https://www.maxmind.com">MaxMind</a> · </>}{value.dbIpAttribution && <><a href="https://db-ip.com/">IP Geolocation by DB-IP</a> · </>}Natural Earth</span></div>
          </div>
          <div className="connection-map-ranking">
            {countries.length ? <ul className="connection-country-list">
              {countries.slice(0, 8).map(row => <li key={row.country}>
                <button type="button" aria-pressed={country === row.country} onClick={() => selectCountry(country === row.country ? null : row.country)}>
                  <span>{row.country === "unknown" ? "Unknown origin" : <Country code={row.country} />}</span><strong>{number(row.count)}</strong>
                </button>
              </li>)}
            </ul> : <p className="muted">No watched IPs were seen in this window.</p>}
            {!value.geoIpConfigured && <p className="muted">Configure GeoIP to filter matches by country.</p>}
          </div>
        </div>
      </Panel>
    </>}
  </div>;
}
