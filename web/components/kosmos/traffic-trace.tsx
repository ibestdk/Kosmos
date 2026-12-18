import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { type Navigate, type Query, date, searchString, useRead } from "./api";
import { Field, Panel, Pill, State } from "./shared";

type Trace = { id: string; requestId: string; occurredAt: string; clientIp: string; host: string;
  router: string; service: string; backendAddress: string; status: number; durationMs: number };
type Proxy = { requestId: string; occurredAt?: string; receivedAt: string; firewall: string; sourceIp: string;
  frontend?: string; backend?: string; backendServer?: string; httpStatus?: number };
type TraceData = { traces: Trace[]; proxies: Proxy[] };

export function TrafficTraceView({ query, navigate }: { query: Query; navigate: Navigate }) {
  const [expanded, setExpanded] = useState("");
  const { value, error, refresh } = useRead<TraceData>("/traffic-trace?" + searchString({ q: query.q || "" }));
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    navigate("traffic-trace", { q: String(new FormData(event.currentTarget).get("q") || "").trim() });
  }
  return <><div className="page-heading"><div><h1>Traffic Trace</h1>
    <p>Find requests received by Traefik and match HAProxy request IDs</p></div></div>
    <div className="stack"><Panel title="Find traffic">
      <form className="filters" onSubmit={submit}>
        <Field name="q" label="Request ID, client IP or hostname" value={query.q} />
        <Button type="submit">Search</Button><Button type="button" variant="outline" onClick={refresh}>Refresh</Button>
      </form><p className="muted">Latest 100 requests received in the last 24 hours.</p>
    </Panel><Panel title="Requests">
      {!value ? <State error={error} retry={refresh} /> : !value.traces.length ? <State>No matching requests.</State> :
        <div className="table-wrap"><table><thead><tr><th>Time</th><th>Client</th><th>Host</th><th>Backend</th><th>Status</th><th>Trace</th></tr></thead>
          <tbody>{value.traces.map(trace => {
            const matches = value.proxies.filter(proxy => proxy.requestId === trace.requestId &&
              Math.abs(Date.parse(proxy.occurredAt || proxy.receivedAt) - Date.parse(trace.occurredAt)) <= 120000);
            const proxy = matches.length === 1 ? matches[0] : undefined;
            return <tr key={trace.id}><td>{date(trace.occurredAt)}</td><td>{trace.clientIp}</td><td>{trace.host}</td>
              <td>{trace.backendAddress}</td><td><Pill>{String(trace.status)}</Pill></td>
              <td><button className="link-button" onClick={() => setExpanded(expanded === trace.id ? "" : trace.id)}>
                {expanded === trace.id ? "Hide" : "View"}</button>
                {expanded === trace.id && <div className="mini-list">
                  <div>Request ID · {trace.requestId}</div>
                  <div>OPNsense / HAProxy · {proxy ? [proxy.firewall, proxy.sourceIp, proxy.frontend, proxy.backend, proxy.backendServer].filter(Boolean).join(" → ") :
                    matches.length > 1 ? "Ambiguous matching events" : "No matching HAProxy event"}</div>
                  <div>Traefik · {trace.router} → {trace.service} → {trace.backendAddress}</div>
                  <div>HTTP {trace.status} · {trace.durationMs.toFixed(1)} ms</div>
                  <div className="muted">Backend is the destination reported by Traefik. Host receipt requires application logs.</div>
                </div>}</td></tr>;
          })}</tbody></table></div>}
    </Panel></div></>;
}
