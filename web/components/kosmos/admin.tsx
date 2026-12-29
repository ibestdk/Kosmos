import dynamic from "next/dynamic";
import { Country } from "./country";
import { useState } from "react";
import { Check, Copy, KeyRound, RefreshCw, ShieldCheck, ShieldOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { request, useRead, date, searchString, type Activity, type Integration, type Page } from "./api";
import { copyToClipboard } from "./clipboard";
import { ActionForm, Choice, Field, Fields, Paging, Panel, Pill, State, field, optional } from "./shared";
import { notifyError, notifySuccess } from "./toast";
import type { ViewProps } from "./views";
import { buildAgentAutoUpdateSnippet, buildAgentDeploySnippet } from "./v0250-models";

const NotificationSettings = dynamic(() => import("./notifications").then(mod => mod.NotificationSettings), {
  loading: () => <State>Loading notification settings…</State>,
});
const NetworkRuleSettings = dynamic(() => import("./network-rules").then(mod => mod.NetworkRuleSettings), {
  loading: () => <State>Loading network rules…</State>,
});
const InstallationWizard = dynamic(() => import("./setup").then(mod => mod.InstallationWizard), {
  loading: () => <State>Loading setup wizard…</State>,
});
const OpenRouterSettings = dynamic(() => import("./openrouter").then(mod => mod.OpenRouterSettings), {
  loading: () => <State>Loading OpenRouter settings…</State>,
});

type Job = { id: string; integrationId: string; externalEventId: string; eventType: string; state: string; receivedAt: string; attempts: number; error?: string };
type Account = { id: string; userName: string; roles: string[] };
type Site = { name: string; environment: string };
type Setting = { key: string; value: string };

type OpenVpnStatus = { state: string; sessions: number; usableSessions: number; checkedAt: string };

function AgentVersionCell({ source }: { source: Integration }) {
  const isAgentSource = source.source === "traefik" || source.source === "npm" || source.source === "k3s" || source.source === "netbird-router";
  if (!isAgentSource) return <Pill tone="passive">Push / Passive</Pill>;
  if (!source.agentVersion) return <Pill tone="awaiting-data">Awaiting agent</Pill>;
  if (source.updateAvailable) {
    return (
      <div>
        <Pill tone="update-available">v{source.agentVersion} → Update</Pill>
        {source.serverVersion && <div className="muted">Server v{source.serverVersion}</div>}
      </div>
    );
  }
  return (
    <div>
      <Pill tone="up-to-date">v{source.agentVersion} · Up to date</Pill>
      {source.agentNodes && source.agentNodes.length > 0 && (
        <div className="muted">{source.agentNodes.map(n => n.nodeName).join(", ")}</div>
      )}
    </div>
  );
}

function IntegrationStatus({ sources }: { sources: ReturnType<typeof useRead<Integration[]>> }) {
  const vpn = useRead<OpenVpnStatus>("/integrations/openvpn-status");
  const syslog = useRead<{ enabled: boolean; lastReceived?: string }>("/integrations/syslog-status");
  return <Panel title="Connection status" action={<Button size="sm" variant="outline" onClick={() => { vpn.refresh(); syslog.refresh(); sources.refresh(); }}><RefreshCw size={13} /> Refresh status</Button>}>
    <div className="status-card-grid">
      <div className="status-health-card">
        <div className="status-health-card-head">
          <strong><ShieldCheck size={15} /> OPNsense OpenVPN</strong>
          <Pill>{vpn.value?.state || (vpn.error ? "Check failed" : "Checking")}</Pill>
        </div>
        <div className="muted">
          {vpn.value?.state === "Connected"
            ? `${vpn.value.sessions} active client sessions · ${vpn.value.usableSessions} with usable start time`
            : vpn.error || "Checking OpenVPN audit telemetry…"}
        </div>
        {vpn.value && <small className="muted">Checked {date(vpn.value.checkedAt)}</small>}
      </div>
      <div className="status-health-card">
        <div className="status-health-card-head">
          <strong><ShieldCheck size={15} /> OPNsense Syslog</strong>
          <Pill>{syslog.error ? "Check failed" : !syslog.value ? "Checking" :
            !syslog.value.enabled ? "Disabled" : syslog.value.lastReceived ? "Data received" : "Awaiting data"}</Pill>
        </div>
        <div className="muted">
          {syslog.value?.lastReceived ? "Last received " + date(syslog.value.lastReceived) : syslog.error || "Filterlog, HAProxy, Suricata, Audit, Gateways, Kernel, OpenVPN, Unbound"}
        </div>
      </div>
    </div>
    <h3>Configured source &amp; agent version evidence</h3>
    {sources.error && <State error={sources.error} retry={sources.refresh} />}
    {!sources.value && !sources.error && <State>Loading configured sources…</State>}
    {sources.value?.length === 0 && <State>No configured ingestion sources.</State>}
    {!!sources.value?.length && <div className="table-wrap"><table>
      <thead><tr><th>Source</th><th>Site</th><th>Agent version</th><th>Last received</th><th>Last processed</th><th>Failed</th><th>Key status</th></tr></thead>
      <tbody>{sources.value.map(source => <tr key={source.id}>
        <td><strong>{source.name}</strong><div className="muted"><Pill>{source.source}</Pill> {source.instance}{source.demo && " · Demo"}</div></td>
        <td>{source.site}</td>
        <td><AgentVersionCell source={source} /></td>
        <td className="cell-nowrap">{source.lastReceived ? date(source.lastReceived) : "No receipt recorded"}</td>
        <td className="cell-nowrap">{source.lastProcessed ? date(source.lastProcessed) : "No processing recorded"}</td>
        <td>{source.failures ? <strong className="error">{source.failures.toLocaleString()}</strong> : "0"}</td>
        <td><Pill tone={source.keyActive === true ? "key-active" : source.keyActive === false ? "key-revoked" : undefined}>
          {source.keyActive === true ? "Active" : source.keyActive === false ? "Revoked" : "Unavailable"}
        </Pill></td>
      </tr>)}</tbody>
    </table></div>}
  </Panel>;
}

export function Integrations({ query, navigate, revision, title }: ViewProps) {
  const data = useRead<Integration[]>("/integrations", revision);
  const sites = useRead<Site[]>("/sites");
  const state = query.state || "Failed";
  const jobs = useRead<Page<Job>>("/jobs?" + searchString({ state, page: query.page || "" }), revision);
  const [secret, setSecret] = useState<{ id: string; key: string; name?: string; source?: string; instance?: string; site?: string }>();
  const [copiedPart, setCopiedPart] = useState<"" | "key" | "snippet" | "autoupdate">("");
  const [confirm, setConfirm] = useState("");

  async function handleCopy(text: string, part: "key" | "snippet" | "autoupdate", label: string) {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedPart(part);
      notifySuccess(`${label} copied to clipboard.`);
      window.setTimeout(() => setCopiedPart(cur => (cur === part ? "" : cur)), 1800);
    } else {
      notifyError("Clipboard copy failed. Select the text manually to copy.", "Clipboard unavailable");
    }
  }

  async function credential(item: Integration, action: "rotate" | "revoke") {
    setConfirm("");
    try {
      const result = await request<{ id: string; key: string } | undefined>(`/integrations/${item.id}/credential/${action}`, "POST");
      if (result) {
        setSecret({ ...result, name: item.name, source: item.source, instance: item.instance, site: item.site });
        notifySuccess(`Rotated ingestion key for ${item.name}.`);
      } else {
        setSecret(undefined);
        notifySuccess(`Revoked ingestion key for ${item.name}.`);
      }
      data.refresh();
    } catch (e) {
      notifyError(e instanceof Error ? e.message : "Credential action failed.", "Credential update failed");
    }
  }

  const allSources = data.value ?? [];
  const activeKeyCount = allSources.filter(x => x.keyActive).length;
  const updateNeededCount = allSources.filter(x => x.updateAvailable).length;
  const failedTotal = allSources.reduce((acc, x) => acc + (x.failures ?? 0), 0);

  return <><div className="page-heading"><div><h1>{title || "Integrations"}</h1><p>Manage source scopes, ingestion keys, agent versions and delivery health</p></div></div>
    <nav className="section-tabs" aria-label="Integrations sections">
      <button aria-current={query.tab !== "status" ? "page" : undefined} onClick={() => navigate("integrations")}>Sources</button>
      <button aria-current={query.tab === "status" ? "page" : undefined} onClick={() => navigate("integrations", { tab: "status" })}>Connection status</button>
    </nav>
    {query.tab === "status" ? <IntegrationStatus sources={data} /> : <div className="stack">
      {data.value && (
        <div className="kpis">
          <div className="metric-card"><span>Configured sources</span><strong>{allSources.length}</strong></div>
          <div className="metric-card"><span>Active keys</span><strong>{activeKeyCount} / {allSources.length}</strong></div>
          <div className="metric-card">
            <span>Agent updates needed</span>
            <strong className={updateNeededCount > 0 ? "error" : undefined}>{updateNeededCount}</strong>
          </div>
          <div className="metric-card"><span>Failed deliveries</span><strong>{failedTotal.toLocaleString()}</strong></div>
        </div>
      )}

      {secret && (() => {
        const origin = typeof window === "undefined" ? "https://kosmos.example.internal" : window.location.origin;
        const snippet = secret.source ? buildAgentDeploySnippet(secret.source, secret.key, origin, secret.instance) : null;
        const autoUpdateSnippet = secret.source ? buildAgentAutoUpdateSnippet(secret.source) : null;
        return <Panel
          title={`Ingestion key${secret.name ? ` · ${secret.name}` : ""}`}
          action={<Button size="sm" variant="ghost" onClick={() => setSecret(undefined)}>Dismiss</Button>}
        >
          <div className="secret-reveal-box">
            <div className="actions">
              {secret.source && <Pill>{secret.source}</Pill>}
              {secret.instance && <code className="cell-mono">{secret.instance}</code>}
              {secret.site && <span className="muted">Site: {secret.site}</span>}
            </div>
            <p className="muted">Copy this key to your collector or agent environment. KOSMOS displays it once.</p>
            <div className="secret-code-bar">
              <pre>{secret.key}</pre>
              <Button variant="outline" size="sm" onClick={() => void handleCopy(secret.key, "key", "Ingestion key")}>
                {copiedPart === "key" ? <Check size={14} /> : <Copy size={14} />}
                {copiedPart === "key" ? "Copied" : "Copy key"}
              </Button>
            </div>
            {snippet && <>
              <p className="muted">Ready-to-deploy agent configuration snippet ({secret.instance || secret.source}):</p>
              <pre>{snippet}</pre>
              <div>
                <Button variant="outline" size="sm" onClick={() => void handleCopy(snippet, "snippet", "Deploy snippet")}>
                  {copiedPart === "snippet" ? <Check size={14} /> : <Copy size={14} />}
                  {copiedPart === "snippet" ? "Copied snippet" : "Copy deploy snippet"}
                </Button>
              </div>
            </>}
            {autoUpdateSnippet && <>
              <p className="muted">Enable Server-Synced Auto-Update (ISO 27001-safe host systemd timer, syncs to KOSMOS server version every 5m):</p>
              <pre>{autoUpdateSnippet}</pre>
              <div>
                <Button variant="outline" size="sm" onClick={() => void handleCopy(autoUpdateSnippet, "autoupdate", "Auto-update command")}>
                  {copiedPart === "autoupdate" ? <Check size={14} /> : <Copy size={14} />}
                  {copiedPart === "autoupdate" ? "Copied auto-update" : "Copy auto-update command"}
                </Button>
              </div>
            </>}
          </div>
        </Panel>;
      })()}

      <Panel title="Configured sources">
        {!data.value ? <State error={data.error} retry={data.refresh} /> : data.value.length ? <div className="table-wrap"><table>
          <thead><tr><th>Name</th><th>Source / instance</th><th>Site</th><th>Agent version</th><th>Last received</th><th>Failed</th><th>Key &amp; actions</th></tr></thead>
          <tbody>{data.value.map(x => <tr key={x.id}>
            <td><strong>{x.name}</strong>{x.demo && <div className="muted">Demo</div>}</td>
            <td><Pill>{x.source}</Pill> <code className="cell-mono">{x.instance}</code></td>
            <td>{x.site}</td>
            <td><AgentVersionCell source={x} /></td>
            <td className="cell-nowrap">{date(x.lastReceived)}<div className="muted">proc {date(x.lastProcessed)}</div></td>
            <td>{x.failures ? <strong className="error">{x.failures}</strong> : "0"}</td>
            <td>
              <div className="key-cell">
                <Pill tone={x.keyActive ? "key-active" : "key-revoked"}>{x.keyActive ? "Active" : "Revoked"}</Pill>
                {confirm.startsWith(x.id + ":") ? <div className="key-actions">
                  <Button
                    size="xs"
                    variant={confirm.endsWith(":revoke") ? "outline" : "default"}
                    className={confirm.endsWith(":revoke") ? "btn-revoke" : undefined}
                    onClick={() => void credential(x, confirm.endsWith(":rotate") ? "rotate" : "revoke")}
                  >
                    Confirm {confirm.split(":")[1]}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setConfirm("")}>Cancel</Button>
                </div> : <div className="key-actions">
                  <Button size="xs" variant="outline" className="btn-rotate" onClick={() => setConfirm(x.id + ":rotate")}>
                    <KeyRound size={12} /> Rotate
                  </Button>
                  {x.keyActive && <Button size="xs" variant="outline" className="btn-revoke" onClick={() => setConfirm(x.id + ":revoke")}>
                    <ShieldOff size={12} /> Revoke
                  </Button>}
                </div>}
              </div>
            </td>
          </tr>)}</tbody></table></div> : <State>No integrations configured.</State>}
      </Panel>
      <Panel title="Add integration">
        {!sites.value ? <State error={sites.error} retry={sites.refresh} /> : sites.value.length ? <ActionForm submit="Create integration" onSaved={data.refresh}
          onSubmit={async f => {
            const nameVal = field(f, "name");
            const src = field(f, "source");
            const inst = field(f, "instance");
            const siteVal = field(f, "site");
            const created = await request<{ id: string; key: string }>("/integrations", "POST", {
              name: nameVal,
              source: src,
              instance: inst,
              site: siteVal,
              sourceBaseUrl: optional(f, "url"),
              demo: siteVal.startsWith("demo-"),
            });
            setSecret({ ...created, name: nameVal, source: src, instance: inst, site: siteVal });
          }}>
          <Field label="Name" name="name" required />
          <Choice label="Source" name="source" options={[
            ["zabbix", "Zabbix"],
            ["wazuh", "Wazuh"],
            ["traefik", "Traefik (Ingress Agent)"],
            ["npm", "Nginx Proxy Manager (Ingress Agent)"],
            ["k3s", "K3s Ingress (Ingress Agent)"],
            ["netbird-router", "NetBird Router (Pre-NAT Flow Agent)"],
            ["application", "Application log"],
          ]} />
          <Field label="Source instance" name="instance" required /><Choice label="Site" name="site" options={sites.value.map(x => x.name)} />
          <Field label="Source base URL" name="url" type="url" />
        </ActionForm> : <State>Create a site in Settings before adding an integration.</State>}
      </Panel>
      <Panel title="Delivery jobs" action={<select aria-label="Delivery state" value={state} onChange={e => navigate("integrations", { state: e.target.value })}>
        <option>Failed</option><option>Queued</option><option>Processed</option></select>}>
        {!jobs.value ? <State error={jobs.error} retry={jobs.refresh} /> : !jobs.value.items.length ? <State>No {state.toLowerCase()} jobs.</State> :
          <div className="table-wrap"><table><thead><tr><th>External event</th><th>Type</th><th>Received</th><th>Attempts</th><th>Error</th><th>Action</th></tr></thead>
            <tbody>{jobs.value.items.map(j => <tr key={j.id}><td>{j.externalEventId}</td><td>{j.eventType}</td><td>{date(j.receivedAt)}</td>
              <td>{j.attempts}</td><td>{j.error || "—"}</td><td>{j.state === "Failed" && <ActionForm submit="Retry" onSaved={jobs.refresh}
                onSubmit={() => request("/jobs/" + j.id + "/retry", "POST")} />}</td></tr>)}</tbody></table></div>}
        {jobs.value && <Paging data={jobs.value} onPage={page => navigate("integrations", { state, page: String(page) })} />}
      </Panel>
      <Panel title="Send a test webhook">
        <pre>{`curl -X POST "${typeof window === "undefined" ? "http://localhost:8080" : window.location.origin}/api/v1/ingest/zabbix" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Ingestion-Key: YOUR_KEY" \\\n  --data-binary @examples/zabbix-problem.json`}</pre>
        <p className="muted">Set sourceInstance in the sample to the integration’s source instance.</p>
      </Panel>
    </div>}</>;
}

