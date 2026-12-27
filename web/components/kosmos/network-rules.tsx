import { type FormEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, levels, type Navigate, request, useRead } from "./api";
import { Choice, Field, Panel, Pill, State, field, optional } from "./shared";

const templates = {
  "proxy-5xx": { title: "HAProxy 5xx rate", threshold: 5, target: "HAProxy backend", unit: "Error rate (%)" },
  "suricata-repeat": { title: "Repeated Suricata alerts", threshold: 5, target: "Suricata signature", unit: "Minimum alerts" },
  "firewall-blocks": { title: "Firewall block burst", threshold: 300, target: "Network interface", unit: "Minimum inbound blocks" },
  "firewall-ports": { title: "Firewall blocks across ports", threshold: 10, target: "Network interface", unit: "Minimum distinct ports" },
} as const;
type Kind = keyof typeof templates;
type Rule = { id: string; name: string; kind: Kind; enabled: boolean; windowMinutes: number; cooldownMinutes: number;
  threshold: number; minRequests: number; severity: number; firewall?: string; target?: string; evaluatedThrough?: string };
type Preview = { start: string; end: string; qualifying: number; notifications: number; suppressed: number; truncated: boolean;
  items: { at: string; message: string; path: string }[] };
const windows: [string, string][] = [1, 5, 10, 15, 30, 60].map(n => [String(n), `${n} min`]);

export function openNetworkEvidence(path: string, navigate: Navigate) {
  if (!path.startsWith("/?")) return;
  const { view, ...query } = Object.fromEntries(new URLSearchParams(path.slice(2)));
  if (view === "firewall" || view === "operations" && query.tab === "Service health" && query.service && query.uptime)
    navigate(view, query);
}

export function NetworkRuleSettings({ navigate }: { navigate: Navigate }) {
  const rules = useRead<Rule[]>("/operations/network-rules");
  const [editing, edit] = useState<string>();
  const selected = rules.value?.find(rule => rule.id === editing);
  return <div className="stack">
    <Panel title="Network alert rules" action={<Button type="button" size="sm" onClick={() => edit("new")}>Add rule</Button>}>
      <p className="muted">Enabled rules send to active notification channels subscribed to Network.</p>
      {!rules.value ? <State error={rules.error} retry={rules.refresh} /> : !rules.value.length ? <State>No network rules yet.</State> :
        <div className="mini-list">{rules.value.map(rule => <button key={rule.id} type="button"
          aria-label={"Edit " + rule.name} onClick={() => edit(rule.id)}>
          <span>{rule.name} <small>{templates[rule.kind].title} · {rule.windowMinutes} min</small></span>
          <Pill>{rule.enabled ? "Enabled" : "Disabled"}</Pill>
        </button>)}</div>}
    </Panel>
    {(editing === "new" || selected) && <RuleEditor key={editing} rule={selected} navigate={navigate}
      onClose={() => edit(undefined)} onSaved={() => { edit(undefined); rules.refresh(); }} />}
  </div>;
}

