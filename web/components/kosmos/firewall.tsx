import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { date, useRead } from "./api";
import { widgetTitles } from "./dashboard-layout";
import { Panel, Pill, State } from "./shared";

type Rank = { ip: string; count: number; blocked: number };
type Event = {
  id: string;
  receivedAt: string;
  occurredAt?: string;
  firewall: string;
  kind: "Firewall" | "Suricata";
  action: string;
  sourceIp: string;
  destinationIp: string;
  destinationPort?: number;
  interface?: string;
  direction?: string;
  protocol?: string;
  rule?: string;
  signature?: string;
};
type FirewallData = {
  enabled: boolean;
  blockedCount: number;
  idsCount: number;
  blocked: Rank[];
  repeated: Rank[];
  recent: Event[];
};

export function FirewallWidget({ hours, revision }: { hours: number; revision: number }) {
  const [ip, setIp] = useState("");
  const query = new URLSearchParams({ hours: String(hours), ...(ip && { ip }) });
  const { value, error, refresh } = useRead<FirewallData>("/overview/firewall?" + query, revision);
  const enabled = value?.enabled;
  useEffect(() => {
    if (!enabled) return;
    const interval = window.setInterval(refresh, 30_000);
    return () => window.clearInterval(interval);
  }, [enabled, refresh]);

  return <Panel title={widgetTitles.firewall} action={<Button size="sm" variant="ghost" onClick={refresh}>Refresh</Button>}>
    {!value ? <State error={error} retry={refresh} /> : <>
      {!enabled && <p className="muted">Direct syslog receiver is off.</p>}
      <div className="health-grid">
        <div><span>Firewall blocks</span><strong>{value.blockedCount.toLocaleString()}</strong></div>
        <div><span>Suricata alerts</span><strong>{value.idsCount.toLocaleString()}</strong></div>
      </div>
      <div className="opnsense-ranks">
        <Ranking title="Top blocked inbound sources" rows={value.blocked} blocked onSelect={setIp} selected={ip} />
        <Ranking title="Repeated inbound sources" rows={value.repeated} onSelect={setIp} selected={ip} />
      </div>
      <div className="opnsense-recent">
        <h3>Recent events{ip && " · " + ip}</h3>
        {ip && <Button size="sm" variant="ghost" onClick={() => setIp("")}>Clear IP filter</Button>}
      </div>
      {value.recent.length ? <div className="mini-list">
        {value.recent.map(event => <div key={event.id} className="opnsense-event">
          <span><Pill>{event.action}</Pill> {event.sourceIp} → {event.destinationIp}
            {event.destinationPort != null && " port " + event.destinationPort}</span>
          <small>{[event.firewall, event.kind, event.interface, event.direction, event.protocol,
            event.signature || (event.rule && "Rule " + event.rule), date(event.occurredAt || event.receivedAt)].filter(Boolean).join(" · ")}</small>
        </div>)}
      </div> : <State>No matching syslog events in this time range.</State>}
    </>}
  </Panel>;
}

function Ranking({ title, rows, selected, blocked = false, onSelect }: {
  title: string; rows: Rank[]; selected: string; blocked?: boolean; onSelect: (ip: string) => void;
}) {
  return <section>
    <h3>{title}</h3>
    {rows.length ? <div className="mini-list">{rows.map(row =>
      <button key={row.ip} type="button" aria-pressed={selected === row.ip} onClick={() => onSelect(row.ip)}>
        <span>{row.ip}</span><strong>{(blocked ? row.blocked : row.count).toLocaleString()}</strong>
      </button>)}</div> : <p className="muted">No matching inbound events.</p>}
  </section>;
}
