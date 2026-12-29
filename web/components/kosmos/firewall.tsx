import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { date, useRead } from "./api";
import { Country, IpWithFlag } from "./country";
import { widgetTitles } from "./dashboard-layout";
import { Panel, Pill, State } from "./shared";

type Rank = { ip: string; count: number; blocked: number; country?: string | null };
type Event = {
  id: string;
  receivedAt: string;
  occurredAt?: string;
  firewall: string;
  kind: "Firewall" | "Suricata";
  action: string;
  sourceIp: string;
  sourceCountry?: string | null;
  destinationCountry?: string | null;
  destinationIp: string;
  destinationPort?: number;
  interface?: string;
  direction?: string;
  protocol?: string;
  rule?: string;
  signature?: string;
};
type InboundPublicIp = { ip: string; count: number; passed: number; blocked: number; country?: string | null };
type TelemetrySummary = { audit: number; auditFail: number; gateway: number; gatewayAlarms: number; kernel: number; openvpn: number; dns: number; configd: number };
type FirewallData = {
  enabled: boolean;
  blockedCount: number;
  idsCount: number;
  telemetrySummary?: TelemetrySummary;
  inboundPublicIps?: InboundPublicIp[];
  blocked: Rank[];
  repeated: Rank[];
  recent: Event[];
};

export function FirewallWidget({ hours, revision, investigate, openEvents }: {
  hours: number; revision: number; investigate: (ip: string, firewall?: string) => void; openEvents: () => void;
}) {
  const [ip, setIp] = useState("");
  const query = new URLSearchParams({ hours: String(hours), ...(ip && { ip }) });
  const { value, error, refresh } = useRead<FirewallData>("/overview/firewall?" + query, revision);
  const enabled = value?.enabled;
  useEffect(() => {
    if (!enabled) return;
    const interval = window.setInterval(refresh, 30_000);
    return () => window.clearInterval(interval);
  }, [enabled, refresh]);

  const ts = value?.telemetrySummary;
  const hasExtended = Boolean(ts && (ts.audit + ts.gateway + ts.kernel + ts.openvpn + ts.dns + ts.configd > 0));

  return <Panel title={widgetTitles.firewall} action={<div className="actions">
    <Button size="sm" variant="ghost" onClick={refresh}>Refresh</Button>
    <Button size="sm" variant="outline" onClick={openEvents}>View events</Button>
  </div>}>
    {!value ? <State error={error} retry={refresh} /> : <>
      {!enabled && <p className="muted">Direct syslog receiver is off.</p>}
      <div className="health-grid">
        <div><span>Firewall blocks</span><strong>{value.blockedCount.toLocaleString()}</strong></div>
        <div><span>Suricata alerts</span><strong>{value.idsCount.toLocaleString()}</strong></div>
        {hasExtended && ts && <>
          <div><span>Admin audit / fail</span><strong>{ts.audit.toLocaleString()} / {ts.auditFail.toLocaleString()}</strong></div>
          <div><span>Gateways / CARP</span><strong>{ts.gateway.toLocaleString()} / {ts.kernel.toLocaleString()}</strong></div>
          <div><span>OpenVPN / DNS</span><strong>{ts.openvpn.toLocaleString()} / {ts.dns.toLocaleString()}</strong></div>
        </>}
      </div>
      {value.inboundPublicIps && value.inboundPublicIps.length > 0 && (
        <div className="wan-entry-strip" aria-label="Inbound public WAN IPs">
          <span className="muted">Inbound Public IPs:</span>
          {value.inboundPublicIps.map(row => (
            <span key={row.ip} className="wan-ip-pill" title={`${row.passed.toLocaleString()} passed · ${row.blocked.toLocaleString()} blocked`}>
              <IpWithFlag ip={row.ip} country={row.country} />
              <span className="muted">{row.count.toLocaleString()}</span>
            </span>
          ))}
        </div>
      )}
      <div className="opnsense-ranks">
        <Ranking title="Top blocked inbound sources" rows={value.blocked} blocked onSelect={setIp} selected={ip} investigate={investigate} />
        <Ranking title="Repeated inbound sources" rows={value.repeated} onSelect={setIp} selected={ip} investigate={investigate} />
      </div>
      <div className="opnsense-recent">
        <h3>Recent events{ip && <> · <Country code={value.blocked.find(row => row.ip === ip)?.country ?? value.repeated.find(row => row.ip === ip)?.country} flagOnly unknown="" /> {ip}</>}</h3>
        {ip && <Button size="sm" variant="ghost" onClick={() => setIp("")}>Clear IP filter</Button>}
      </div>
      {value.recent.length ? <div className="mini-list">
        {value.recent.map(event => <div key={event.id} className="opnsense-event">
          <span><Pill>{event.action}</Pill> <button className="ip-link" type="button"
            onClick={() => investigate(event.sourceIp, event.firewall)}><Country code={event.sourceCountry} flagOnly unknown="" /> {event.sourceIp}</button> → <Country code={event.destinationCountry} flagOnly unknown="" /> {event.destinationIp}
            {event.destinationPort != null && " port " + event.destinationPort}</span>
          <small>{[event.firewall, event.kind, event.interface, event.direction, event.protocol,
            event.signature || (event.rule && "Rule " + event.rule), date(event.occurredAt || event.receivedAt)].filter(Boolean).join(" · ")}</small>
        </div>)}
      </div> : <State>No matching syslog events in this time range.</State>}
    </>}
  </Panel>;
}

function Ranking({ title, rows, selected, blocked = false, onSelect, investigate }: {
  title: string; rows: Rank[]; selected: string; blocked?: boolean; onSelect: (ip: string) => void; investigate: (ip: string) => void;
}) {
  return <section>
    <h3>{title}</h3>
    {rows.length ? <div className="mini-list">{rows.map(row =>
      <div key={row.ip} className="opnsense-rank">
        <button type="button" className="ip-link" onClick={() => investigate(row.ip)}><Country code={row.country} flagOnly unknown="" /> {row.ip}</button>
        <div><strong>{(blocked ? row.blocked : row.count).toLocaleString()}</strong>
          <Button size="sm" variant="ghost" type="button" aria-label={"Filter events by " + row.ip}
            aria-pressed={selected === row.ip} onClick={() => onSelect(row.ip)}>Filter</Button></div>
      </div>)}</div> : <p className="muted">No matching inbound events.</p>}
  </section>;
}
