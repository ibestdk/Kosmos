"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { date, levels, request, useRead, type Asset, type Incident, type Navigate, type Page } from "./api";
import { ActionForm, Choice, Field, Fields, Panel, Pill, State, field, optional } from "./shared";
import type { ViewProps } from "./views";
import { openNetworkEvidence } from "./network-rules";
import { ServiceImpactView } from "./service-impact";
import { ServiceDependencyMap } from "./service-dependency-map";
import { SslUptimeOverview } from "./ssl-uptime-overview";
import { NocStatusPagePanel } from "./noc-status-page";
import { TransportDiagnostics } from "./transport-diagnostics";
import { IncidentPicker } from "./investigation";

type Correlation = {
  id: string; zabbixTitle: string; zabbixAt: string; wazuhId: string; wazuhTitle: string;
  wazuhAt: string; name: string; site: string; demo: boolean;
};

type Notice = { key: string; kind: string; message: string; incidentId?: string; at: string; recipient?: string;
  evidencePath?: string; severity?: number; services?: (AffectedService & { from?: string; until?: string })[] };
type Duty = { hour: number; primary: string; escalation: string; escalateAfter: number };
type Health = { issues: { key: string; kind: string; message: string; since?: string }[]; lastRestore?: string;
  auditForwarding: boolean; notificationForwarding: boolean; autoTriage: boolean };
type Dependency = { id: string; name: string; status?: string };
type Service = { service: { id: string; name: string; site: string; target: number; status: string; availability: number | null;
  observed: number; expected: number; burnHour: number | null; burnSixHours: number | null; atRisk: boolean; targetMissed: boolean };
  dependencies: Dependency[] };
export type AffectedService = { id: string; name: string; site: string };

export function OperationsDesk(props: ViewProps) {
  const { query, navigate, revision, user, title } = props;
  const tabs = ["Triage", "Service health", "On call", "Pipeline health"].filter(x => x !== "Pipeline health" || user.role !== "Viewer");
  const tab = tabs.find(x => x === query.tab) ?? "Triage";
  return <><div className="page-heading"><div><h1>{title || "Operations desk"}</h1>
    {!title && <p>Investigate related alerts and coordinate the response</p>}</div></div>
    {!title && <nav className="actions" aria-label="Operations desk">{tabs.map(item => <Button type="button" key={item}
      variant={tab === item ? "secondary" : "outline"} aria-current={tab === item ? "page" : undefined}
      onClick={() => navigate("operations", { tab: item })}>{item}</Button>)}</nav>}
    {tab === "Triage" && <Triage {...props} />}
    {tab === "Service health" && <Services {...props} />}
    {tab === "On call" && <DutySchedule admin={user.role === "Admin"} revision={revision} />}
    {tab === "Pipeline health" && <Pipeline admin={user.role === "Admin"} revision={revision} navigate={navigate} />}
  </>;
}

