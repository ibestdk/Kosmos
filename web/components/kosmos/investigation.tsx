import { type FormEvent, useState } from "react";
import { Search } from "lucide-react";
import { Country } from "./country";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type Incident, type Navigate, type Page, type Query, date, levels, request, searchString, useRead } from "./api";
import { Back, Panel, Pill, State } from "./shared";
import { watchlistFilters } from "./watchlist-filters";

const sources = ["Firewall", "Suricata", "HAProxy", "Ingress", "NetBird", "Wazuh"] as const;
type Row = { id: string; source: string; sourceIp: string; origin: string; at: string; summary: string; detail: string; demo?: boolean;
  occurredAt?: string | null; receivedAt?: string | null };
type Evidence = Omit<Row, "id"> & { eventId: string };
type SourceCount = { source: string; count: number };
type Investigation = { ip: string; country?: string; countrySources?: { source?: string; secondaryCountry?: string; secondarySource?: string }; maxMindAttribution: boolean; dbIpAttribution: boolean; limit: number; items: Row[];
  counts: SourceCount[] };

export function IpInvestigation({ query, navigate, revision }: { query: Query; navigate: Navigate; revision: number }) {
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    navigate("investigation", { ...query, ip: String(form.get("ip") || "").trim(),
      firewall: String(form.get("firewall") || "").trim(), site: String(form.get("site") || "").trim() });
  }
  const { watchlist, ...requestQuery } = query;
  return <>
    {watchlist && <Back onClick={() => navigate("threat-intelligence", watchlistFilters(Object.fromEntries(new URLSearchParams(watchlist))))}>Back to IP watchlist</Back>}
    <div className="page-heading"><div><h1>IP Investigation</h1><p>Find events with the same source IP across your connected systems</p></div></div>
    <Panel title="Find source IP">
      <form className="investigation-search" key={[query.ip, query.firewall, query.site].join("|")} onSubmit={search}>
        <label className="field"><span>Source IP address</span><Input required name="ip" defaultValue={query.ip} maxLength={64} placeholder="IPv4 or IPv6" /></label>
        <label className="field"><span>OPNsense firewall (optional)</span><Input name="firewall" defaultValue={query.firewall} maxLength={200} /></label>
        <label className="field"><span>Wazuh site (optional)</span><Input name="site" defaultValue={query.site} maxLength={120} /></label>
        <Button type="submit"><Search /> Search</Button>
      </form>
    </Panel>
    {query.ip && <InvestigationResults key={[query.ip, query.hours, query.firewall, query.site].join("|")}
      query={requestQuery} navigate={navigate} revision={revision} onSource={source => navigate("investigation", { ...query, source })} />}
  </>;
}

type EvidenceTarget = { id: string; demo: boolean; attached: Evidence[]; onSaved: () => void };

