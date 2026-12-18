import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { request, type User, type Asset, type Integration, type Page, type Navigate, type Query, date, searchString, useRead } from "./api";
import { ActionForm, Choice, Field, Panel, Pill, State, field } from "./shared";

type Trace = { integrationId: string; id: string; requestId: string; occurredAt: string; clientIp: string; host: string;
  router: string; service: string; backendAddress: string; status: number; durationMs: number };
type Proxy = { requestId: string; occurredAt?: string; receivedAt: string; firewall: string; sourceIp: string;
  frontend?: string; backend?: string; backendServer?: string; httpStatus?: number };
type Binding = { id: string; integrationId: string; assetId: string; backendAddress: string };
type TraceData = { traces: Trace[]; proxies: Proxy[]; bindings: Binding[];
  assets: { id: string; name: string; site: string }[];
  applications: { assetId: string; requestId: string; occurredAt: string; status?: number }[] };

function Bindings({ refresh }: { refresh: () => void }) {
  const bindings = useRead<Binding[]>("/traffic-bindings");
  const integrations = useRead<Integration[]>("/integrations");
  const assets = useRead<Page<Asset>>("/assets");
  return <Panel title="Backend to Asset bindings">
    <p className="muted">Use the exact backend address reported by Traefik. Assets and the Traefik source must belong to the same site.</p>
    {bindings.error && <State error={bindings.error} retry={bindings.refresh} />}
    {bindings.value?.map(binding => <div className="actions" key={binding.id}>
      <span>{binding.backendAddress} · {assets.value?.items.find(asset => asset.id === binding.assetId)?.name || binding.assetId}</span>
      <Button size="sm" variant="outline" onClick={async () => {
        await request("/traffic-bindings/" + binding.id, "DELETE"); bindings.refresh(); refresh();
      }}>Remove</Button>
    </div>)}
    <ActionForm submit="Bind backend" onSaved={() => { bindings.refresh(); refresh(); }} onSubmit={f =>
      request("/traffic-bindings", "POST", { integrationId: field(f, "integrationId"), assetId: field(f, "assetId"),
        backendAddress: field(f, "backendAddress") })}>
      <Choice label="Traefik integration" name="integrationId" options={(integrations.value || []).filter(x => x.source === "traefik").map(x => [x.id, x.name + " · " + x.site])} />
      <Field label="Backend address" name="backendAddress" placeholder="10.0.0.2:8080" required />
      <Field label="Asset ID" name="assetId" placeholder="Asset UUID" required />
    </ActionForm>
    <p className="muted">Asset IDs and names from the first inventory page</p>
    {assets.value?.items.map(asset => <div className="muted" key={asset.id}>{asset.name} · {asset.site} · {asset.id}</div>)}
  </Panel>;
}

export function TrafficTraceView({ query, navigate, user }: { query: Query; navigate: Navigate; user: User }) {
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
    </Panel>{user.role === "Admin" && <Bindings refresh={refresh} />}<Panel title="Requests">
      {!value ? <State error={error} retry={refresh} /> : !value.traces.length ? <State>No matching requests.</State> :
        <div className="table-wrap"><table><thead><tr><th>Time</th><th>Client</th><th>Host</th><th>Backend</th><th>Status</th><th>Trace</th></tr></thead>
          <tbody>{value.traces.map(trace => {
            const matches = value.proxies.filter(proxy => proxy.requestId === trace.requestId &&
              Math.abs(Date.parse(proxy.occurredAt || proxy.receivedAt) - Date.parse(trace.occurredAt)) <= 120000);
            const proxy = matches.length === 1 ? matches[0] : undefined;
            const binding = value.bindings.find(item => item.integrationId === trace.integrationId && item.backendAddress === trace.backendAddress);
            const asset = value.assets.find(item => item.id === binding?.assetId);
            const application = value.applications.filter(item => item.assetId === binding?.assetId && item.requestId === trace.requestId &&
              Math.abs(Date.parse(item.occurredAt) - Date.parse(trace.occurredAt)) <= 120000);
            return <tr key={trace.id}><td>{date(trace.occurredAt)}</td><td>{trace.clientIp}</td><td>{trace.host}</td>
              <td>{trace.backendAddress}</td><td><Pill>{String(trace.status)}</Pill></td>
              <td><button className="link-button" onClick={() => setExpanded(expanded === trace.id ? "" : trace.id)}>
                {expanded === trace.id ? "Hide" : "View"}</button>
                {expanded === trace.id && <div className="mini-list">
                  <div>Request ID · {trace.requestId}</div>
                  <div>OPNsense / HAProxy · {proxy ? [proxy.firewall, proxy.sourceIp, proxy.frontend, proxy.backend, proxy.backendServer].filter(Boolean).join(" → ") :
                    matches.length > 1 ? "Ambiguous matching events" : "No matching HAProxy event"}</div>
                  <div>Traefik · {trace.router} → {trace.service} → {trace.backendAddress}</div>
                  <div>Asset · {asset ? asset.name + " · " + asset.site : "No matching binding"}</div>
                  <div>Application log · {application.length === 1 ? "Received " + date(application[0].occurredAt) :
                    application.length > 1 ? "Ambiguous matching events" : "No matching event"}</div>
                  <div>HTTP {trace.status} · {trace.durationMs.toFixed(1)} ms</div>

                </div>}</td></tr>;
          })}</tbody></table></div>}
    </Panel></div></>;
}
