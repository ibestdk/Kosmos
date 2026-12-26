import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, levels, type Incident, type Navigate, type Query, request, searchString, useRead } from "./api";
import { TimeChart } from "./chart-widget";
import { IncidentPicker } from "./investigation";
import { openNetworkEvidence } from "./network-rules";
import { ActionForm, Choice, Field, Fields, Panel, Pill, State, field } from "./shared";
import type { ViewProps } from "./views";
import { UptimePanel } from "./uptime";

type Binding = { firewall: string; backend: string };
type Event = { id: string; at: string; source: string; title: string; detail: string; alertId?: string; path?: string };
type Impact = { id: string; name: string; site: string; owner?: string; start: string; end: string; step: number;
  backends: Binding[]; assets: { id: string; name: string; status: string; statusAt?: string }[];
  series: (Binding & { at: string; requests: number; errors: number; p95Ms: number | null })[];
  health: { at: string; healthy: number; problem: number; unknown: number }[]; events: Event[] };
const impactQuery = (id: string, query: Query) => ({ tab: "Service health", service: id, ...query });

export function ServiceImpactView({ id, query, navigate, user }: Pick<ViewProps, "query" | "navigate" | "user"> & { id: string }) {
  const range: Query = query.from && query.until ? { from: query.from, until: query.until } : { hours: query.hours || "24" };
  return <ImpactDetail key={id + searchString(range) + (query.uptime || "")} id={id} range={range}
    navigate={navigate} admin={user.role === "Admin"} uptime={query.uptime} />;
}

function ImpactDetail({ id, range, navigate, admin, uptime }: { id: string; range: Query; navigate: Navigate; admin: boolean; uptime?: string }) {
  const data = useRead<Impact>("/operations/services/" + id + "/impact?" + searchString(range));
  const [editing, edit] = useState(false);
  const [source, setSource] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const value = data.value;
  if (!value) return <State error={data.error} retry={data.refresh}>Loading service impact…</State>;
  const requests = value.series.reduce((sum, point) => sum + point.requests, 0);
  const errors = value.series.reduce((sum, point) => sum + point.errors, 0);
  const window = { start: value.start, end: value.end, step: value.step };
  const rates = value.series.map(point => ({ bucket: point.at, label: point.firewall + " / " + point.backend,
    value: 100 * point.errors / point.requests }));
  const latency = value.series.flatMap(point => point.p95Ms == null ? [] : [{ bucket: point.at, label: point.firewall + " / " + point.backend, value: point.p95Ms }]);
  const health = value.health.flatMap(point => [
    { bucket: point.at, label: "Healthy", value: point.healthy },
    { bucket: point.at, label: "Problem", value: point.problem },
    { bucket: point.at, label: "Unknown", value: point.unknown },
  ]);
  const picked = value.events.filter(row => selected.includes(row.id));
  return <>
    <Panel title={value.name + " · Service impact"} action={<div className="actions">
      <Button type="button" size="sm" variant="ghost" onClick={() => { setSelected([]); data.refresh(); }}>Refresh impact</Button>
      {admin && <Button type="button" size="sm" variant="outline" onClick={() => edit(x => !x)}>{editing ? "Close editor" : "Configure impact"}</Button>}
    </div>}>
      <div className="impact-toolbar">
        <p className="muted"><strong>{value.site}</strong> · {date(value.start)} – {date(value.end)}</p>
        <label className="field"><span>Impact window</span><select value={range.from ? "fixed" : range.hours}
          onChange={e => navigate("operations", impactQuery(id, { hours: e.target.value }))}>
          {range.from && <option value="fixed" disabled>Alert window</option>}
          <option value="1">Last hour</option><option value="24">Last 24 hours</option>
          <option value="72">Last 3 days</option><option value="168">Last 7 days</option>
        </select></label>
      </div>
      <div className="health-grid impact-summary">
        <div><span>Service owner</span><strong>{value.owner || "Unassigned"}</strong></div>
        <div><span>Observed HTTP requests</span><strong>{requests.toLocaleString()}</strong></div>
        <div><span>HTTP 5xx rate</span><strong>{requests ? (100 * errors / requests).toFixed(2) + "%" : "No data"}</strong></div>
        <div><span>Dependency assets</span><strong>{value.assets.length}</strong></div>
      </div>
      <p className="muted">{value.backends.length ? value.backends.map(x => x.firewall + " / " + x.backend).join(" · ") : "No HAProxy backends mapped."}</p>
    </Panel>
    {editing && <ImpactSettings value={value} onSaved={() => { edit(false); data.refresh(); }} />}
    <UptimePanel service={id} admin={admin} range={range} initialCheck={uptime} />
    <div className="impact-charts">
      <Panel title="HTTP 5xx rate">
        {rates.length ? <TimeChart data={{ ...window, rows: rates }} display="line" gaps unit="%" fixedPercentage={false}
          title="Service HTTP 5xx rate" /> :
          <State>No mapped HAProxy requests in this window.</State>}
      </Panel>
      <Panel title="HTTP p95 request duration">
        <p className="muted widget-chart-caption">Measured on HTTP 2xx and 3xx responses.</p>
        {latency.length ? <TimeChart data={{ ...window, rows: latency }} display="line" gaps unit="ms" title="Service p95 HTTP duration" /> :
          <State>No timings for HTTP 2xx or 3xx in this window.</State>}
      </Panel>
      <Panel title="Dependency health by time">
        {health.length ? <TimeChart data={{ ...window, rows: health }} display="stacked" unit="min" title="Service dependency health" /> :
          <State>No recorded service health samples in this window.</State>}
      </Panel>
    </div>
    <Panel title="Dependency status">
      {value.assets.length ? <div className="mini-list">{value.assets.map(asset => <button key={asset.id} type="button"
        onClick={() => navigate("asset", { id: asset.id })}><span>{asset.name}</span>
        <small>{date(asset.statusAt)}</small><Pill>{asset.status}</Pill>
      </button>)}</div> : <State>No assets assigned.</State>}
    </Panel>
    <Panel title="Service timeline" action={<div className="actions" aria-label="Timeline sources">
      {["", "HAProxy", "Dependencies", "Zabbix", "Wazuh"].map(item => <Button key={item} size="xs" type="button"
        variant={item === source ? "secondary" : "ghost"} aria-pressed={item === source} onClick={() => setSource(item)}>{item || "All"}</Button>)}
    </div>}>
      <div className="impact-events">{value.events.filter(row => !source || row.source === source).map(row =>
        <article key={row.id}>
          <label><input type="checkbox" checked={selected.includes(row.id)}
            disabled={selected.length >= 50 && !selected.includes(row.id)} onChange={() =>
              setSelected(list => list.includes(row.id) ? list.filter(x => x !== row.id) : [...list, row.id])} />
            <span><Pill>{row.source}</Pill><strong>{row.title}</strong><small>{date(row.at)} · {row.detail}</small></span>
          </label>
          {row.alertId && <Button type="button" size="sm" variant="ghost" onClick={() => navigate("alert", { id: row.alertId! })}>Open alert</Button>}
          {row.path && <Button type="button" size="sm" variant="ghost" onClick={() => openNetworkEvidence(row.path!, navigate)}>Open logs</Button>}
        </article>)}</div>
      {!value.events.some(row => !source || row.source === source) && <State>No matching evidence in this window.</State>}
    </Panel>
    {!!picked.length && <AttachImpact impact={value} picked={picked} navigate={navigate} />}
  </>;
}