function InvestigationResults({ query, navigate, revision, onSource, target }: {
  query: Query; navigate?: Navigate; revision: number; onSource: (source: string) => void; target?: EvidenceTarget;
}) {
  const { value, error, refresh } = useRead<Investigation>(
    "/investigation/ip?" + searchString(target ? { ...query, networkOnly: "true", includeCounts: "false" } : query), revision);
  const [rows, setRows] = useState<Row[]>([]);
  const [showCounts, setShowCounts] = useState(false);
  const countsPath = "/investigation/ip/network-counts?" + searchString({
    ip: query.ip, hours: query.hours ?? "", firewall: query.firewall ?? "",
  });
  const networkCounts = useRead<SourceCount[]>(target && showCounts ? countsPath : null);
  const counts = target ? networkCounts.value : value?.counts;
  const count = (source: string) => counts?.find(x => x.source === source)?.count ?? 0;
  const total = query.source ? count(query.source) : sources.reduce((sum, source) => sum + count(source), 0);
  function toggle(row: Row) {
    const matches = (item: Row) => item.id === row.id && item.source === row.source;
    setRows(current => current.some(matches) ? current.filter(item => !matches(item)) : [...current, row]);
  }
  return <div className="stack investigation-results">
    <Panel title={value ? "Timeline · " + value.ip : "Timeline"}
      action={<Button size="sm" variant="ghost" onClick={() => { refresh(); if (showCounts) networkCounts.refresh(); }}>Refresh</Button>}>
      {!value ? <State error={error} retry={refresh} /> : <>
        <p className="muted">Last {Math.min(720, Math.max(1, Number(query.hours || 24)))} hours · {query.source || "All available sources"}
          {query.firewall && ` · OPNsense firewall: ${query.firewall}`}{query.site && ` · Wazuh site: ${query.site}`}</p>
        <p className="muted">Network rows use source event time when recorded and receive time otherwise. Wazuh groups use last seen.</p>
        {value.country && <p className="muted">Source country · <Country code={value.country} /> {value.countrySources?.source && <>· {value.countrySources.source}</>}
          {value.countrySources?.secondaryCountry && value.countrySources.secondarySource && <> · {value.countrySources.secondarySource} <Country code={value.countrySources.secondaryCountry} /></>}
          {value.dbIpAttribution && <> · <a className="ip-link" href="https://db-ip.com/">IP Geolocation by DB-IP</a></>}</p>}
        {value.maxMindAttribution && <p className="muted">This product includes GeoLite2 data created by <a href="https://www.maxmind.com">MaxMind</a>.</p>}
        <div className="actions" aria-label="Timeline sources">
          <Button size="sm" variant={!query.source ? "secondary" : "ghost"} aria-pressed={!query.source}
            onClick={() => onSource("")}>All sources</Button>
          {sources.filter(source => !target || source !== "Wazuh").map(source => <Button key={source} size="sm" variant={query.source === source ? "secondary" : "ghost"}
            aria-pressed={query.source === source} onClick={() => onSource(source)}>
            {source}{counts && <> <strong>{count(source).toLocaleString()}</strong></>}
          </Button>)}
          {target && !showCounts && <Button size="sm" variant="ghost" onClick={() => setShowCounts(true)}>Show counts</Button>}
        </div>
        {rows.length > 0 && <p role="status">{rows.length} selected across sources</p>}
        {showCounts && !networkCounts.value && <State error={networkCounts.error} retry={networkCounts.refresh}>Counting matching events…</State>}
        {!counts && value.items.length === value.limit && <p className="muted">Showing the latest {value.limit} matches.</p>}
        {total > value.limit && <p className="muted">Showing the latest {value.limit} of {total.toLocaleString()} matches.</p>}
        {value.items.length ? <div className="mini-list investigation-events">{value.items.map(row => {
          const key = row.source + row.id;
          const attached = target?.attached.some(item => item.source === row.source && item.eventId === row.id);
          const incompatible = target && target.demo !== !!row.demo;
          return <div key={key}>
            <EventRow row={row} />
            {attached ? <small>Attached</small> : incompatible ? <small>Different incident environment</small> :
            <input type="checkbox" aria-label={"Select " + row.source + " event " + row.id}
              checked={rows.some(item => item.source + item.id === key)}
              disabled={rows.length >= value.limit && !rows.some(item => item.source + item.id === key)}
              onChange={() => toggle(row)} />}
          </div>;
        })}</div> : <State>No matching events in this time range.</State>}
      </>}
    </Panel>
    {rows.length > 0 && <AttachEvidence rows={rows} query={query} ip={query.ip} navigate={navigate} target={target} clear={() => setRows([])} />}
  </div>;
}

function EventRow({ row }: { row: Omit<Row, "id"> }) {
  const timestamps = row.source === "Wazuh" ? [`Last seen ${date(row.at)}`] : row.receivedAt
    ? [row.occurredAt ? `Occurred ${date(row.occurredAt)}` : "Occurrence time not recorded", `Received ${date(row.receivedAt)}`]
    : [date(row.at)];
  return <span className="investigation-event">
    <span><Pill>{row.source}</Pill> {row.summary}</span>
    <small>{[...timestamps, row.origin, row.detail, row.demo && "Demo"].filter(Boolean).join(" · ")}</small>
  </span>;
}