function Triage({ user, navigate, revision }: ViewProps) {
  const correlations = useRead<Correlation[]>("/operations/correlations", revision);
  const notices = useRead<Notice[]>("/operations/notices", revision);
  const [attaching, setAttaching] = useState("");
  return <div className="detail-grid">
    <Panel title="Suggested correlations">
      {!correlations.value ? <State error={correlations.error} retry={correlations.refresh} /> : !correlations.value.length ?
        <State>No unlinked Zabbix and Wazuh alerts match the same asset and time window.</State> :
        <div className="ops-list">{correlations.value.map(x => {
          const pair = `${x.id}:${x.wazuhId}`;
          const seconds = Math.round(Math.abs(Date.parse(x.wazuhAt) - Date.parse(x.zabbixAt)) / 1000);
          return <article key={pair}>
            <h3>{x.name} <small>{x.site}{x.demo ? " · Demo" : ""}</small></h3>
            <p className="muted">Same registered asset · {Number.isFinite(seconds)
              ? `${Math.floor(seconds / 60)} min ${seconds % 60} s between last observations`
              : "Last observations within 30 minutes"}. Both alerts were unlinked when the suggestion was generated.</p>
            <div className="mini-list">
              <button className="link-button" onClick={() => navigate("alert", { id: x.id })}>Zabbix · {x.zabbixTitle}<time>{date(x.zabbixAt)}</time></button>
              <button className="link-button" onClick={() => navigate("alert", { id: x.wazuhId })}>Wazuh · {x.wazuhTitle}<time>{date(x.wazuhAt)}</time></button>
            </div>
            {user.role !== "Viewer" && <div className="stack">
              <ActionForm submit="Confirm and open incident" onSubmit={async () => {
                const incident = await request<Incident>("/operations/correlations", "POST", { zabbixId: x.id, wazuhId: x.wazuhId });
                navigate("incident", { id: incident.id });
              }} />
              <div><Button type="button" variant="outline" aria-expanded={attaching === pair}
                onClick={() => setAttaching(attaching === pair ? "" : pair)}>Attach to an existing incident</Button></div>
              {attaching === pair && <AttachCorrelation correlation={x} navigate={navigate} />}
            </div>}
          </article>;
        })}</div>}
    </Panel>
    {user.role !== "Viewer" && <Panel title="Operations notifications">
      {!notices.value ? <State error={notices.error} retry={notices.refresh} /> : !notices.value.length ?
        <State>No notifications for this account.</State> : <div className="ops-list">{notices.value.map(x => <article key={x.key}>
          <h3>{x.kind} {x.severity != null && <Pill>{levels[x.severity]}</Pill>}</h3><p>{x.message}</p>
          <small>{date(x.at)}{x.recipient ? " · " + x.recipient : ""}</small>
          {(x.incidentId || x.evidencePath || !!x.services?.length) && <div className="actions">
            {x.services?.map(service => <Button type="button" key={service.id} size="sm" variant="outline" title={service.site}
              onClick={() => navigate("operations", { tab: "Service health", service: service.id,
                from: service.from || "", until: service.until || "" })}>Service impact · {service.name}</Button>)}
            {x.incidentId && <Button type="button" size="sm" variant="outline" onClick={() => navigate("incident", { id: x.incidentId! })}>Open incident</Button>}
            {x.evidencePath && <Button type="button" size="sm" variant="outline"
              onClick={() => openNetworkEvidence(x.evidencePath!, navigate)}>
              {x.key.startsWith("uptime:") ? "View uptime checks" : "View matching events"}</Button>}
          </div>}
        </article>)}</div>}
    </Panel>}
  </div>;
}

function AttachCorrelation({ correlation, navigate }: { correlation: Correlation; navigate: Navigate }) {
  const [incident, setIncident] = useState<Incident | null>(null);
  return <section className="stack" aria-label="Attach suggested alerts">
    <IncidentPicker incident={incident} setIncident={setIncident} demo={correlation.demo} />
    {incident && <ActionForm submit="Link both alerts" onSubmit={async () => {
      await request("/incidents/" + encodeURIComponent(incident.id), "POST", { alertIds: [correlation.id, correlation.wazuhId] });
      navigate("incident", { id: incident.id });
    }} />}
  </section>;
}