const settingLabels = [
  ["GroupingMinutes", "Wazuh grouping window (minutes)", "15"],
  ["StaleMinutes", "Stale threshold (minutes)", "15"],
  ["RawRetentionDays", "Raw event retention (days)", "30"],
  ["MetricRetentionDays", "Metric retention (days)", "30"],
  ["AuditRetentionDays", "Audit retention (days)", "365"],
];

export function SettingsView(props: ViewProps) {
  const { query, navigate, title } = props;
  const tab = query.tab || "system";
  return <><div className="page-heading"><div><h1>{title || "Settings"}</h1>
    {!title && <p>Access, operations policy and audit evidence</p>}</div></div>
    {!title && <nav className="section-tabs" aria-label="Settings sections">
      {[["system", "System"], ["openrouter", "OpenRouter"], ["notifications", "Notifications"], ["network-rules", "Network rules"], ["setup", "Setup"], ["users", "Users"], ["auth", "Login audit"], ["audit", "Activity audit"]].map(([key, label]) =>
        <button key={key} aria-current={tab === key ? "page" : undefined} onClick={() => navigate("settings", { tab: key })}>{label}</button>)}
    </nav>}
    {tab === "auth" || tab === "audit" ? <Audit key={tab} {...props} auth={tab === "auth"} /> :
      tab === "users" ? <Users {...props} /> : tab === "openrouter" ? <OpenRouterSettings /> :
      tab === "notifications" ? <NotificationSettings revision={props.revision} /> : tab === "network-rules" ? <NetworkRuleSettings navigate={navigate} /> :
      tab === "setup" ? <InstallationWizard navigate={navigate} /> : <SystemSettings />}
  </>;
}

