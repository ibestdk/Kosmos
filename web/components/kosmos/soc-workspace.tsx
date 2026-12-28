import { Button } from "@/components/ui/button";
import { date, searchString, type Query, useRead } from "./api";
import { Panel, State } from "./shared";
import type { ViewProps } from "./views";

type Rule = { label: string; value: number; key: string; lastSeen?: string };
type Entry = { label: string; view: string; query?: Query; access?: "operate" | "admin" };

const groups: { title: string; entries: Entry[] }[] = [
  { title: "Monitor and investigate", entries: [
    { label: "Wazuh alerts", view: "soc" },
    { label: "Event Search", view: "soc-event-search" },
    { label: "Observed Detections", view: "soc-detections" },
    { label: "Alert correlation and triage", view: "operations", query: { tab: "Triage" } },
    { label: "Threat Intelligence and IOC watchlist", view: "threat-intelligence", access: "operate" },
    { label: "Vulnerability Management", view: "soc-vulnerabilities", access: "operate" },
    { label: "IP Investigation", view: "investigation", access: "operate" },
    { label: "OPNsense firewall events", view: "firewall", query: { kind: "Firewall" }, access: "operate" },
    { label: "Suricata evidence", view: "firewall", query: { kind: "Suricata" }, access: "operate" },
  ] },
  { title: "Respond and review", entries: [
    { label: "Incident queue", view: "incidents" },
    { label: "Incident evidence and AI analysis", view: "soc-incident-analysis" },
    { label: "Post-Incident Review", view: "soc-incident-review" },
    { label: "Incident Reports", view: "soc-incident-reports" },
  ] },
  { title: "Audit and integrations", entries: [
    { label: "Login audit", view: "settings", query: { tab: "auth" }, access: "admin" },
    { label: "Activity audit", view: "settings", query: { tab: "audit" }, access: "admin" },
    { label: "Security integration settings", view: "integrations", access: "admin" },
  ] },
];
const timeScopedViews = new Set(["soc", "soc-event-search", "soc-detections", "threat-intelligence", "investigation", "firewall"]);

export function socHours(hours: string | undefined) {
  return hours && ["1", "24", "72", "168"].includes(hours) ? hours : "24";
}

export function SocWorkspace({ query, navigate, revision, user }: ViewProps) {
  const hours = socHours(query.hours);
  function open(entry: Entry) {
    navigate(entry.view, { ...entry.query, ...(timeScopedViews.has(entry.view) ? { hours } : {}) });
  }
  return <div className="stack">
    <div className="page-heading"><div>
      <h1>SOC Dashboard</h1>
      <p>Review security signals and open the evidence, response and audit workflows available to your role.</p>
    </div></div>
    <SocWorkQueue hours={hours} revision={revision} navigate={navigate} />
    <nav className="detail-grid" aria-label="SOC workflows">
      {groups.map(group => {
        const entries = group.entries.filter(entry => !entry.access ||
          user.role === "Admin" || (entry.access === "operate" && user.role === "Operator"));
        return entries.length > 0 && <Panel key={group.title} title={group.title}>
          <div className="mini-list">{entries.map(entry =>
            <button type="button" key={entry.label} onClick={() => open(entry)}>{entry.label}</button>
          )}</div>
        </Panel>;
      })}
    </nav>
    <Panel title="Triage shortcuts">
      <div className="actions">
        <Button type="button" variant="outline" onClick={() => navigate("soc", { hours, team: "New", sort: "severity" })}>New Wazuh alerts</Button>
        <Button type="button" variant="outline" onClick={() => navigate("soc", { hours, severity: "4" })}>Critical Wazuh alerts</Button>
        <Button type="button" variant="outline" onClick={() => navigate("incidents", { mine: "true" })}>My incidents</Button>
        <Button type="button" variant="outline" onClick={() => navigate("incidents", { minPriority: "3" })}>High and critical incidents</Button>
      </div>
    </Panel>
    <ObservedWazuhRules {...{ hours, navigate, revision }} />
  </div>;
}

function SocWorkQueue({ hours, revision, navigate }: Pick<ViewProps, "revision" | "navigate"> & { hours: string }) {
  const newFilter = { hours, team: "New", sort: "severity" };
  const criticalFilter = { hours, severity: "4", team: "New" };
  const incidentFilter = { minPriority: "3", status: "Open" };
  const newAlerts = useRead<{ total: number }>("/alerts?" + searchString({ ...newFilter, source: "wazuh" }), revision);
  const criticalAlerts = useRead<{ total: number }>("/alerts?" + searchString({ ...criticalFilter, source: "wazuh" }), revision);
  const incidents = useRead<{ total: number }>("/incidents?" + searchString(incidentFilter), revision);
  const queues = [
    { label: "New Wazuh alert groups", data: newAlerts, view: "soc", query: newFilter },
    { label: "New critical Wazuh alert groups", data: criticalAlerts, view: "soc", query: criticalFilter },
    { label: "Open high and critical incidents", data: incidents, view: "incidents", query: incidentFilter },
  ];
  return <Panel title="Needs attention">
    <p className="muted">Wazuh groups last seen in the past {hours} hours. Incident counts include all open incidents in the selected priority range.</p>
    <div className="mini-list">{queues.map(({ label, data, view, query }) =>
      <button type="button" key={label} onClick={() => navigate(view, query)}>
        <span>{label}</span><strong>{data.error ? "Unavailable" : data.value?.total?.toLocaleString() ?? "Loading…"}</strong>
      </button>)}</div>
  </Panel>;
}

export function ObservedWazuhRules({ hours: requestedHours, navigate, revision }: Pick<ViewProps, "navigate" | "revision"> & { hours: string }) {
  const hours = socHours(requestedHours);
  const { value, error, refresh } = useRead<Rule[]>("/overview/source-widgets/wazuh-rules?" + new URLSearchParams({ hours }), revision);
  return <Panel title="Most frequent Wazuh rules" action={<Button type="button" variant="outline" size="sm" onClick={refresh}>Refresh rules</Button>}>
    <p className="muted">Up to ten rules by alert groups last seen in the past {hours} hours. This view does not verify rule configuration or collection coverage.</p>
    {error ? <State error={error} retry={refresh} /> : !value ? <State /> :
      value.length === 0 ? <State>No Wazuh rule groups were reported in this window.</State> :
      <div className="mini-list">{value.map(rule =>
        <button type="button" key={rule.key} onClick={() => navigate("soc", { hours, rule: rule.key })}>
          <span>{rule.label} <small>Rule {rule.key}{rule.lastSeen && <> · Last seen {date(rule.lastSeen)}</>}</small></span>
          <strong>{rule.value.toLocaleString()}</strong>
        </button>
      )}</div>}
  </Panel>;
}