function AttachEvidence({ rows, ip, query, navigate, clear, target }: {
  rows: Row[]; ip: string; query: Query; navigate?: Navigate; clear: () => void; target?: EvidenceTarget;
}) {
  const [mode, setMode] = useState("existing");
  const [incident, setIncident] = useState<Incident | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const mixed = new Set(rows.map(row => !!row.demo)).size > 1;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working || mixed || !target && mode === "existing" && !incident) return;
    const data = new FormData(event.currentTarget);
    setError("");
    setWorking(true);
    try {
      const result = await request<{ incidentId: string }>("/investigation/evidence", "POST", {
        ip, hours: Number(query.hours || 24), firewall: query.firewall || undefined, site: query.site || undefined,
        events: rows.map(({ id, source }) => ({ id, source })),
        ...(target || mode === "existing" ? { incidentId: target?.id ?? incident?.id } : { title: String(data.get("title") || "").trim(), priority: Number(data.get("priority")) }),
      });
      if (target) {
        target.onSaved();
        clear();
      } else navigate?.("incident", { id: result.incidentId });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not attach evidence.");
    } finally { setWorking(false); }
  }
  return <Panel title={"Attach evidence · " + rows.length + " selected"}
    action={<Button size="sm" variant="ghost" onClick={clear} disabled={working}>Clear selection</Button>}>
    <form onSubmit={save} className="stack">
      {!target && <><label className="field"><span>Destination</span><select value={mode} onChange={e => { setError(""); setMode(e.target.value); }}>
        <option value="existing">Existing incident</option><option value="new">New incident</option>
      </select></label>
      {mode === "existing" ? <IncidentPicker incident={incident} setIncident={setIncident} demo={!!rows[0].demo} /> :
        <div className="investigation-search">
          <label className="field"><span>Incident title</span><Input name="title" required maxLength={240} defaultValue={"Investigate " + ip} /></label>
          <label className="field"><span>Priority</span><select name="priority" defaultValue="2">
            {levels.map((level, index) => <option value={index} key={level}>{level}</option>)}
          </select></label>
        </div>}</>}
      {(mixed || error) && <p role="alert" className="error">{mixed ? "Select production or demo events separately." : error}</p>}
      <div className="actions"><Button type="submit" disabled={working || mixed || (!target && mode === "existing" && (!incident || incident.demo !== !!rows[0].demo))}>
        {working ? "Saving…" : mode === "existing" ? "Attach to incident" : "Create incident with evidence"}
      </Button></div>
    </form>
  </Panel>;
}

export function IncidentPicker({ incident, setIncident, demo }: {
  incident: Incident | null; setIncident: (incident: Incident | null) => void; demo: boolean;
}) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const { value, error, refresh } = useRead<Page<Incident>>("/incidents?" + searchString({ q, page: String(page), demo: String(demo) }));
  return <>
    <label className="field"><span>Filter incidents by title</span><Input value={q} maxLength={200}
      onChange={e => { setQ(e.target.value); setPage(1); }} /></label>
    <label className="field"><span>Incident</span>
      <select value={incident?.demo === demo ? incident.id : ""} onChange={e => setIncident(value?.items.find(x => x.id === e.target.value) ?? null)}>
        <option value="">Choose an incident</option>
        {incident?.demo === demo && !value?.items.some(x => x.id === incident.id) && <option value={incident.id}>{incident.title}</option>}
        {value?.items.map(x => <option key={x.id} value={x.id}>{x.title} · {x.status}</option>)}
      </select>
    </label>
    {error && <State error={error} retry={refresh} />}
    {value && value.total > value.pageSize && <div className="actions">
      <Button type="button" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous incidents</Button>
      <Button type="button" variant="outline" disabled={page * value.pageSize >= value.total} onClick={() => setPage(page + 1)}>Next incidents</Button>
    </div>}
  </>;
}

export function IncidentEvidence({ id, revision, demo, onSaved }: { id: string; revision: number; demo: boolean; onSaved: () => void }) {
  const { value, error, refresh } = useRead<Evidence[]>("/incidents/" + id + "/evidence", revision);
  const [query, setQuery] = useState<Query>({});
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const ip = String(data.get("ip") ?? "").trim();
    if (ip) setQuery({ ip, hours: String(data.get("hours")) });
  }
  return <Panel title="Investigation evidence">
    {!value ? <State error={error} retry={refresh} /> : value.length ? <div className="mini-list investigation-events">
      {value.map(row => <div key={row.source + row.eventId}>
        <EventRow row={{ ...row, detail: [row.sourceIp, row.detail].filter(Boolean).join(" · ") }} />
      </div>)}
    </div> : <State>No investigation evidence attached.</State>}
    <details>
      <summary>Find and attach events by IP</summary>
      <form className="investigation-search" onSubmit={search}>
        <label className="field"><span>Source IP address</span><Input name="ip" required maxLength={64} placeholder="IPv4 or IPv6" /></label>
        <label className="field"><span>Time range</span><select name="hours" defaultValue="24">
          <option value="1">Last hour</option><option value="24">Last 24 hours</option><option value="168">Last 7 days</option>
        </select></label>
        <Button type="submit"><Search /> Search</Button>
      </form>
      {query.ip && <InvestigationResults key={query.ip + "|" + query.hours} query={query} revision={revision}
        onSource={source => setQuery(current => ({ ...current, source }))}
        target={{ id, demo, attached: value ?? [], onSaved: () => { refresh(); onSaved(); } }} />}
    </details>
  </Panel>;
}
