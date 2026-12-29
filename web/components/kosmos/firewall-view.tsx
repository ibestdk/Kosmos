import { Fragment, type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { type Navigate, type Query, date, searchString, useRead } from "./api";
import { Choice, Field, Fields, Panel, Pill, State } from "./shared";

type Event = {
  id: string; receivedAt: string; occurredAt?: string; firewall: string;
  kind: "Firewall" | "Suricata" | "HAProxy" | "Audit" | "Gateway" | "Kernel" | "OpenVPN" | "Dns" | "Configd";
  action?: string; sourceIp: string; destinationIp?: string; destinationPort?: number; interface?: string;
  direction?: string; protocol?: string; rule?: string; signature?: string; frontend?: string;
  backend?: string; backendServer?: string; httpStatus?: number; durationMs?: number;
};
type Data = { until: string; items: Event[]; enabled: boolean;
  totals: { kind: string; action: string; count: number }[]; next?: { before: string; beforeId: string } };
const sources = ["All events", "Firewall", "Suricata", "HAProxy", "Audit", "Gateway", "Kernel", "OpenVPN", "Dns", "Configd"];
const periods: [string, string][] = [["1", "Last hour"], ["24", "Last 24 hours"], ["72", "Last 3 days"],
  ["168", "Last 7 days"], ["720", "Last 30 days"]];

function result(event: Event) {
  return event.httpStatus != null ? "HTTP " + event.httpStatus : event.action || "—";
}

export function FirewallView({ query, navigate, title = "Firewall", evidenceSearch }: {
  query: Query; navigate: Navigate; title?: string; evidenceSearch?: boolean;
}) {
  const before = query.before;
  const filters = Object.fromEntries(Object.entries(query).filter(([key]) => !["before", "beforeId", "until"].includes(key)));
  const kind = filters.kind ?? "Firewall";
  const hours = filters.hours || "24";
  const { value, error, refresh } = useRead<Data>("/firewall/events?" + searchString({ ...query, kind, hours }));
  const [expanded, setExpanded] = useState("");
  function apply(next: Query) {
    setExpanded("");
    navigate("firewall", next);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, String(value).trim()]));
    apply({ ...fields, kind, rangeFrom: filters.rangeFrom || "", rangeUntil: filters.rangeUntil || "" });
  }
  const total = value?.totals.reduce((sum, row) => sum + row.count, 0) ?? 0;
  const count = (name: string) => value?.totals.filter(row => (row.action || row.kind) === name)
    .reduce((sum, row) => sum + row.count, 0) ?? 0;
  const metrics = kind === "HAProxy" ? ["HAProxy"] : kind === "Suricata" ? ["Detected", "Dropped"] :
    kind === "all" ? ["Blocked", "Passed", "Detected", "Dropped", "HAProxy"] : ["Blocked", "Passed"];
  const signatures = new Map<string, { detected: number; dropped: number; lastReceived: string }>();
  if (kind === "Suricata") {
    for (const row of value?.items ?? []) {
      if (!row.signature || (row.action !== "Detected" && row.action !== "Dropped")) continue;
      const group = signatures.get(row.signature) ?? { detected: 0, dropped: 0, lastReceived: row.receivedAt };
      if (row.action === "Detected") group.detected++;
      else group.dropped++;
      signatures.set(row.signature, group);
    }
  }
  const presets: { label: string; action: string; direction?: string }[] = kind === "Firewall" ? [{ label: "Inbound blocked", action: "Blocked", direction: "in" }] :
    kind === "Suricata" ? [{ label: "Detected only", action: "Detected" }, { label: "Dropped only", action: "Dropped" }] : [];
  const reset = () => apply({ kind, hours });
  return <>
    {!evidenceSearch && <div className="page-heading"><div><h1>{title}</h1><p>Explore normalized events received from OPNsense</p></div></div>}
    <div className="stack">
      <Panel title="Event filters">
        {filters.rangeFrom && filters.rangeUntil && <p className="muted">
          Evidence window · {date(filters.rangeFrom)} – {date(filters.rangeUntil)}
        </p>}
        {!evidenceSearch && <div className="actions" aria-label="Firewall event sources">{sources.map((source, i) => {
          const next = i === 0 ? "all" : source;
          return <Button key={source} type="button" size="sm" variant={kind === next ? "secondary" : "outline"}
            aria-pressed={kind === next} onClick={() => apply({ kind: next, hours, firewall: filters.firewall || "" })}>{source}</Button>;
        })}</div>}
        {presets.length > 0 && <div className="actions" aria-label="Quick evidence filters">
          {presets.map(preset => {
            const active = filters.action === preset.action && (!preset.direction || filters.direction === preset.direction);
            return <Button key={preset.label} type="button" size="sm" variant={active ? "secondary" : "outline"}
              aria-pressed={active} onClick={() => apply({
                ...filters, kind, hours, action: active ? "" : preset.action,
                ...(preset.direction ? { direction: active ? "" : preset.direction } : {}),
              })}>{preset.label}</Button>;
          })}
        </div>}
        <form className="filters firewall-filters" key={searchString(filters)} onSubmit={submit}>
          {!filters.rangeFrom && <Choice name="hours" label="Firewall time window" options={periods} value={hours} />}
          <Field name="firewall" label="Firewall name" value={filters.firewall} />
          <Field name="sourceIp" label="Source IP" value={filters.sourceIp} placeholder="IPv4 or IPv6" />
          {kind !== "HAProxy" && <>
            <Field name="destinationIp" label="Destination IP" value={filters.destinationIp} placeholder="IPv4 or IPv6" />
            <Field name="port" label="Destination port" value={filters.port} type="number" />
            <Choice name="action" label="Firewall action" options={
              kind === "Firewall" ? ["Blocked", "Passed"] : kind === "Suricata" ? ["Detected", "Dropped"] :
                ["Blocked", "Passed", "Detected", "Dropped"]} value={filters.action} optional="Any action" />
          </>}
          <Field name="protocol" label="Protocol" value={filters.protocol} placeholder="TCP, UDP, ICMP…" />
          {kind !== "HAProxy" && kind !== "Suricata" && <>
            <Field name="interface" label="Network interface" value={filters.interface} />
            <Choice name="direction" label="Direction" options={[["in", "Inbound"], ["out", "Outbound"]]}
              value={filters.direction} optional="Any direction" />
            <Field name="rule" label="Rule ID" value={filters.rule} />
          </>}
          {(kind === "HAProxy" || kind === "all") && <>
            <Field name="status" label="HTTP status" value={filters.status} type="number" />
            <Choice name="statusFamily" label="HTTP status family" options={[1, 2, 3, 4, 5].map(n => [String(n), n + "xx"])}
              value={filters.statusFamily} optional="Any family" />
            <Field name="backend" label="HAProxy backend" value={filters.backend} />
          </>}
          {(kind === "Suricata" || kind === "all") && <Field name="signature" label="Suricata signature" value={filters.signature} />}
          <Button type="submit">Apply event filters</Button>
          <Button type="button" variant="ghost" onClick={reset}>Clear filters</Button>
        </form>
      </Panel>
      <Panel title="Firewall event log" action={<Button variant="ghost" size="sm" onClick={() => {
        if (before) apply(filters);
        else refresh();
      }}>Refresh latest</Button>}>
        {!value || evidenceSearch && error ? <State error={error} retry={refresh} /> : <>
          <p className="muted">{value.enabled
            ? "Direct syslog receiver is enabled. This setting does not confirm that each source is sending events."
            : "Direct syslog receiver is off. Showing any previously received records."}</p>
          <div className="health-grid firewall-summary">
            <div><span>Matching events</span><strong>{total.toLocaleString()}</strong></div>
            {metrics.map(name => <div key={name}><span>{name}</span><strong>{count(name).toLocaleString()}</strong></div>)}
          </div>
          {signatures.size > 0 && <details>
            <summary>Suricata signatures on this page ({signatures.size})</summary>
            <div className="table-wrap"><table aria-label="Suricata signatures on this page">
              <thead><tr><th>Signature</th><th>Detected</th><th>Dropped</th><th>Latest received on page</th></tr></thead>
              <tbody>{Array.from(signatures, ([signature, group]) => <tr key={signature}>
                <td><button type="button" className="link-button" onClick={() => apply({ ...filters, kind, hours, signature })}>{signature}</button></td>
                <td>{group.detected}</td><td>{group.dropped}</td><td>{date(group.lastReceived)}</td>
              </tr>)}</tbody>
            </table></div>
          </details>}
          {value.items.length ? <div className="table-wrap firewall-table"><table>
            <thead><tr><th scope="col">Event time (Bangkok)</th><th scope="col">Type</th><th scope="col">Result</th>
              <th scope="col">Source IP</th><th scope="col">Destination / backend</th><th scope="col">Interface</th>
              <th scope="col">Protocol</th><th scope="col">Details</th></tr></thead>
            <tbody>{value.items.map(row => <Fragment key={row.id}><tr>
              <td>{row.occurredAt ? date(row.occurredAt) : "Not reported"}
                <div className="muted">Received {date(row.receivedAt)}</div></td><td>{row.kind}</td><td><Pill>{result(row)}</Pill></td>
              <td><button type="button" className="ip-link" onClick={() => navigate("investigation", {
                 ip: row.sourceIp, firewall: row.firewall, hours: String(Math.min(168, Number(hours))), ...(evidenceSearch ? { source: row.kind } : {}),
              })}>{row.sourceIp}</button></td>
              <td>{row.destinationIp || row.backend || "—"}{row.destinationPort != null && " · " + row.destinationPort}</td>
              <td>{row.interface || "—"}</td><td>{row.protocol || "—"}</td>
              <td><Button type="button" size="sm" variant="ghost" aria-expanded={expanded === row.id}
                onClick={() => setExpanded(expanded === row.id ? "" : row.id)}>{expanded === row.id ? "Hide" : "View details"}</Button></td>
            </tr>
            {expanded === row.id && <tr><td colSpan={8} className="firewall-expanded">
              <Fields entries={[
                ["Firewall", row.firewall], ["Received", date(row.receivedAt)], ["Occurred", date(row.occurredAt)],
                ["Direction", row.direction === "in" ? "Inbound" : row.direction === "out" ? "Outbound" : undefined],
                ["Rule ID", row.rule || undefined], ["Signature", row.signature],
                ["Frontend", row.frontend], ["Backend server", row.backendServer],
                ["Duration", row.durationMs == null ? undefined : row.durationMs + " ms"],
              ].filter((field): field is [string, string] => typeof field[1] === "string")} />
              <div className="actions">
                <Button type="button" size="sm" variant="outline" onClick={() => apply({ ...filters, kind, sourceIp: row.sourceIp })}>Filter this source IP</Button>
                {row.rule && kind !== "Suricata" && <Button type="button" size="sm" variant="outline"
                  onClick={() => apply({ ...filters, kind, rule: row.rule! })}>Filter this rule</Button>}
              </div>
            </td></tr>}</Fragment>)}</tbody>
          </table></div> : <State>No records matched this evidence window and filters.</State>}
          {(before || value.next) && <div className="pagination">
            <span>Ordered by receive time</span><div>{before && <Button size="sm" variant="outline" onClick={() => apply(filters)}>Back to latest</Button>}
              {value.next && <Button size="sm" variant="outline"
                onClick={() => apply({ ...filters, until: value.until, ...value.next! })}>Older events</Button>}</div>
          </div>}
        </>}
      </Panel>
    </div>
  </>;
}