function DutySchedule({ admin, revision }: { admin: boolean; revision: number }) {
  const duty = useRead<Duty[]>("/operations/duty", revision);
  const slots = Array.from({ length: 24 }, (_, i): [string, string] => [String(i), `${String(i).padStart(2, "0")}:00 UTC`]);
  const current = duty.value?.find(x => x.hour === new Date().getUTCHours());
  return <div className="detail-grid">
    <Panel title="Daily on-call coverage">
      {!duty.value ? <State error={duty.error} retry={duty.refresh} /> : !duty.value.length ?
        <State>No hours are covered. High-priority incidents remain in triage until an Operator acknowledges them.</State> :
        <><Fields entries={[["On call now", current?.primary], ["Escalation contact", current?.escalation]]} />
          <div className="table-wrap"><table><thead><tr><th>Hour (UTC)</th><th>Primary</th><th>Escalation</th><th>After</th></tr></thead>
            <tbody>{duty.value.map(x => <tr key={x.hour}><td>{slots[x.hour][1]}</td><td>{x.primary}</td>
              <td>{x.escalation}</td><td>{x.escalateAfter} min</td></tr>)}</tbody></table></div></>}
    </Panel>
    {admin && <Panel title="Set coverage">
      <p className="description">The schedule repeats daily. A range can cross midnight. Equal start and end cover all 24 hours. Leave both usernames blank to clear the range.</p>
      <ActionForm submit="Save coverage" onSaved={duty.refresh} onSubmit={f => request("/operations/duty", "PUT", {
        fromUtc: Number(field(f, "from")), untilUtc: Number(field(f, "until")), primary: optional(f, "primary"),
        escalation: optional(f, "backup"), escalateAfter: Number(field(f, "after")),
      })}><Choice label="Start" name="from" options={slots} /><Choice label="End (exclusive)" name="until" options={slots} />
        <Field label="Primary operator" name="primary" /><Field label="Escalation operator" name="backup" />
        <Field label="Minutes to acknowledge" name="after" type="number" value={15} required />
      </ActionForm>
    </Panel>}
  </div>;
}

const percent = (number: number | null, precision = 3) => number == null ? "Unknown" : number.toFixed(precision) + "%";
const burn = (number: number | null) => number == null ? "Insufficient data" : number.toFixed(1) + "×";

function Services(props: ViewProps) {
  const { query, navigate, revision, user } = props;
  const data = useRead<Service[]>("/operations/services", revision);
  const selected = data.value?.find(x => x.service.id === query.service);
  const [editing, setEditing] = useState<string | null>(null);
  const subject = data.value?.find(x => x.service.id === editing);
  const canEdit = user.role === "Admin";
  if (query.display === "map" && !selected) {
    return <ServiceDependencyMap {...props} embedded />;
  }
  if (query.display === "uptime" && !selected) {
    return <SslUptimeOverview {...props} />;
  }
  if (query.display === "status" && !selected) {
    return <NocStatusPagePanel revision={revision} />;
  }
  const impact = selected && user.role !== "Viewer" &&
    <ServiceImpactView id={selected.service.id} query={query} navigate={navigate} user={user} />;
  return <div className="stack">
    {!selected && props.title === "Availability & Uptime" && <NocStatusPagePanel revision={revision} />}
    {query.from && impact}
    <Panel title={selected ? selected.service.name : "Monitored services"} action={<div className="actions">
    {selected ? <>
      <Button size="sm" variant="outline" onClick={() => navigate("operations", { tab: "Service health" })}>All services</Button>
      <Button size="sm" variant="outline" onClick={() => navigate("service-dependency-map", { site: selected.service.site, service: selected.service.id })}>Dependency map</Button>
    </> : <>
      <Button size="sm" variant="outline" onClick={() => navigate("operations", { tab: "Service health", display: "status" })}>Live Status Page</Button>
      <Button size="sm" variant="outline" onClick={() => navigate("operations", { tab: "Service health", display: "map" })}>Dependency map</Button>
      {user.role !== "Viewer" && <Button size="sm" variant="outline" onClick={() => navigate("operations", { tab: "Service health", display: "uptime" })}>Uptime &amp; SSL</Button>}
    </>}
    {canEdit && <Button size="sm" onClick={() => setEditing(selected?.service.id ?? "new")}>{selected ? "Edit service" : "Add service"}</Button>}
  </div>}>
    <p className="description">Availability uses fresh dependency heartbeats sampled each minute. Telemetry gaps reduce coverage.</p>
    {!data.value ? <State error={data.error} retry={data.refresh} /> : !data.value.length ? <State>No services configured.</State> :
      <div className="ops-list">{(selected ? [selected] : data.value).map(({ service: s, dependencies }) => <article key={s.id}>
        {!selected && <h3><button className="link-button" onClick={() => navigate("operations", { tab: "Service health", service: s.id })}>{s.name}</button></h3>}
        <div className="actions"><Pill>{s.status}</Pill>{(s.atRisk || s.targetMissed) && <Pill tone="high">{s.targetMissed ? "Target missed" : "At risk"}</Pill>}</div>
        <Fields entries={[["Site", s.site], ["30-day availability", percent(s.availability)], ["SLO target", percent(s.target)],
          ["Known / expected minutes", s.observed + " / " + s.expected], ["1-hour burn", burn(s.burnHour)], ["6-hour burn", burn(s.burnSixHours)]]} />
        <div className="mini-list">{dependencies.map(x => <button className="link-button" key={x.id} onClick={() => navigate("asset", { id: x.id })}>{x.name}{x.status && <Pill>{x.status}</Pill>}</button>)}</div>
      </article>)}</div>}
  </Panel>
  {!query.from && impact}
  {canEdit && editing && (editing === "new" || subject) && <ServiceEditor key={editing} data={subject} onClose={() => setEditing(null)}
    onSaved={() => { setEditing(null); data.refresh(); if (selected) navigate("operations", { tab: "Service health" }); }} />}
  </div>;
}