function Users({ query, navigate }: ViewProps) {
  const users = useRead<Page<Account>>("/users?page=" + encodeURIComponent(query.page || "1"));
  return <div className="stack">
    <Panel title="Users">
      {!users.value ? <State error={users.error} retry={users.refresh} /> : <div className="table-wrap"><table>
        <thead><tr><th>Username</th><th>Roles</th><th>Change role</th></tr></thead>
        <tbody>{users.value.items.map(x => <tr key={x.id}><td>{x.userName}</td><td>{x.roles.join(", ")}</td>
          <td>{x.userName.startsWith("oidc-") ? <span className="muted">Managed by Authentik</span> : <ActionForm submit="Save" onSaved={users.refresh}
            onSubmit={f => request("/users/" + x.id + "/role", "POST", { role: field(f, "role") })}>
            <Choice label="Role" name="role" options={["Admin", "Operator", "Viewer"]} value={x.roles[0]} /></ActionForm>}</td></tr>)}</tbody></table></div>}
      {users.value && <Paging data={users.value} onPage={page => navigate("settings", { tab: "users", page: String(page) })} />}
    </Panel>
    <Panel title="Add local user"><ActionForm submit="Create user" onSaved={users.refresh} onSubmit={f => request("/users", "POST", {
      username: field(f, "username"), password: String(f.get("password") || ""), role: field(f, "role"),
    })}><Field label="Username" name="username" required /><Field label="Password" name="password" type="password" required />
      <Choice label="Role" name="role" options={["Viewer", "Operator", "Admin"]} /></ActionForm></Panel>
  </div>;
}

