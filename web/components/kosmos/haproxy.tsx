import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { date, useRead } from "./api";
import { Country } from "./country";
import { widgetTitles } from "./dashboard-layout";
import { Panel, Pill, State } from "./shared";

type Latency = { p95Ms: number | null };
type ProxyData = {
  summary: Latency & { requests: number; clientErrors: number; serverErrors: number };
  backends: (Latency & { backend: string; requests: number; serverErrors: number })[];
  recent: { id: string; receivedAt: string; occurredAt?: string; sourceIp: string; sourceCountry?: string | null; frontend: string;
    backend: string; backendServer: string; httpStatus: number; durationMs: number | null }[];
};

export function ProxyWidget({ hours, revision, investigate }: {
  hours: number; revision: number; investigate: (ip: string) => void;
}) {
  const [backend, setBackend] = useState("");
  const params = new URLSearchParams({ hours: String(hours), ...(backend && { backend }) });
  const { value, error, refresh } = useRead<ProxyData>("/overview/haproxy?" + params, revision);
  useEffect(() => {
    const timer = window.setInterval(refresh, 30_000);
    return () => window.clearInterval(timer);
  }, [refresh]);
  const ms = (value: number | null) => value == null ? "—" : value.toLocaleString() + " ms";
  return <Panel title={widgetTitles.haproxy} action={<Button variant="ghost" size="sm" onClick={refresh}>Refresh</Button>}>
    {!value ? <State error={error} retry={refresh} /> : <>
      <div className="health-grid">
        <div><span>HTTP requests</span><strong>{value.summary.requests.toLocaleString()}</strong></div>
        <div><span>HTTP 4xx</span><strong>{value.summary.clientErrors.toLocaleString()}</strong></div>
        <div><span>HTTP 5xx</span><strong>{value.summary.serverErrors.toLocaleString()}</strong></div>
        <div><span>p95 request duration</span><strong>{ms(value.summary.p95Ms)}</strong></div>
      </div>
      {!!value.backends.length && <div className="mini-list proxy-backends">
        {value.backends.map(row => <button key={row.backend} type="button" aria-pressed={backend === row.backend}
          onClick={() => setBackend(row.backend)}>
          <span>{row.backend}</span>
          <small>{row.requests.toLocaleString()} requests · {row.serverErrors.toLocaleString()} HTTP 5xx · p95 {ms(row.p95Ms)}</small>
        </button>)}
      </div>}
      <div className="opnsense-recent">
        <h3>Recent HTTP requests{backend && " · " + backend}</h3>
        {backend && <Button variant="ghost" size="sm" onClick={() => setBackend("")}>Clear backend filter</Button>}
      </div>
      {value.recent.length ? <div className="mini-list">
        {value.recent.map(row => <div className="opnsense-event" key={row.id}>
          <span><Pill>{String(row.httpStatus)}</Pill> <button type="button" className="ip-link" onClick={() => investigate(row.sourceIp)}>
            <Country code={row.sourceCountry} flagOnly unknown="" /> {row.sourceIp}</button> · {row.frontend} → {row.backend}/{row.backendServer}</span>
          <small>{ms(row.durationMs)} · {date(row.occurredAt || row.receivedAt)}</small>
        </div>)}
      </div> : <State>No HAProxy HTTP log records in this range.</State>}
    </>}
  </Panel>;
}