function ServiceEditor({ data, onSaved, onClose }: { data?: Service; onSaved: () => void; onClose: () => void }) {
  const sites = useRead<{ name: string }[]>("/sites");
  const [site, setSite] = useState(data?.service.site ?? "");
  const [picked, setPicked] = useState<Dependency[]>(data?.dependencies ?? []);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const assets = useRead<Page<Asset>>("/assets?" + new URLSearchParams({ site, page: String(page), q: query }));
  return <Panel title={data ? "Edit service dependencies" : "Add monitored service"}
    action={<Button type="button" size="sm" variant="outline" onClick={onClose}>Cancel</Button>}>
    <ActionForm submit="Save service" onSaved={onSaved} onSubmit={f => request(data ? "/operations/services/" + data.service.id : "/operations/services",
      data ? "PUT" : "POST", { name: field(f, "name"), site, target: Number(field(f, "target")), assetIds: picked.map(x => x.id) })}>
      <Field label="Service name" name="name" value={data?.service.name} required />
      <label className="field"><span>Availability target (%)</span><input className="setting-input" name="target" type="number"
        min="90" max="99.999" step="0.001" defaultValue={data?.service.target ?? 99.9} required /></label>
      <label className="field"><span>Site</span><select value={site} required onChange={event => {
        setSite(event.target.value); setQuery(""); setPage(1); setPicked([]);
      }}><option value="">Select a site</option>{sites.value?.map(x => <option key={x.name}>{x.name}</option>)}</select></label>
      {sites.error && <State error={sites.error} retry={sites.refresh} />}
      {site && <fieldset className="ops-fieldset wide"><legend>Asset dependencies ({picked.length} selected)</legend>
        <label className="field"><span>Filter assets</span><input className="setting-input" value={query} maxLength={200}
          onChange={event => { setQuery(event.target.value); setPage(1); }} /></label>
        <div className="actions">{picked.map(x => <Button type="button" key={x.id} size="sm" variant="outline"
          aria-label={"Remove " + x.name} onClick={() => setPicked(list => list.filter(y => y.id !== x.id))}>{x.name} ×</Button>)}</div>
        {!assets.value ? <State error={assets.error} retry={assets.refresh} /> : <>
          <div className="ops-choices">{assets.value.items.filter(x => !x.demo).map(x => <label key={x.id}>
            <input type="checkbox" checked={picked.some(y => y.id === x.id)} onChange={event => {
              setPicked(list => event.target.checked ? [...list, { id: x.id, name: x.name }] : list.filter(y => y.id !== x.id));
            }} /> {x.name}</label>)}</div>
          <div className="actions"><Button type="button" size="sm" variant="outline" disabled={page === 1}
            onClick={() => setPage(p => p - 1)}>Previous assets</Button><Button type="button" size="sm" variant="outline"
            disabled={page * assets.value.pageSize >= assets.value.total} onClick={() => setPage(p => p + 1)}>Next assets</Button></div>
        </>}
      </fieldset>}
      {data && <small className="wide">Changing the dependencies restarts the availability history.</small>}
    </ActionForm>
    {data && <ActionForm submit="Remove service" onSaved={onSaved} onSubmit={() => request("/operations/services/" + data.service.id, "DELETE")} />}
  </Panel>;
}