function ImpactSettings({ value, onSaved }: { value: Impact; onSaved: () => void }) {
  const [rows, setRows] = useState(() => value.backends.map((x, key) => ({ ...x, key })));
  const next = useRef(rows.length);
  function change(key: number, field: keyof Binding, value: string) {
    setRows(items => items.map(item => item.key === key ? { ...item, [field]: value } : item));
  }
  return <Panel title="Service owner and HAProxy mapping">
    <ActionForm submit="Save impact settings" onSaved={onSaved} onSubmit={form => request("/operations/services/" + value.id + "/bindings", "PUT", {
      owner: field(form, "owner") || null, backends: rows.map(({ firewall, backend }) => ({ firewall: firewall.trim(), backend: backend.trim() })),
    })}>
      <Field name="owner" label="Service owner username" value={value.owner} />
      <div className="wide stack">
        {rows.map((row, index) => <div className="impact-binding" key={row.key}>
          <label className="field"><span>Firewall name {index + 1}</span>
            <Input value={row.firewall} maxLength={200} required onChange={e => change(row.key, "firewall", e.target.value)} /></label>
          <label className="field"><span>HAProxy backend {index + 1}</span>
            <Input value={row.backend} maxLength={128} required onChange={e => change(row.key, "backend", e.target.value)} /></label>
          <Button type="button" size="sm" variant="ghost" aria-label={"Remove mapping " + (index + 1)}
            onClick={() => setRows(items => items.filter(item => item.key !== row.key))}>Remove</Button>
        </div>)}
        <Button type="button" size="sm" variant="outline" disabled={rows.length >= 12}
          onClick={() => { const key = next.current++; setRows(items => [...items, { key, firewall: "", backend: "" }]); }}>Add HAProxy mapping</Button>
      </div>
    </ActionForm>
  </Panel>;
}

function AttachImpact({ impact, picked, navigate }: { impact: Impact; picked: Event[]; navigate: Navigate }) {
  const [mode, setMode] = useState("new");
  const [incident, setIncident] = useState<Incident | null>(null);
  return <Panel title={"Attach impact evidence · " + picked.length + " selected"}>
    <Fields entries={[["Service owner", impact.owner || "Unassigned"]]} />
    <label className="field"><span>Incident destination</span><select value={mode} onChange={e => setMode(e.target.value)}>
      <option value="new">New incident</option><option value="existing">Existing incident</option>
    </select></label>
    <ActionForm key={mode} submit={mode === "new" ? "Open incident with evidence" : "Attach service evidence"} onSubmit={async form => {
      if (mode === "existing" && !incident) throw new Error("Choose an existing incident.");
      const result = await request<{ incidentId: string }>("/operations/services/" + impact.id + "/evidence", "POST", {
        from: impact.start, until: impact.end, events: picked.map(x => x.id), incidentId: mode === "existing" ? incident?.id : undefined,
        title: mode === "new" ? field(form, "title") : undefined, priority: Number(field(form, "priority")), assignOwner: form.has("assignOwner"),
      });
      navigate("incident", { id: result.incidentId });
    }}>
      {mode === "new" ? <>
        <Field label="Incident title" name="title" value={impact.name + " service impact"} required />
        <Choice label="Priority" name="priority" options={levels.map((label, i) => [String(i), label])} value="2" />
      </> : <div className="wide stack"><IncidentPicker incident={incident} setIncident={setIncident} demo={false} />
        {impact.owner && <label className="session-switch"><input type="checkbox" name="assignOwner" /> Assign to service owner</label>}
      </div>}
    </ActionForm>
  </Panel>;
}
