import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { date, levels, request, searchString, useRead, type Query } from "./api";
import { TimeChart } from "./chart-widget";
import { copyToClipboard } from "./clipboard";
import { notifyError, notifySuccess } from "./toast";
import { ActionForm, Choice, Field, Fields, Panel, Pill, State, field } from "./shared";

type Result = { outcome: string; statusCode?: number; durationMs: number; certificateUntil?: string; reason?: string };
type Location = { id: string | null; name: string; state: string; lastCheckedAt?: string };
type Probe = { id: string; name: string; enabled: boolean; status: string; lastSeen?: string };
type Check = {
  id: string; name: string; url: string; enabled: boolean; state: string; stateSince?: string; lastCheckedAt?: string;
  intervalSeconds: number; timeoutSeconds: number; expectedStatus: number; failuresToAlert: number;
  successesToRecover: number; severity: number; configBlocked: boolean; latest?: Result;
  headquarters: boolean; overall: string; locations: Location[];
};
type History = { start: string; end: string; step: number; recent: (Result & { id: string; at: string })[];
  buckets: { at: string; passed: number; failed: number; blocked: number; meanMs: number | null }[] };
const path = (service: string) => "/operations/services/" + service + "/uptime";

export function UptimePanel({ service, admin, range, initialCheck }: { service: string; admin: boolean; range: Query; initialCheck?: string }) {
  const checks = useRead<Check[]>(path(service));
  const probes = useRead<Probe[]>("/uptime-probes");
  const refreshChecks = checks.refresh;
  const refreshProbes = probes.refresh;
  const [selected, select] = useState(initialCheck || "");
  const [editing, edit] = useState("");
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [manage, setManage] = useState(false);
  const [location, setLocation] = useState("");
  const check = checks.value?.find(row => row.id === selected) ?? checks.value?.[0];
  const subject = checks.value?.find(row => row.id === editing);
  const point = check?.locations?.find(x => (x.id ?? "") === location) ?? check?.locations?.[0];
  useEffect(() => {
    const timer = window.setInterval(() => { refreshChecks(); if (manage || editing) refreshProbes(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [refreshChecks, refreshProbes, manage, editing]);
  async function run(id: string) {
    if (working) return;
    setError("");
    setMessage("");
    setWorking(true);
    try {
      await request(path(service) + "/" + id + "/run", "POST");
      setMessage("Check queued.");
      checks.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not queue the check."); }
    finally { setWorking(false); }
  }
  return <section className="stack" aria-label="Service uptime">
    <Panel title="End-to-end uptime" action={admin && <div className="actions">
      <Button type="button" size="sm" variant="outline" onClick={() => { setManage(x => !x); probes.refresh(); }}>Manage probes</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => edit("new")}>Add HTTP check</Button>
    </div>}>
      {!checks.value ? <State error={checks.error} retry={checks.refresh} /> : !check ? <State>No HTTP checks configured.</State> : <>
        <div className="actions" aria-label="Uptime checks">{checks.value.map(row => {
          const state = !row.enabled ? "Paused" : row.overall || row.state;
          return <Button type="button" size="sm" key={row.id} aria-pressed={row.id === check.id}
            variant={row.id === check.id ? "secondary" : "outline"}
            onClick={() => { select(row.id); setLocation(""); setMessage(""); setError(""); }}>{row.name} <Pill>{state}</Pill></Button>;
        })}</div>
        {!!check.locations?.length && <div className="actions" aria-label="Probe locations">{check.locations.map(site =>
          <Button type="button" size="sm" key={site.id ?? "headquarters"} aria-pressed={site.id === point?.id}
            variant={site.id === point?.id ? "secondary" : "ghost"} onClick={() => setLocation(site.id ?? "")}>
            {site.name} <Pill>{site.state}</Pill>
          </Button>)}</div>}
        <Fields entries={[
          ["Endpoint", <span className="uptime-url" key="endpoint">{check.url}</span>],
          ["Last checked", date(point?.lastCheckedAt)],
        ]} />
        {admin && <div className="actions">
          <Button type="button" size="sm" variant="outline" onClick={() => edit(check.id)}>Edit check</Button>
          <Button type="button" size="sm" variant="outline" disabled={working || !check.enabled}
            onClick={() => void run(check.id)}>Run check now</Button>
        </div>}
        {message && <p className="muted" role="status">{message}</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </>}
    </Panel>
    {manage && admin && <ManageProbes probes={probes.value} error={probes.error} refresh={probes.refresh} />}
    {editing && (editing === "new" || subject) && <UptimeEditor key={editing} service={service} check={subject} probes={probes.value ?? []}
      onCancel={() => edit("")} onSaved={() => { edit(""); checks.refresh(); }} />}
    {check && point && <UptimeHistory key={check.id + (point.id ?? "")} service={service} id={check.id}
      probe={point.id} name={point.name} checkedAt={point.lastCheckedAt} range={range} />}
  </section>;
}

function UptimeEditor({ service, check, probes, onSaved, onCancel }: {
  service: string; check?: Check; probes: Probe[]; onSaved: () => void; onCancel: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const target = path(service) + (check ? "/" + check.id : "");
  return <Panel title={check ? "Edit HTTP check" : "Add HTTP check"} action={
    <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>}>
    <ActionForm onSaved={onSaved} submit="Save check" onSubmit={form => request(target, check ? "PUT" : "POST", {
      name: field(form, "name"), url: field(form, "url"), enabled: form.has("enabled"),
      intervalSeconds: Number(field(form, "interval")), timeoutSeconds: Number(field(form, "timeout")),
      expectedStatus: Number(field(form, "status")), failuresToAlert: Number(field(form, "failures")),
      successesToRecover: Number(field(form, "successes")), severity: Number(field(form, "severity")),
      headquarters: form.has("headquarters"), probes: form.getAll("probe").map(String),
    })}>
      <Field label="Check name" name="name" value={check?.name} required />
      <Field label="HTTP/HTTPS URL" name="url" type="url" value={check?.url} placeholder="https://service.example/health" required />
      <Choice label="Check interval" name="interval" options={[["30", "30 seconds"], ["60", "1 minute"], ["120", "2 minutes"],
        ["300", "5 minutes"], ["900", "15 minutes"]]} value={String(check?.intervalSeconds ?? 60)} />
      <Field label="Timeout (seconds)" name="timeout" type="number" value={check?.timeoutSeconds ?? 8} required />
      <Field label="Expected HTTP status" name="status" type="number" value={check?.expectedStatus ?? 200} required />
      <Field label="Consecutive failures before alert" name="failures" type="number" value={check?.failuresToAlert ?? 3} required />
      <Field label="Consecutive successes after outage" name="successes" type="number" value={check?.successesToRecover ?? 2} required />
      <Choice label="Notification severity" name="severity" options={levels.slice(1).map((level, index) => [String(index + 1), level])}
        value={String(check?.severity ?? 3)} />
      <fieldset className="ops-fieldset wide"><legend>Check locations</legend>
        <div className="ops-choices">
          <label><input type="checkbox" name="headquarters" defaultChecked={check?.headquarters ?? true} /> Headquarters</label>
          {probes.map(probe => <label key={probe.id}><input type="checkbox" name="probe" value={probe.id}
            defaultChecked={check?.locations?.some(x => x.id === probe.id)} /> {probe.name} · {probe.status}</label>)}
        </div>
      </fieldset>
      <label className="session-switch"><input type="checkbox" name="enabled" defaultChecked={check?.enabled ?? false} /> Enable check</label>
    </ActionForm>
    {check && (confirm ? <ActionForm submit="Confirm removal" onSaved={onSaved} onSubmit={() => request(target, "DELETE")}>
      <p>Remove this check and its result history?</p></ActionForm> :
      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm(true)}>Remove check</Button>)}
  </Panel>;
}

function UptimeHistory({ service, id, probe, range, name, checkedAt }: {
  service: string; id: string; probe: string | null; range: Query; name: string; checkedAt?: string;
}) {
  const revision = checkedAt ? Date.parse(checkedAt) : 0;
  const data = useRead<History>(path(service) + "/" + id + "/history?" + searchString({ ...range, probe: probe ?? "" }), revision);
  const value = data.value;
  if (!value) return <Panel title="Uptime history"><State error={data.error} retry={data.refresh} /></Panel>;
  const passed = value.buckets.reduce((sum, bucket) => sum + bucket.passed, 0);
  const failed = value.buckets.reduce((sum, bucket) => sum + bucket.failed, 0);
  const blocked = value.buckets.reduce((sum, bucket) => sum + bucket.blocked, 0);
  const timing = value.buckets.flatMap(bucket => bucket.meanMs == null ? [] : [{ bucket: bucket.at, label: "Successful requests", value: bucket.meanMs }]);
  const checks = value.buckets.flatMap(x => [{ bucket: x.at, label: "Passed", value: x.passed },
    { bucket: x.at, label: "Failed", value: x.failed }, { bucket: x.at, label: "Blocked", value: x.blocked }]);
  return <Panel title={"Uptime history · " + name} action={<p className="muted">{date(value.start)} – {date(value.end)}</p>}>
    <div className="health-grid">
      <div><span>Sampled uptime</span><strong>{passed + failed > 0 ? (100 * passed / (passed + failed)).toFixed(2) + "%" : "No data"}</strong></div>
      <div><span>Passed checks</span><strong>{passed.toLocaleString()}</strong></div>
      <div><span>Failed checks</span><strong>{failed.toLocaleString()}</strong></div>
      <div><span>Blocked checks</span><strong>{blocked.toLocaleString()}</strong></div>
    </div>
    {value.recent[0] && <Fields entries={[
      ["Last response in window", value.recent[0].statusCode == null ? value.recent[0].reason : "HTTP " + value.recent[0].statusCode],
      ["TLS expires", date(value.recent.find(x => x.certificateUntil)?.certificateUntil)],
    ]} />}
    {checks.length > 0 && <div className="uptime-charts">
      <TimeChart data={{ ...value, rows: checks }} display="stacked" title="Uptime check results over time" />
      {timing.length > 0 && <TimeChart data={{ ...value, rows: timing }} display="line" gaps unit="ms" title="Mean successful check response time" />}
    </div>}
    {value.recent.length ? <div className="table-wrap"><table><thead><tr>
      <th>Checked at</th><th>Result</th><th>HTTP status</th><th>Duration</th><th>Detail</th>
    </tr></thead><tbody>{value.recent.map(row => <tr key={row.id}>
      <td>{date(row.at)}</td><td><Pill>{row.outcome}</Pill></td><td>{row.statusCode ?? "—"}</td>
      <td>{row.durationMs} ms</td><td>{row.reason || "—"}</td>
    </tr>)}</tbody></table></div> : <State>No checks were recorded in this window.</State>}
  </Panel>;
}

function ManageProbes({ probes, error, refresh }: { probes?: Probe[]; error?: string; refresh: () => void }) {
  const [token, setToken] = useState("");
  const [copied, setCopied] = useState(false);
  async function save(target: string, method: string, data: object) {
    const result = await request<{ token?: string } | undefined>(target, method, data);
    if (result?.token) { setToken(result.token); setCopied(false); }
    refresh();
  }
  return <Panel title="Remote uptime probes">
    <ActionForm submit="Create probe" onSubmit={form => save("/uptime-probes", "POST", { name: field(form, "name") })}>
      <Field label="Probe name" name="name" placeholder="External VPS" required />
    </ActionForm>
    {token && <div className="stack">
      <label className="field"><span>One-time probe token</span><input readOnly value={token} onFocus={e => e.currentTarget.select()} /></label>
      <div className="actions">
        <Button type="button" size="sm" variant="outline" onClick={async () => {
          const ok = await copyToClipboard(token);
          setCopied(ok);
          if (ok) notifySuccess("Probe token copied to clipboard.");
          else notifyError("Clipboard copy failed. Select and copy manually.");
        }}>{copied ? "Copied" : "Copy token"}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setToken("")}>Hide token</Button>
      </div>
    </div>}
    {!probes ? <State error={error} retry={refresh} /> : <div className="ops-list">{probes.map(probe => <article key={probe.id}>
      <h3>{probe.name} <Pill>{probe.status}</Pill></h3>
      <p className="muted">Last heartbeat · {date(probe.lastSeen)}</p>
      <div className="actions">
        <ActionForm submit={probe.enabled ? "Disable" : "Enable"} onSubmit={() =>
          save("/uptime-probes/" + probe.id, "PUT", { enabled: !probe.enabled, rotate: false })} />
        <ActionForm submit="Rotate token" onSubmit={() =>
          save("/uptime-probes/" + probe.id, "PUT", { enabled: probe.enabled, rotate: true })} />
      </div>
    </article>)}</div>}
  </Panel>;
}
