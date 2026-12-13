import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { date, levels, request, searchString, useRead, type Query } from "./api";
import { TimeChart } from "./chart-widget";
import { ActionForm, Choice, Field, Fields, Panel, Pill, State, field } from "./shared";

type Result = { outcome: string; statusCode?: number; durationMs: number; certificateUntil?: string; reason?: string };
type Check = {
  id: string; name: string; url: string; enabled: boolean; state: string; stateSince?: string; lastCheckedAt?: string;
  intervalSeconds: number; timeoutSeconds: number; expectedStatus: number; failuresToAlert: number;
  successesToRecover: number; severity: number; configBlocked: boolean; latest?: Result;
};
type History = { start: string; end: string; step: number; recent: (Result & { id: string; at: string })[];
  buckets: { at: string; passed: number; failed: number; blocked: number; meanMs: number | null }[] };
const path = (service: string) => "/operations/services/" + service + "/uptime";

export function UptimePanel({ service, admin, range, initialCheck }: { service: string; admin: boolean; range: Query; initialCheck?: string }) {
  const checks = useRead<Check[]>(path(service));
  const [selected, select] = useState(initialCheck || "");
  const [editing, edit] = useState("");
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const check = checks.value?.find(row => row.id === selected) ?? checks.value?.[0];
  const subject = checks.value?.find(row => row.id === editing);
  useEffect(() => {
    const timer = window.setInterval(checks.refresh, 15_000);
    return () => window.clearInterval(timer);
  }, [checks.refresh]);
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
    <Panel title="End-to-end uptime" action={admin &&
      <Button type="button" size="sm" variant="outline" onClick={() => edit("new")}>Add HTTP check</Button>}>
      <p className="muted">HTTP checks run from the KOSMOS deployment network.</p>
      {!checks.value ? <State error={checks.error} retry={checks.refresh} /> : !check ? <State>No HTTP checks configured.</State> : <>
        <div className="actions" aria-label="Uptime checks">{checks.value.map(row => {
          const state = !row.enabled ? "Paused" : row.configBlocked ? "Blocked" : row.state;
          return <Button type="button" size="sm" key={row.id} aria-pressed={row.id === check.id}
            variant={row.id === check.id ? "secondary" : "outline"}
            onClick={() => { select(row.id); setMessage(""); setError(""); }}>{row.name} <Pill>{state}</Pill></Button>;
        })}</div>
        <Fields entries={[
          ["Endpoint", <span className="uptime-url" key="endpoint">{check.url}</span>],
          ["Last checked", date(check.lastCheckedAt)],
          ["Last response", check.latest?.statusCode == null ? check.latest?.reason : "HTTP " + check.latest.statusCode],
          ["Last result", check.latest?.outcome],
          ["TLS expires", date(check.latest?.certificateUntil)],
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
    {editing && (editing === "new" || subject) && <UptimeEditor key={editing} service={service} check={subject}
      onCancel={() => edit("")} onSaved={() => { edit(""); checks.refresh(); }} />}
    {check && <UptimeHistory key={check.id} service={service} id={check.id} range={range} />}
  </section>;
}

function UptimeEditor({ service, check, onSaved, onCancel }: { service: string; check?: Check; onSaved: () => void; onCancel: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const target = path(service) + (check ? "/" + check.id : "");
  return <Panel title={check ? "Edit HTTP check" : "Add HTTP check"} action={
    <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>}>
    <ActionForm onSaved={onSaved} submit="Save check" onSubmit={form => request(target, check ? "PUT" : "POST", {
      name: field(form, "name"), url: field(form, "url"), enabled: form.has("enabled"),
      intervalSeconds: Number(field(form, "interval")), timeoutSeconds: Number(field(form, "timeout")),
      expectedStatus: Number(field(form, "status")), failuresToAlert: Number(field(form, "failures")),
      successesToRecover: Number(field(form, "successes")), severity: Number(field(form, "severity")),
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
      <label className="session-switch"><input type="checkbox" name="enabled" defaultChecked={check?.enabled ?? false} /> Enable check</label>
    </ActionForm>
    {check && (confirm ? <ActionForm submit="Confirm removal" onSaved={onSaved} onSubmit={() => request(target, "DELETE")}>
      <p>Remove this check and its result history?</p></ActionForm> :
      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm(true)}>Remove check</Button>)}
  </Panel>;
}

function UptimeHistory({ service, id, range }: { service: string; id: string; range: Query }) {
  const data = useRead<History>(path(service) + "/" + id + "/history?" + searchString(range));
  useEffect(() => {
    const timer = window.setInterval(data.refresh, 15_000);
    return () => window.clearInterval(timer);
  }, [data.refresh]);
  const value = data.value;
  if (!value) return <Panel title="Uptime history"><State error={data.error} retry={data.refresh} /></Panel>;
  const passed = value.buckets.reduce((sum, bucket) => sum + bucket.passed, 0);
  const failed = value.buckets.reduce((sum, bucket) => sum + bucket.failed, 0);
  const blocked = value.buckets.reduce((sum, bucket) => sum + bucket.blocked, 0);
  const timing = value.buckets.flatMap(bucket => bucket.meanMs == null ? [] : [{ bucket: bucket.at, label: "Successful requests", value: bucket.meanMs }]);
  const checks = value.buckets.flatMap(x => [{ bucket: x.at, label: "Passed", value: x.passed },
    { bucket: x.at, label: "Failed", value: x.failed }, { bucket: x.at, label: "Blocked", value: x.blocked }]);
  return <Panel title="Uptime history" action={<p className="muted">{date(value.start)} – {date(value.end)}</p>}>
    <div className="health-grid">
      <div><span>Sampled uptime</span><strong>{passed + failed > 0 ? (100 * passed / (passed + failed)).toFixed(2) + "%" : "No data"}</strong></div>
      <div><span>Passed checks</span><strong>{passed.toLocaleString()}</strong></div>
      <div><span>Failed checks</span><strong>{failed.toLocaleString()}</strong></div>
      <div><span>Blocked checks</span><strong>{blocked.toLocaleString()}</strong></div>
    </div>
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