function Pipeline({ admin, revision, navigate }: { admin: boolean; revision: number; navigate: Navigate }) {
  const health = useRead<Health>("/operations/health", revision);
  return <div className="stack"><div className="detail-grid"><Panel title="Monitoring pipeline">
    {!health.value ? <State error={health.error} retry={health.refresh} /> : <>
      <Fields entries={[["Audit collector", health.value.auditForwarding ? "Configured" : "Off"],
        ["Notification webhook", health.value.notificationForwarding ? "Configured" : "Off"],
        ["Automatic AI triage", health.value.autoTriage ? "Enabled" : "Off"], ["Last verified restore", date(health.value.lastRestore)]]} />
      {health.value.issues.length ? <div className="ops-list">{health.value.issues.map(x => <article key={x.key}>
        <h3>{x.kind}</h3><p>{x.message}</p>{x.since && <small>Last evidence {date(x.since)}</small>}
      </article>)}</div> : <State>No pipeline issues detected.</State>}
    </>}
  </Panel>
  {admin && <Panel title="Restore drill">
    <p className="description">After restoring and verifying a backup in an isolated environment, record its ticket or evidence reference here.</p>
    <ActionForm submit="Record verified restore" onSaved={health.refresh} onSubmit={f =>
      request("/operations/restore-drills", "POST", { reference: field(f, "reference") })}>
      <Field label="Verification evidence reference" name="reference" required />
    </ActionForm>
  </Panel>}</div>
  {admin && <TransportDiagnostics revision={revision} navigate={navigate} />}</div>;
}

export function IncidentWorkflow({ incident, steps, canEdit, refresh }: {
  incident: Incident; steps: string[]; canEdit: boolean; refresh: () => void;
}) {
  const path = "/incidents/" + incident.id + "/workflow";
  return <Panel title="Response checklist">
    {incident.acknowledgedAt && <p>Acknowledged by {incident.acknowledgedBy} · {date(incident.acknowledgedAt)}</p>}
    {canEdit && !incident.acknowledgedAt && !["Closed", "Resolved"].includes(incident.status) &&
      <ActionForm submit="Acknowledge incident" onSaved={refresh} onSubmit={() => request(path, "POST", { acknowledge: true })} />}
    {canEdit ? <ActionForm key={incident.checklist?.join("|")} submit="Save checklist" onSaved={refresh} onSubmit={f =>
      request(path, "POST", { checklist: f.getAll("step") })} className="stack">
      <div className="ops-choices">{steps.map(step => <label key={step}><input type="checkbox" name="step" value={step}
        defaultChecked={incident.checklist?.includes(step)} /> {step}</label>)}</div>
    </ActionForm> : <Fields entries={steps.map(step => [step, incident.checklist?.includes(step) ? "Complete" : "Pending"])} />}
  </Panel>;
}

export function IncidentServices({ services, navigate }: { services: AffectedService[]; navigate: Navigate }) {
  return <Panel title="Potentially affected services">{services.length ? <div className="mini-list">{services.map(x =>
    <button key={x.id} onClick={() => navigate("operations", { tab: "Service health", service: x.id })}>{x.name}<small>{x.site}</small></button>)}
  </div> : <State>No monitored services depend on these assets.</State>}</Panel>;
}