export function SitesPanel() {
  const sites = useRead<Site[]>("/sites");
  return <Panel title="Sites and environments">
      {!sites.value ? <State error={sites.error} retry={sites.refresh} /> : <div className="mini-list">{sites.value.map(x =>
        <div key={x.name}><strong>{x.name}</strong><span>{x.environment}</span></div>)}</div>}
      <ActionForm submit="Create site" onSaved={sites.refresh}
        onSubmit={f => request("/sites", "POST", { name: field(f, "name"), environment: field(f, "environment") })}>
        <Field label="Site" name="name" required /><Field label="Environment" name="environment" required /></ActionForm>
    </Panel>;
}

function SystemSettings() {
  const settings = useRead<Setting[]>("/settings");
  const [confirm, setConfirm] = useState(false);
  return <div className="stack">
    <SitesPanel />
    <Panel title="Grouping, freshness and retention">
      {!settings.value ? <State error={settings.error} retry={settings.refresh} /> : <div className="mini-list">
        {settingLabels.map(([key, label, defaultValue]) => <div key={key}>
          <ActionForm submit="Save" onSaved={settings.refresh}
            onSubmit={f => request("/settings", "POST", { key, value: Number(field(f, "value")) })}>
            <label className="field"><span>{label}</span><input className="setting-input" type="number" name="value" step="any"
              defaultValue={settings.value?.find(s => s.key === key)?.value || defaultValue} required /></label>
          </ActionForm></div>)}
      </div>}
    </Panel>
    <Panel title="Severity mapping">
      <ActionForm submit="Save mapping" onSaved={settings.refresh} onSubmit={f => request("/settings", "POST", {
        key: "Severity:" + field(f, "source") + ":" + field(f, "original"), value: Number(field(f, "value")),
      })}><Choice label="Source" name="source" options={["zabbix", "wazuh"]} /><Field label="Original severity" name="original" required />
        <Choice label="Normalized severity" name="value" options={[["0", "Informational"], ["1", "Low"], ["2", "Medium"], ["3", "High"], ["4", "Critical"]]} /></ActionForm>
      <div className="mini-list">{settings.value?.filter(x => x.key.startsWith("Severity:")).map(x => <div key={x.key}>{x.key}<span>{x.value}</span></div>)}</div>
    </Panel>
    <Panel title="Demo data"><p className="description">Reset removes demo sites, integrations, assets, alerts and incidents.</p>
      {!confirm ? <Button variant="outline" onClick={() => setConfirm(true)}>Reset demo data</Button> :
        <ActionForm submit="Confirm reset" onSubmit={() => request("/demo", "DELETE")}><Button type="button" variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button></ActionForm>}
    </Panel>
  </div>;
}

