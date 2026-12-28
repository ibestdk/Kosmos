import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { request, useRead, searchString, date, levels, teamStates, incidentStates, type Query, type Navigate,
  type User, type Alert, type Asset, type Incident, type Metrics, type Activity, type Page } from "./api";
import { ActionForm, Back, Choice, Field, Fields, Paging, Panel, Pill, State, Timeline, field, optional } from "./shared";

import { IncidentServices, IncidentWorkflow, type AffectedService } from "./operations";
import { IncidentEvidence } from "./investigation";
import { AssetMetricsPanel } from "./asset-metrics";
import { IncidentSummaryPanel } from "./incident-summary-panel";
import { queueContext, returnToQueue } from "./soc-queue";
import { SocIncidentMetrics } from "./soc-incident-metrics";
import { SocIncidentFollowUpsPanel } from "./soc-incident-followups";
import { IncidentAlertPicker } from "./incident-alert-picker";
import { NocWarRoomPanel } from "./noc-war-room";
import { NocMarkdown } from "./noc-markdown";
import type { NocRecordItem } from "./noc-records-panel";

export type ViewProps = { query: Query; navigate: Navigate; revision: number; user: User; title?: string };
type AlertResponse = { alert: Alert; asset?: Asset; activity: Activity[]; incidents: Incident[];
  deliveries: { id: string; occurredAt: string; receivedAt: string; eventType: string; rawPayload?: unknown }[] };
type AssetResponse = { asset: Asset; status: string; identities: { id: string; source: string; instance: string; externalId: string }[];
  alerts: Alert[]; incidents: Incident[]; metrics: Metrics[] };
type IncidentResponse = { incident: Incident; alerts: Alert[]; assets: Asset[]; activity: Activity[];
  services: AffectedService[]; checklistSteps: string[];
  analysisHistory?: { id: string; state: string; error?: string; model: string; result?: string; createdAt: string }[];
  analysis?: { id: string; state: string; error?: string; model: string; result?: string } };

const reviewTemplate = "What happened:\n\nImpact:\n\nConfirmed cause (or unknown):\n\nFollow-up actions:";

function Filters({ query, onApply, children }: { query: Query; onApply: (query: Query) => void; children: ReactNode }) {
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const values = Object.fromEntries([...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v).trim()]));
    onApply({ ...query, ...values, page: "" });
  }
  return <form className="filters" key={searchString(query)} onSubmit={submit}>{children}
    <Button type="submit" variant="outline">Apply filters</Button>
    <Button type="button" variant="ghost" onClick={() => onApply({})}>Clear</Button></form>;
}