function RuleEditor({ rule, navigate, onClose, onSaved }: {
  rule?: Rule; navigate: Navigate; onClose: () => void; onSaved: () => void;
}) {
  const [kind, setKind] = useState<Kind>(rule?.kind ?? "proxy-5xx");
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [remove, setRemove] = useState(false);
  const draftVersion = useRef(0);
  const spec = templates[kind];
  async function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const action = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value || "preview";
    const form = new FormData(event.currentTarget);
    const input = { name: field(form, "name"), kind, enabled: form.has("enabled"), windowMinutes: Number(field(form, "window")),
      cooldownMinutes: Number(field(form, "cooldown")), threshold: Number(field(form, "threshold")),
      minRequests: Number(field(form, "minimum")), severity: Number(field(form, "severity")),
      firewall: optional(form, "firewall"), target: optional(form, "target") };
    setError("");
    setBusy(action);
    const version = draftVersion.current;
    try {
      if (action === "preview") {
        const result = await request<Preview>("/operations/network-rules/preview", "POST", { rule: input, hours: Number(field(form, "hours")) });
        if (version === draftVersion.current) setPreview(result);
      } else {
        await request(rule ? "/operations/network-rules/" + rule.id : "/operations/network-rules", rule ? "PUT" : "POST", input);
        onSaved();
      }
    } catch (e) { setError(e instanceof Error ? e.message : "Could not complete the request."); }
    finally { setBusy(""); }
  }
  async function deleteRule() {
    if (!rule || busy) return;
    setBusy("delete");
    setError("");
    try { await request("/operations/network-rules/" + rule.id, "DELETE"); onSaved(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not delete the rule."); }
    finally { setBusy(""); }
  }
  return <Panel title={rule ? "Edit network rule" : "Add network rule"}
    action={<Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>}>
    <form className="form-grid" onSubmit={handle} onChange={() => { draftVersion.current++; setPreview(undefined); }}>
      <Field label="Rule name" name="name" value={rule?.name} required />
      <label className="field"><span>Rule type</span><select value={kind} onChange={e => setKind(e.target.value as Kind)}>
        {Object.entries(templates).map(([key, item]) => <option key={key} value={key}>{item.title}</option>)}
      </select></label>
      <Choice label="Evaluation window" name="window" options={windows} value={String(rule?.windowMinutes ?? 5)} />
      <Choice label="Severity" name="severity" options={levels.slice(1).map((level, i) => [String(i + 1), level])}
        value={String(rule?.severity ?? 3)} />
      <label className="field"><span>{spec.unit}</span><Input key={kind} name="threshold" type="number" required
        min={kind === "proxy-5xx" ? 0.01 : 2} max={kind === "proxy-5xx" ? 100 : kind === "firewall-ports" ? 65535 : 1_000_000}
        step={kind === "proxy-5xx" ? 0.01 : 1} defaultValue={kind === rule?.kind ? rule.threshold : spec.threshold} /></label>
      {kind === "proxy-5xx" && <label className="field"><span>Minimum requests per backend</span><Input name="minimum" type="number"
        min={1} max={1_000_000} defaultValue={rule?.kind === kind ? rule.minRequests : 100} required /></label>}
      <label className="field"><span>Cooldown per matching group (minutes)</span><Input name="cooldown" type="number"
        min={0} max={1440} defaultValue={rule?.cooldownMinutes ?? 30} required /></label>
      <Field label="Firewall name (optional)" name="firewall" value={rule?.firewall} />
      <Field key={kind} label={spec.target + " (optional)"} name="target" value={kind === rule?.kind ? rule.target : undefined} />
      <Choice label="Preview lookback" name="hours" options={[["1", "Last hour"], ["24", "Last 24 hours"], ["72", "Last 3 days"], ["168", "Last 7 days"]]}
        value="24" />
      <label className="session-switch"><input name="enabled" type="checkbox" defaultChecked={rule?.enabled ?? false} /> Enable rule</label>
      <div className="form-actions">
        <Button type="submit" value="preview" variant="outline" disabled={!!busy}>{busy === "preview" ? "Checking…" : "Preview matches"}</Button>
        <Button type="submit" value="save" disabled={!!busy}>{busy === "save" ? "Saving…" : "Save rule"}</Button>
        {rule && <Button type="button" variant="ghost" disabled={!!busy} onClick={() => setRemove(x => !x)}>Delete rule</Button>}
      </div>
      {remove && <div className="form-actions"><span>Delete this rule?</span>
        <Button type="button" disabled={!!busy} variant="destructive" onClick={deleteRule}>Confirm delete</Button></div>}
      {error && <p className="wide error" role="alert">{error}</p>}
    </form>
    {preview && <section className="rule-preview" aria-label="Rule preview">
      <h3>Historical preview</h3>
      <p className="muted">{date(preview.start)} – {date(preview.end)} · No notifications sent</p>
      <div className="health-grid">
        <div><span>Qualifying groups</span><strong>{preview.qualifying.toLocaleString()}{preview.truncated && "+"}</strong></div>
        <div><span>Would notify</span><strong>{preview.notifications.toLocaleString()}{preview.truncated && "+"}</strong></div>
        <div><span>Suppressed by cooldown</span><strong>{preview.suppressed.toLocaleString()}{preview.truncated && "+"}</strong></div>
      </div>
      <p className="muted">Up to ten qualifying groups per window. Showing up to fifty recent matches.</p>
      {preview.items.length ? <div className="mini-list">{preview.items.map(item => <button key={item.path} type="button"
        onClick={() => openNetworkEvidence(item.path, navigate)}><span>{item.message}</span><small>{date(item.at)}</small></button>)}</div> :
        <State>No matching groups in this lookback.</State>}
    </section>}
  </Panel>;
}