function reportedClient(event: Activity) {
  const agent = event.userAgent || "";
  const browser = /(?:Edg|EdgA|EdgiOS)\//.test(agent) ? "Edge" :
    /(?:OPR|OPiOS)\//.test(agent) ? "Opera" :
    /(?:Firefox|FxiOS)\//.test(agent) ? "Firefox" :
    /(?:Chrome|CriOS)\//.test(agent) ? "Chrome" :
    /Safari\//.test(agent) ? "Safari" : null;
  const platform = event.platform?.replace(/^"|"$/g, "") ||
    (/Windows/.test(agent) ? "Windows" :
      /Android/.test(agent) ? "Android" :
      /iPhone|iPad|iPod/.test(agent) ? "iOS" :
      /Macintosh/.test(agent) ? "macOS" :
      /Linux/.test(agent) ? "Linux" : null);
  return [browser, platform].filter(Boolean).join(" · ");
}

function Audit({ query, navigate, auth }: ViewProps & { auth: boolean }) {
  const [invalidRange, setInvalidRange] = useState(false);
  const after = auditDate(query.after);
  const before = auditDate(query.before);
  const exportIsScoped = [query.actor, query.ip, query.country, query.outcome].some(Boolean);
  const validRange = (!query.after || after) && (!query.before || before) && validAuditRange(query.after, query.before, auth);
  const exportParams = searchString({ after: query.after || "", before: query.before || "" });
  const { value, error, refresh } = useRead<Page<Activity> & { maxMindAttribution?: boolean; dbIpAttribution?: boolean }>(
    (auth ? "/auth-audit?" : "/audit?") + searchString(query));
  const tab = auth ? "auth" : "audit";
  return <Panel title={auth ? "Authentication events" : "Operational activity"}
    action={auth && !exportIsScoped && validRange && <a href={"/api/v1/auth-audit/export" + (exportParams ? "?" + exportParams : "")}>Export JSON</a>}>
    {auth && <p className="muted">{exportIsScoped
      ? "Export is unavailable while actor, IP, country or outcome filters are active. The export API supports date filters only."
      : "The JSON attachment contains up to 1,000 events in audit ID order and a cursor for a subsequent export. It uses the UTC dates shown here, or all accessible dates when no range is set."}</p>}
    {auth && <div className="actions" aria-label="Login audit shortcuts">
      {(["Failure", "Denied"] as const).map(outcome => <Button key={outcome} type="button" variant="outline" size="sm"
        aria-pressed={query.outcome === outcome} onClick={() => {
          setInvalidRange(false);
          navigate("settings", { ...query, tab, outcome: query.outcome === outcome ? "" : outcome, page: "" });
        }}>{outcome === "Failure" ? "Failed logins" : "Denied logins"}</Button>)}
    </div>}
    <form key={searchString(query)} className="filters" onSubmit={e => {
      e.preventDefault(); const f = new FormData(e.currentTarget);
      setInvalidRange(false);
      const start = field(f, "after"), end = field(f, "before");
      const utcStart = start ? auditDate(start + "Z") : "";
      const utcEnd = end ? auditDate(end + "Z") : "";
      const dates = { after: utcStart ? utcStart + "Z" : "", before: utcEnd ? utcEnd + "Z" : "" };
      if ((start && !utcStart) || (end && !utcEnd) || !validAuditRange(dates.after, dates.before, auth)) {
        setInvalidRange(true);
        return;
      }
      navigate("settings", { tab, actor: field(f, "actor"), ...dates, ...(auth
        ? { ip: field(f, "ip"), country: field(f, "country").toUpperCase(), outcome: field(f, "outcome") }
        : { entity: field(f, "entity"), action: field(f, "action") }) });
    }}>
      <Field label="Actor" name="actor" value={query.actor} />
      {auth ? <>
        <Field label="IP address" name="ip" value={query.ip} />
        <Field label="Country code" name="country" value={query.country} />
        <Choice label="Outcome" name="outcome" value={query.outcome} optional="Any" options={["Success", "Failure", "Denied"]} />
      </> : <>
        <Field label="Entity type" name="entity" value={query.entity} />
        <Field label="Action" name="action" value={query.action} />
      </>}
      <label className="field"><span>From (UTC, inclusive)</span><input type="datetime-local" name="after" step="1" defaultValue={after} /></label>
      <label className="field"><span>Before (UTC, exclusive)</span><input type="datetime-local" name="before" step="1" defaultValue={before} /></label>
      <Button variant="outline" type="submit">Apply filters</Button><Button variant="ghost" type="button" onClick={() => {
        setInvalidRange(false);
        navigate("settings", { tab });
      }}>Clear</Button>
    </form>
    {(invalidRange || !validRange) && <State error={auth ? "Choose a valid UTC range with From earlier than Before."
      : "Choose both UTC date bounds, no more than 90 days apart."} />}
    {!value ? <State error={error} retry={refresh} /> : !value.items.length ? <State>No audit events match this view.</State> :
      <div className="table-wrap"><table><thead><tr><th>Time</th><th>Actor</th><th>Action</th>
        {auth ? <><th>Method</th><th>Outcome</th><th>Observed IP / Location</th><th>Reported device</th></> : <><th>Entity</th><th>Detail</th><th>IP</th></>}<th>Evidence</th></tr></thead>
        <tbody>{value.items.map(x => <tr key={x.id}><td>{date(x.at)}</td><td>{x.actor}</td><td>{x.action}</td>
          {auth ? <><td>{x.authenticationMethod}</td><td><Pill>{x.outcome || "Unknown"}</Pill></td>
            <td><div>{[x.ipAddress || "Unknown", x.vpnPeerIp].filter(Boolean).join(" | ")}</div>
              <div className="muted"><Country code={x.country} unknown="Location unavailable" /></div>
              {(x.vpnType || x.vpnCommonName || x.vpnUsername) && <div className="muted">
                {[x.vpnType || "OpenVPN", x.vpnCommonName || x.vpnUsername].filter(Boolean).join(" · ")}</div>}
              {x.network && <div className="muted">{x.network}{x.asn ? " · AS" + x.asn : ""}</div>}</td>
            <td><span>{x.deviceName || "Unknown"}</span><div className="muted">{x.deviceSource}</div><div className="muted">{reportedClient(x)}</div></td></> :
            <><td>{x.entity === "Incident" && x.entityId && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(x.entityId)
              ? <button type="button" className="link-button" onClick={() => navigate("incident", { id: x.entityId! })}>Open incident</button> : x.entity}</td>
              <td>{x.detail}</td><td>{x.ipAddress}</td></>}
          <td><details><summary>View</summary><Fields entries={[["Request ID", x.requestId], ["User agent", x.userAgent], ["Platform", x.platform],
            ["VPN type", x.vpnType || (x.vpnCommonName || x.vpnUsername || x.vpnPeerIp ? "OpenVPN" : undefined)], ["VPN username", x.vpnUsername], ["VPN certificate CN", x.vpnCommonName], ["VPN instance", x.vpnInstance],
            ["VPN peer IP", x.vpnPeerIp], ["City", x.city], ["Region", x.region], ["ASN", x.asn], ["ASN organization", x.network], ["Role", x.role], ["Issuer", x.issuer],
            ["Subject", x.providerSubject], ["Authentication factors", x.authenticationFactors], ["Assurance", x.assurance], ["Detail", x.detail]]} /></details></td>
        </tr>)}</tbody></table></div>}
    {value && <Paging data={value} onPage={page => navigate("settings", { ...query, tab: auth ? "auth" : "audit", page: String(page) })} />}
    {auth && value?.maxMindAttribution && <p className="muted">This product includes GeoLite2 data created by <a href="https://www.maxmind.com">MaxMind</a>.</p>}
    {auth && value?.dbIpAttribution && <p className="muted"><a href="https://db-ip.com/">IP Geolocation by DB-IP</a></p>}
  </Panel>;
}

function validAuditRange(after: string | undefined, before: string | undefined, auth: boolean) {
  if (!after || !before) return auth || !after && !before;
  const milliseconds = Date.parse(before) - Date.parse(after);
  return milliseconds > 0 && (auth || milliseconds <= 90 * 86_400_000);
}

function auditDate(value: string | undefined) {
  if (!value || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 19) : "";
}