function Heading({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return <div className="page-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{children}</div>;
}

export function AlertList({ query, navigate, user, revision, source, title, evidenceSearch }: ViewProps & {
  source?: string; evidenceSearch?: boolean;
}) {
  const view = source === "wazuh" ? "soc" : "alerts";
  const { value: data, error, refresh } = useRead<Page<Alert>>("/alerts?" + searchString(source ? { ...query, source } : query), revision);
  const [selected, setSelected] = useState<string[]>([]);
  const [action, setAction] = useState<"assign" | "incident" | null>(null);
  const canEdit = user.role !== "Viewer" && !evidenceSearch;
  const ids = selected.filter(id => data?.items.some(x => x.id === id));
  function setQuery(values: Query) { setSelected([]); setAction(null); navigate(view, values); }
  return <>
    {!evidenceSearch && <Heading title={title || (source ? "Security operations" : "Alerts")}
      description={source ? "Wazuh security events" : "Monitor and triage source alerts"} />}
    <Filters query={query} onApply={setQuery}>
      <Field label="Search" name="q" value={query.q} />
      {!source && <Choice label="Source" name="source" options={[["zabbix", "Zabbix"], ["wazuh", "Wazuh"]]} value={query.source} optional="All sources" />}
      <Field label="Site" name="site" value={query.site} />
      <Choice label="Severity" name="severity" options={levels.map((x, i) => [String(i), x])} value={query.severity} optional="All severities" />
      <Choice label="Source status" name="status" options={["Active", "Recovered", "Unknown"]} value={query.status} optional="Any status" />
      <Choice label="Team status" name="team" options={teamStates} value={query.team} optional="Any status" />
      {source && <><Field label="Agent" name="agent" value={query.agent} /><Field label="Rule ID" name="rule" value={query.rule} /></>}
      <Choice label="Time range" name="hours" options={[["1", "Last hour"], ["24", "Last 24 hours"], ["72", "Last 3 days"], ["168", "Last 7 days"]]}
        value={query.hours} optional={evidenceSearch ? undefined : "All time"} />
      <Choice label="Sort" name="sort" options={[["latest", "Newest"], ["oldest", "Oldest"], ["severity", "Highest severity"]]} value={query.sort} />
    </Filters>
    <Panel title={source ? "Security alerts" : "Alert queue"} action={canEdit && ids.length > 0 ? <span>{ids.length} selected</span> : undefined}>
      {canEdit && ids.length > 0 && <div className="actions">
        <ActionForm submit="Acknowledge selected" onSubmit={() => request("/alerts/edit", "POST", { ids, status: "Acknowledged" })} onSaved={refresh} />
        {query.team === "Suppressed" ? (
          <ActionForm submit="Unsuppress selected" onSubmit={() => request("/alerts/edit", "POST", { ids, status: "New" })} onSaved={refresh} />
        ) : (
          <ActionForm submit="Suppress selected" onSubmit={() => request("/alerts/edit", "POST", { ids, status: "Suppressed" })} onSaved={refresh} />
        )}
        <Button size="sm" variant="outline" onClick={() => setAction(action === "assign" ? null : "assign")}>Assign owner</Button>
        <Button size="sm" variant="outline" onClick={() => setAction(action === "incident" ? null : "incident")}>Create incident</Button>
      </div>}
      {ids.length > 0 && action === "assign" && <ActionForm submit="Update owner" onSaved={refresh}
        onSubmit={f => request("/alerts/edit", "POST", { ids, owner: optional(f, "owner"), clearOwner: !field(f, "owner") })}>
        <Field label="Username (empty clears)" name="owner" /></ActionForm>}
      {ids.length > 0 && action === "incident" && <ActionForm submit="Create incident" onSubmit={async f => {
        const result = await request<Incident>("/incidents", "POST", { title: field(f, "title"),
          description: optional(f, "description"), owner: optional(f, "owner"), priority: Number(field(f, "priority")), alertIds: ids });
        navigate("incident", { id: result.id });
      }}><Field label="Title" name="title" required /><Field label="Description" name="description" />
        <Choice label="Priority" name="priority" options={levels.map((x, i) => [String(i), x])} value="2" />
        <Field label="Owner" name="owner" /></ActionForm>}
      {!data || evidenceSearch && error ? <State error={error} retry={refresh} /> : !data.items.length ? <State>No alerts match this view.</State> :
        <div className="table-wrap"><table><thead><tr>{canEdit && <th>
          <input aria-label="Select all alerts on this page" type="checkbox" checked={ids.length === data.items.length}
            onChange={e => setSelected(e.target.checked ? data.items.map(x => x.id) : [])} /></th>}
          <th>Alert</th><th>Severity</th><th>Source</th><th>Source status</th><th>Team status</th>
          {source && <><th>Agent</th><th>Rule</th></>}{evidenceSearch && <><th>Source IP</th><th>Evidence preview</th></>}<th>Occurrences</th><th>Last seen</th></tr></thead>
          <tbody>{data.items.map(row => <tr key={row.id}>{canEdit && <td><input type="checkbox" aria-label={"Select " + row.title}
            checked={ids.includes(row.id)} onChange={e => setSelected(e.target.checked ? [...ids, row.id] : ids.filter(x => x !== row.id))} /></td>}
            <td><button className="link-button" onClick={() => navigate("alert", {
              id: row.id, from: view, ...(source === "wazuh" && !title && !evidenceSearch ? { queue: view, queueFilters: queueContext(query, "alert") } : {}),
            })}>{row.title}</button>
              <div className="muted">{row.site}{row.demo && " · Demo"}</div></td>
            <td><Pill>{levels[row.severity]}</Pill>{source && <div className="muted">{row.originalSeverity}</div>}</td>
            <td>{row.source}</td><td><Pill>{row.sourceStatus}</Pill></td><td><Pill>{row.teamStatus}</Pill></td>
             {source && <><td>{row.agent || "—"}</td><td>{row.ruleId || "—"}</td></>}
            {evidenceSearch && <td>{row.sourceIp && user.role !== "Viewer" ?
              <button type="button" className="ip-link" onClick={() => navigate("investigation", {
                ip: row.sourceIp!, hours: query.hours, source: "Wazuh", site: row.site,
               })}>{row.sourceIp}</button> : row.sourceIp || "—"}</td>}
            {evidenceSearch && <td><details><summary>Preview alert</summary>
              <Fields entries={[["First seen", date(row.firstSeen)], ["Last seen", date(row.lastSeen)],
                ["Occurrences", row.occurrences.toLocaleString()], ["Description", row.description]]} />
            </details></td>}
            <td>{row.occurrences}</td><td>{date(row.lastSeen)}</td></tr>)}</tbody></table></div>}
      {data && !(evidenceSearch && error) && <Paging data={data} onPage={page => setQuery({ ...query, page: String(page) })} />}
    </Panel>
  </>;
}

export function AlertDetail({ query, navigate, revision, user }: ViewProps) {
  const { value, error, refresh } = useRead<AlertResponse>("/alerts/" + encodeURIComponent(query.id || ""), revision);
  function back() {
    const queue = returnToQueue(query, "alert");
    navigate(queue?.view || query.from || "alerts", queue?.query);
  }
  if (!value) return <><Back onClick={back}>Alerts</Back><State error={error} retry={refresh} /></>;
  const { alert, asset, incidents, deliveries, activity } = value;
  const link = alert.sourceUrl && /^https?:\/\//i.test(alert.sourceUrl) ? alert.sourceUrl : null;
  const canEdit = user.role !== "Viewer";
  return <>
    <Back onClick={back}>Back to alerts</Back>
    <Heading title={alert.title} description={alert.site + " · " + alert.source}>{alert.demo && <span className="demo">Demo data</span>}</Heading>
    <div className="detail-grid">
      <div className="stack">
        <Panel title="Alert details" action={link && <a href={link} target="_blank" rel="noreferrer">Open source record</a>}>
          {alert.description && <p className="description">{alert.description}</p>}
          <Fields entries={[["Severity", <Pill key="severity">{levels[alert.severity]}</Pill>], ["Original severity", alert.originalSeverity],
            ["Source status", <Pill key="source">{alert.sourceStatus}</Pill>], ["Team status", <Pill key="team">{alert.teamStatus}</Pill>],
            ["Owner", alert.owner], ["First seen", date(alert.firstSeen)], ["Last seen", date(alert.lastSeen)], ["Occurrences", alert.occurrences],
            ["Grouping", alert.groupingReason], ["Asset", asset && <button key="asset" className="link-button" onClick={() => navigate("asset", { id: asset.id })}>{asset.name}</button>],
            ...(alert.source === "wazuh" ? [["Rule ID", alert.ruleId], ["Rule level", alert.ruleLevel], ["Agent", alert.agent],
              ["Source IP", canEdit && alert.sourceIp ? <button type="button" className="ip-link"
                onClick={() => navigate("investigation", { ip: alert.sourceIp!, site: alert.site })}>{alert.sourceIp}</button> : alert.sourceIp],
              ["Destination IP", alert.destinationIp], ["MITRE ATT&CK", alert.mitre.join(", ") || "—"]] as [string, ReactNode][] : [])]} />
        </Panel>
        <Panel title="Source deliveries">{deliveries.length ? deliveries.map(item => <details key={item.id}><summary>{item.eventType} · {date(item.occurredAt)}</summary>
          <div className="muted">Received {date(item.receivedAt)}</div>
          {item.rawPayload == null ? <p>No retained raw payload.</p> : <pre>{JSON.stringify(item.rawPayload, null, 2)}</pre>}</details>) : <State>No deliveries recorded.</State>}</Panel>
      </div>
      <div className="stack">
        {canEdit && <Panel title="Triage">
          <ActionForm key={alert.teamStatus + alert.owner} submit="Save triage" onSaved={refresh} onSubmit={f => request("/alerts/edit", "POST", {
            ids: [alert.id], status: field(f, "status"), owner: optional(f, "owner"), clearOwner: !field(f, "owner"), comment: optional(f, "comment"),
          })}>
            <Choice label="Team status" name="status" options={teamStates} value={alert.teamStatus} />
            <Field label="Owner username" name="owner" value={alert.owner} />
            <label className="field wide"><span>Comment</span><textarea name="comment" maxLength={4000} /></label>
          </ActionForm>
        </Panel>}
        <Panel title="Incidents">
          <IncidentLinks items={incidents} navigate={navigate} />
          {canEdit && <ActionForm submit="Create incident" onSubmit={async f => {
            const created = await request<Incident>("/incidents", "POST", { title: field(f, "title"), alertIds: [alert.id], priority: alert.severity });
            navigate("incident", { id: created.id });
          }}><Field label="Incident title" name="title" value={alert.title} required /></ActionForm>}
        </Panel>
        <Panel title="Activity"><Timeline items={activity} /></Panel>
      </div>
    </div>
  </>;
}

export function AssetList({ query, navigate, revision, title }: ViewProps) {
  const { value, error, refresh } = useRead<Page<Asset>>("/assets?" + searchString(query), revision);
  const problems = useRead<Page<Alert>>("/alerts?" + searchString({ ...query, source: "zabbix", status: "Active" }), revision);
  const traffic = query.metricsView === "traffic";
  const hardware = query.metricsView === "hardware";
  return <><Heading title={title || "Network operations"} description={
    traffic ? "Latest host-level network throughput reported by monitoring integrations." :
      hardware ? "Latest CPU, RAM, disk utilization and active Zabbix problems." :
        "Host status and active infrastructure problems"} />
    <Filters query={query} onApply={q => navigate("noc", q)}>
      <Field label="Host name" name="q" value={query.q} /><Field label="Site" name="site" value={query.site} />
      <Field label="Environment" name="environment" value={query.environment} /><Field label="Host group" name="group" value={query.group} />
      <Field label="Tag" name="tag" value={query.tag} /><Choice label="Severity" name="severity" options={levels.map((x, i) => [String(i), x])}
        value={query.severity} optional="Any active severity" />
    </Filters>
    <div className="stack">
      <Panel title="Assets">{!value ? <State error={error} retry={refresh} /> : !value.items.length ? <State>No matching assets.</State> :
        <div className="table-wrap"><table><thead><tr><th>Host</th><th>Status</th><th>Site / environment</th>{!traffic && <><th>CPU</th><th>RAM</th><th>Disk</th></>}{!hardware && <th>Network</th>}<th>Last seen</th></tr></thead>
          <tbody>{value.items.map(a => <tr key={a.id}><td><button className="link-button" onClick={() => navigate("asset", { id: a.id })}>{a.name}</button>
            <div className="muted">{a.group}{a.demo && " · Demo"}</div></td><td><Pill>{a.status}</Pill></td>
            <td>{a.site} / {a.environment}</td>{!traffic && <><td>{percentage(a.metrics?.cpu)}</td><td>{percentage(a.metrics?.ram)}</td>
            <td>{percentage(a.metrics?.disk)}</td></>}{!hardware && <td>{network(a.metrics?.networkBps)}</td>}<td>{date(a.lastSeen)}</td></tr>)}</tbody></table></div>}
        {value && <Paging data={value} onPage={page => navigate("noc", { ...query, page: String(page) })} />}</Panel>
      <Panel title="Active Zabbix problems" action={<Button size="sm" variant="ghost" onClick={() => navigate("alerts", { source: "zabbix", status: "Active" })}>View all</Button>}>
        {problems.value ? <AlertLinks items={problems.value.items} navigate={navigate} /> : <State error={problems.error} retry={problems.refresh} />}
      </Panel>
    </div></>;
}

export function AssetDetail({ query, navigate, revision, user }: ViewProps) {
  const { value, error, refresh } = useRead<AssetResponse>("/assets/" + encodeURIComponent(query.id || ""), revision);
  if (!value) return <State error={error} retry={refresh} />;
  const { asset, status, metrics, alerts, incidents, identities } = value;
  return <><Back onClick={() => navigate("noc")}>Back to NOC</Back>
    <Heading title={asset.name} description={asset.site + " · " + asset.environment}><Pill>{status}</Pill></Heading>
    <div className="detail-grid"><div className="stack">
      <Panel title="Asset information"><Fields entries={[["Asset ID", asset.id], ["Status updated", date(asset.statusAt)], ["Last seen", date(asset.lastSeen)],
        ["Host group", asset.group], ["Tags", asset.tags.join(", ") || "—"]]} /></Panel>
      <AssetMetricsPanel metrics={metrics} />
      <Panel title="Source identities">{identities.map(item => <details key={item.id}><summary>{item.source} · {item.instance} · {item.externalId}</summary>
        {user.role === "Admin" && <ActionForm submit="Link identity" onSubmit={f => request("/identities/" + item.id + "/link", "POST", { targetAssetId: field(f, "asset") })}
          onSaved={refresh}><Field label="Target asset ID (same site)" name="asset" required /></ActionForm>}</details>)}</Panel>
    </div><div className="stack">
      <Panel title="Alert history"><AlertLinks items={alerts} navigate={navigate} /></Panel>
      <Panel title="Linked incidents"><IncidentLinks items={incidents} navigate={navigate} /></Panel>
    </div></div></>;
}

export function Incidents({ query, navigate, revision, user, title, destination = "incidents", fixedStatus, preserveQueue }: ViewProps & {
  destination?: string; fixedStatus?: string; preserveQueue?: boolean;
}) {
  const { value, error, refresh } = useRead<Page<Incident>>(
    "/incidents?" + searchString(fixedStatus ? { ...query, status: fixedStatus } : query), revision);
  const report = title === "Incident Reports" || query.mode === "reports";
  const review = title === "Post-Incident Review";
  const analysis = title === "Root Cause Analysis" || query.mode === "rca";
  const timeline = title === "Incident Timeline" || query.mode === "timeline";
  const showWarRoom = analysis || query.minPriority === "3" || query.mode === "war-room";
  const summaryMode = report ? "report" : review ? "review" : analysis ? "analysis" : null;
  function openIncident(id: string) {
    navigate("incident", { id, ...(preserveQueue ? { queue: destination, queueFilters: queueContext(query, "incident") } : {}) });
  }
  const description = analysis ? "Open an incident to inspect linked evidence, affected services and AI analysis." :
    review ? "Review closed incidents and their recorded resolutions." :
    report ? "Review incident counts and time to resolution for the current selection." :
    timeline ? "Chronological timeline of opened, acknowledged, and closed incidents across sites." :
    query.minPriority === "3" ? "High and critical incidents" : "Track investigation, ownership, and resolution";
  const timelineEvents = timeline && value ? value.items
    .flatMap(inc => [
      { key: inc.id + ":open", at: inc.openedAt, label: "Opened", incident: inc },
      ...(inc.acknowledgedAt ? [{ key: inc.id + ":ack", at: inc.acknowledgedAt, label: "Acknowledged", incident: inc }] : []),
      ...(inc.closedAt ? [{ key: inc.id + ":close", at: inc.closedAt, label: "Closed", incident: inc }] : []),
    ])
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 40) : [];
  return <><Heading title={title || "Incidents"} description={description}>
      <Button variant={showWarRoom ? "secondary" : "outline"} onClick={() => navigate(destination, { ...query, mode: showWarRoom ? "" : "war-room" })}>
        {showWarRoom ? "Hide War Room" : "Open War Room"}
      </Button>
      <Button variant="outline" onClick={() => navigate("operations", { tab: "Triage" })}>Open triage</Button>
    </Heading>
    {showWarRoom && <NocWarRoomPanel revision={revision} user={user} navigate={navigate} />}
    <Filters query={query} onApply={q => navigate(destination, q)}><Field label="Search" name="q" value={query.q} />
      {!fixedStatus && <Choice label="Status" name="status" options={incidentStates} value={query.status} optional="All statuses" />}</Filters>
    {destination === "soc-incident-reports" && <SocIncidentMetrics query={query} revision={revision} onApply={next => navigate(destination, next)} />}
    {summaryMode && value && <IncidentSummaryPanel items={value.items} total={value.total} mode={summaryMode} />}
    {timeline && value && (
      <Panel title="Cross-incident chronological timeline">
        {!timelineEvents.length ? <State>No incident timeline events recorded yet.</State> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th scope="col">Time</th><th scope="col">Milestone</th><th scope="col">Incident</th><th scope="col">Priority</th><th scope="col">Owner</th></tr></thead>
              <tbody>
                {timelineEvents.map(ev => (
                  <tr key={ev.key}>
                    <td>{date(ev.at)}</td>
                    <td><Pill tone={ev.label === "Closed" ? "healthy" : ev.label === "Opened" ? "high" : "medium"}>{ev.label}</Pill></td>
                    <td><button className="link-button" onClick={() => navigate("incident", { id: ev.incident.id })}>{ev.incident.title}</button></td>
                    <td><Pill>{levels[ev.incident.priority]}</Pill></td>
                    <td>{ev.incident.owner || "Unassigned"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    )}
    <Panel title={review ? "Incident reviews" : analysis ? "Incidents to investigate" : "Incident queue"}>
      {!value ? <State error={error} retry={refresh} /> : !value.items.length ? <State>No incidents match this view. Select alerts to create an incident.</State> :
        <div className="table-wrap"><table><thead><tr><th>Incident</th><th>Priority</th><th>Status</th><th>Owner</th><th>Opened</th><th>Closed</th>{review && <th>Resolution</th>}</tr></thead>
          <tbody>{value.items.map(x => <tr key={x.id}><td><button className="link-button" onClick={() => openIncident(x.id)}>{x.title}</button>
            {x.demo && <div className="muted">Demo</div>}</td><td><Pill>{levels[x.priority]}</Pill></td><td><Pill>{x.status}</Pill></td>
            <td>{x.owner || "Unassigned"}</td><td>{date(x.openedAt)}</td><td>{date(x.closedAt)}</td>
            {review && <td>{x.resolution?.trim() ? x.resolution : <Pill tone="medium">Needs resolution</Pill>}</td>}</tr>)}</tbody></table></div>}
      {value && <Paging data={value} onPage={page => navigate(destination, { ...query, page: String(page) })} />}
    </Panel></>;
}

export function IncidentDetail({ query, navigate, revision, user }: ViewProps) {
  const id = encodeURIComponent(query.id || "");
  const { value, error, refresh } = useRead<IncidentResponse>("/incidents/" + id, revision);
  const ai = useRead<{ state: string; available: boolean }>("/ai", revision);
  if (!value) return <State error={error} retry={refresh} />;
  const { incident, alerts, assets, activity, analysis, services, checklistSteps } = value;
  const canEdit = user.role !== "Viewer";
  const queue = returnToQueue(query, "incident");
  return <><Back onClick={() => navigate(queue?.view || "incidents", queue?.query)}>Back to incidents</Back>
    <Heading title={incident.title} description={"Opened " + date(incident.openedAt)}><Pill>{incident.status}</Pill></Heading>
    <div className="detail-grid"><div className="stack">
      <Panel title="Incident details">
        {incident.description && <p className="description">{incident.description}</p>}
        <Fields entries={[["Priority", <Pill key="priority">{levels[incident.priority]}</Pill>], ["Owner", incident.owner],
          ["Resolved / closed", date(incident.closedAt)], ["Resolution", incident.resolution]]} /></Panel>
      <Panel title="Linked alerts"><AlertLinks items={alerts} navigate={navigate} />
        {canEdit && <IncidentAlertPicker key={id} id={id} demo={!!incident.demo} linked={alerts} revision={revision} onSaved={refresh} />}</Panel>
      {canEdit && <IncidentEvidence key={id} id={id} revision={revision} demo={!!incident.demo} onSaved={refresh} />}
      <Panel title="Affected assets">{assets.length ? <div className="mini-list">{assets.map(x => <button key={x.id} onClick={() => navigate("asset", { id: x.id })}>{x.name}</button>)}</div> : <State>No affected assets.</State>}</Panel>
      <IncidentServices services={services ?? []} navigate={navigate} />
      <Panel title="SOC Triage" action={analysis && <Pill>{analysis.state}</Pill>}>
        {analysis?.error && <State error={analysis.error} />}
        {analysis?.result && <AnalysisResult result={analysis.result} navigate={navigate} alerts={alerts} />}
        {analysis?.state === "Completed" && <>
          <p>{incident.reviewedAnalysisId === analysis.id && incident.analysisDecision
            ? `Human review: ${incident.analysisDecision}${incident.analysisReviewedBy ? ` by ${incident.analysisReviewedBy}` : ""}`
            : "Human review: pending"}</p>
          {canEdit && <div className="actions">{["Approved", "Rejected"].map(decision =>
            <ActionForm key={decision} submit={decision === "Approved" ? "Confirm analysis" : "Reject analysis"} onSaved={refresh}
              onSubmit={() => request("/incidents/" + id + "/analysis-review", "POST", { analysisId: analysis.id, decision })} />)}
          </div>}
          {canEdit && <ActionForm key={analysis.id} submit="Save corrected analysis" onSaved={refresh} onSubmit={f => request("/incidents/" + id + "/analysis-review", "POST", { analysisId: analysis.id, decision: "Edited", correction: field(f, "correction") })}>
            <label>Corrected assessment<textarea name="correction" maxLength={2000} required /></label>
          </ActionForm>}
        </>}
        {value.analysisHistory?.map(run => <details key={run.id}><summary>{date(run.createdAt)} · {run.state} · {run.model}</summary>
          {run.result && <AnalysisResult result={run.result} navigate={navigate} alerts={alerts} />}
          {run.error && <State error={run.error} />}
        </details>)}
        {ai.value?.state === "Disabled" && <State>OpenRouter is disabled.</State>}
        {ai.value?.state === "Configured" && !ai.value.available && <State>Configure the per-attempt budget before requesting analysis.</State>}
        {ai.error && <State error={ai.error} retry={ai.refresh} />}
        {ai.value?.state === "Configured" && ai.value.available && canEdit && analysis?.state !== "Queued" &&
          <ActionForm submit="Analyze" onSaved={refresh} onSubmit={() => request("/incidents/" + id + "/analysis", "POST")}>
            <p className="muted">Sends linked alert metadata and selected network evidence summaries to the configured AI provider.</p>
          </ActionForm>}
      </Panel>
    </div><div className="stack">
      <IncidentWorkflow incident={incident} steps={checklistSteps ?? []} canEdit={canEdit} refresh={refresh} />
      <SocIncidentFollowUpsPanel incident={incident} canEdit={canEdit} revision={revision} onChanged={refresh} />
      {canEdit && <Panel title="Investigation">
        <ActionForm key={incident.status + incident.owner} submit="Save changes" onSaved={refresh} onSubmit={f => {
          const resolution = field(f, "resolution");
          if (resolution === reviewTemplate && incident.resolution !== reviewTemplate) {
            throw new Error("Add your review notes or clear the template before saving.");
          }
          return request("/incidents/" + id, "POST", {
            status: field(f, "status"), owner: optional(f, "owner"), clearOwner: !field(f, "owner"),
            resolution, comment: optional(f, "comment"),
          });
        }}><Choice label="Status" name="status" options={incidentStates} value={incident.status} />
          <Field label="Owner username" name="owner" value={incident.owner} />
          <ResolutionField incident={incident} />
          <label className="field wide"><span>Comment</span><textarea name="comment" maxLength={4000} /></label>
        </ActionForm>
      </Panel>}
      <Panel title="Activity"><Timeline items={activity} /></Panel>
      <RelatedKnowledgePanel revision={revision} keywords={[incident.title, ...assets.map(a => a.name)]} navigate={navigate} />
    </div></div></>;
}

function ResolutionField({ incident }: { incident: Incident }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const closed = incident.status === "Closed";
  const [hasNotes, setHasNotes] = useState(!!incident.resolution?.trim());
  return <div className="wide">
    <label className="field"><span>Resolution</span><textarea ref={input} name="resolution" defaultValue={incident.resolution}
      maxLength={8000} onChange={event => setHasNotes(!!event.target.value.trim())} /></label>
    {closed && <Button size="sm" type="button" variant="outline" disabled={hasNotes} onClick={() => {
      if (!input.current || input.current.value.trim()) return;
      input.current.value = reviewTemplate;
      input.current.focus();
      input.current.setSelectionRange("What happened:\n".length, "What happened:\n".length);
      setHasNotes(true);
    }}>Insert post-incident review template</Button>}
  </div>;
}

function RelatedKnowledgePanel({ revision, keywords, navigate }: { revision: number; keywords: string[]; navigate: Navigate }) {
  const articles = useRead<NocRecordItem[]>("/noc/records/knowledge", revision);
  const terms = keywords.join(" ").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4);
  const matched = (articles.value ?? []).filter(a => {
    if (a.status === "Archived") return false;
    if (!terms.length) return true;
    const hay = `${a.title} ${a.reference || ""} ${a.summary || ""}`.toLowerCase();
    return terms.some(t => hay.includes(t));
  }).slice(0, 5);
  if (!matched.length) return null;
  return (
    <Panel title="Related SOPs & Known Issues" action={<Button type="button" size="xs" variant="ghost" onClick={() => navigate("noc-knowledge", { section: "sop" })}>All KB</Button>}>
      <div className="stack">
        {matched.map(article => (
          <details key={article.id}>
            <summary><strong>{article.title}</strong> {article.reference && <span className="muted">· {article.reference}</span>}</summary>
            {article.summary && <NocMarkdown text={article.summary} />}
          </details>
        ))}
      </div>
    </Panel>
  );
}

type ParsedAnalysis = {
  summary: string;
  impact: string;
  observedFacts: string[];
  hypotheses: string[];
  recommendedChecks: string[];
  alertIds: string[];
};

function parseAnalysisResult(raw: string): ParsedAnalysis | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return null;
    const strings = (value: unknown) =>
      Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    const summary = typeof parsed.summary === "string" ? parsed.summary : "";
    const impact = typeof parsed.impact === "string" ? parsed.impact : "";
    const observedFacts = strings(parsed.observedFacts);
    const hypotheses = strings(parsed.hypotheses);
    const recommendedChecks = strings(parsed.recommendedChecks);
    const alertIds = strings(parsed.alertIds);
    if (!summary && !impact && !observedFacts.length && !hypotheses.length && !recommendedChecks.length) return null;
    return { summary, impact, observedFacts, hypotheses, recommendedChecks, alertIds };
  } catch {
    return null;
  }
}

function AnalysisResult({ result, navigate, alerts }: { result: string; navigate: Navigate; alerts: Alert[] }) {
  const parsed = parseAnalysisResult(result);
  if (!parsed) return <State error="AI analysis output could not be formatted." />;
  return <div className="stack" lang="th">
    {parsed.summary && <p>{parsed.summary}</p>}{parsed.impact && <p>{parsed.impact}</p>}
    <Fields entries={[["Observed facts", parsed.observedFacts.join("\n") || "—"], ["Hypotheses", parsed.hypotheses.join("\n") || "—"],
      ["Recommended checks", parsed.recommendedChecks.join("\n") || "—"]]} />
    {parsed.alertIds.length > 0 && <div className="mini-list" aria-label="Referenced evidence">{[...new Set(parsed.alertIds)].map(id => {
      const alert = alerts.find(item => item.id === id);
      return alert ? <button key={id} className="link-button" onClick={() => navigate("alert", { id })}>{alert.source} · {alert.title}</button>
        : <span key={id}>Evidence reference · {id}</span>;
    })}</div>}
  </div>;
}

function AlertLinks({ items, navigate }: { items: Alert[]; navigate: Navigate }) {
  return items.length ? <div className="mini-list">{items.map(x => <button key={x.id} onClick={() => navigate("alert", { id: x.id })}>
    <span>{x.title}</span><Pill>{levels[x.severity]}</Pill></button>)}</div> : <State>No alerts to show.</State>;
}

function IncidentLinks({ items, navigate }: { items: Incident[]; navigate: Navigate }) {
  return items.length ? <div className="mini-list">{items.map(x => <button key={x.id} onClick={() => navigate("incident", { id: x.id })}>
    <span>{x.title}</span><Pill>{x.status}</Pill></button>)}</div> : <State>No linked incidents.</State>;
}

const percentage = (x?: number | null) => x == null ? "—" : x.toFixed(1) + "%";
const network = (x?: number | null) => x == null ? "—" : (x / 1_000_000).toFixed(2) + " Mb/s";
