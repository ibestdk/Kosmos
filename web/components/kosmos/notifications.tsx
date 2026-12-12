"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { date, levels, request, useRead, type Page } from "./api";
import { ActionForm, Choice, Field, Paging, Panel, Pill, State, field } from "./shared";

type Channel = { id: string; name: string; provider: string; enabled: boolean; minSeverity: number; events: string[] };
type ChannelList = { providers: string[]; smtpReady: boolean; channels: Channel[] };
type Delivery = { id: string; name: string; provider: string; kind: string; status: string; attempts: number; createdAt: string; error?: string };

const providerNames: Record<string, string> = { Teams: "Microsoft Teams Workflows", GoogleChat: "Google Chat",
  LINE: "LINE Messaging API", Webhook: "Signed HTTPS webhook" };

function providerLabel(provider: string) { return providerNames[provider] || provider; }

export function NotificationSettings({ revision }: { revision: number }) {
  const [editing, setEditing] = useState<string>();
  const [page, setPage] = useState(1);
  const list = useRead<ChannelList>("/notifications", revision);
  const history = useRead<Page<Delivery>>("/notifications/deliveries?page=" + page, revision);
  const https = typeof window !== "undefined" && window.location.protocol === "https:";
  const current = list.value?.channels.find(x => x.id === editing);
  return <div className="stack">
    <Panel title="Notification channels" action={https && <Button type="button" size="sm" onClick={() => setEditing("new")}>Add channel</Button>}>
      {!https && <p className="description">Open Kosmos over HTTPS to enter notification credentials.</p>}
      {!list.value ? <State error={list.error} retry={list.refresh} /> : list.value.channels.length === 0 ?
        <State>No notification destinations configured.</State> : <div className="ops-list">{list.value.channels.map(channel => <article key={channel.id}>
          <h3>{channel.name} <small>{providerLabel(channel.provider)}</small></h3>
          <p className="muted">{channel.events.join(" · ")}{channel.events.includes("Alerts") && " · Alert severity " + levels[channel.minSeverity] + "+"}</p>
          <div className="actions"><Pill tone={channel.enabled ? "healthy" : "stale"}>{channel.enabled ? "Enabled" : "Paused"}</Pill>
            <Button type="button" size="sm" variant="outline" onClick={() => setEditing(channel.id)}>Edit channel</Button>
            <ActionForm submit="Send test" onSaved={history.refresh} onSubmit={() => request("/notifications/" + channel.id + "/test", "POST")} />
            <ActionForm submit={channel.enabled ? "Pause" : "Enable"} onSaved={() => { list.refresh(); history.refresh(); }} onSubmit={() =>
              request("/notifications/" + channel.id + "/state", "PUT", { enabled: !channel.enabled })} />
          </div>
        </article>)}</div>}
    </Panel>
    {list.value && editing && (editing === "new" || current) && <ChannelEditor key={editing} list={list.value} channel={current} https={https}
      close={() => setEditing(undefined)} save={() => { setEditing(undefined); list.refresh(); }} />}
    <Panel title="Delivery history" action={<Button type="button" size="sm" variant="outline" onClick={history.refresh}>Refresh deliveries</Button>}>
      {!history.value ? <State error={history.error} retry={history.refresh} /> : history.value.items.length === 0 ? <State>No deliveries yet.</State> :
        <><div className="table-wrap"><table><thead><tr><th>Channel</th><th>Event</th><th>Status</th><th>Attempts</th><th>Queued</th></tr></thead>
          <tbody>{history.value.items.map(job => <tr key={job.id}><td>{job.name} <small>{providerLabel(job.provider)}</small></td><td>{job.kind}</td>
            <td><Pill>{job.status}</Pill>{job.error && <div className="muted">{job.error}</div>}</td><td>{job.attempts}</td><td>{date(job.createdAt)}</td></tr>)}</tbody>
        </table></div><Paging data={history.value} onPage={setPage} /></>}
    </Panel>
  </div>;
}

function ChannelEditor({ list, channel, https, close, save }: {
  list: ChannelList; channel?: Channel; https: boolean; close: () => void; save: () => void;
}) {
  const [provider, setProvider] = useState(channel?.provider ?? "Slack");
  const [replace, setReplace] = useState(!channel);
  const target = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const targetLabel = provider === "Email" ? "Recipient email" : provider === "Telegram" ? "Telegram chat ID" :
    provider === "LINE" ? "LINE recipient ID" : "Webhook URL";
  const secretLabel = provider === "Telegram" ? "Telegram bot token" : provider === "LINE" ? "LINE channel access token" :
    provider === "PagerDuty" ? "PagerDuty routing key" : "Webhook signing secret";
  return <Panel title={channel ? "Edit notification channel" : "Add notification channel"}
    action={<Button type="button" size="sm" variant="outline" onClick={close}>Cancel</Button>}>
    <ActionForm submit="Save channel" onSaved={save} onSubmit={f => {
      const destination = https && replace ? { target: field(f, "target") || null, secret: field(f, "secret") || null } : {};
      if (target.current) target.current.value = "";
      if (secret.current) secret.current.value = "";
      return request("/notifications" + (channel ? "/" + channel.id : ""), channel ? "PUT" : "POST",
        { name: field(f, "name"), provider, minSeverity: Number(field(f, "severity")), events: f.getAll("event"), ...destination });
    }}>
      <Field label="Channel name" name="name" value={channel?.name} required />
      {channel ? <p>{providerLabel(provider)}</p> : <label className="field"><span>Provider</span><select value={provider}
        onChange={e => setProvider(e.target.value)}>{list.providers.map(value => <option value={value} key={value}>{providerLabel(value)}</option>)}</select></label>}
      {channel && https && <label><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} /> Replace destination or credential</label>}
      {https && replace && <div key={provider} className="wide form-grid">
        {provider !== "PagerDuty" && <label className="field"><span>{targetLabel}</span><input ref={target} className="setting-input" name="target"
          type={provider === "Email" ? "email" : "password"} maxLength={2250} autoComplete="off" required /></label>}
        {["Telegram", "LINE", "Webhook", "PagerDuty"].includes(provider) && <label className="field"><span>{secretLabel}</span>
          <input ref={secret} className="setting-input" type="password" name="secret" autoComplete="new-password" maxLength={1000} required /></label>}
      </div>}
      {provider === "Email" && !list.smtpReady && <State>Set the SMTP relay on the deployment host to enable email delivery.</State>}
      {provider === "Webhook" && <small className="wide">The destination host must be listed in the deployment webhook allowlist.</small>}
      <Choice label="Minimum alert severity" name="severity" value={String(channel?.minSeverity ?? 3)}
        options={levels.map((label, index) => [String(index), label])} />
      <fieldset className="ops-fieldset wide"><legend>Events to send</legend><div className="ops-choices">
        {["Alerts", "Incidents", "Health", "Network"].map(event => <label key={event}><input type="checkbox" name="event" value={event}
          defaultChecked={(channel?.events ?? ["Alerts", "Incidents"]).includes(event)} />{event}</label>)}
      </div></fieldset>
      {!channel && <small className="wide">New channels start paused. Send a test before enabling them.</small>}
    </ActionForm>
  </Panel>;
}
