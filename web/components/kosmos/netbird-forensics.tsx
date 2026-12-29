import { useState } from "react";
import { AlertTriangle, Download, FileText, Network, RefreshCw, Search, ShieldAlert, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type Navigate, type Query, date, searchString, useRead } from "./api";
import { IpWithFlag } from "./country";
import { Panel, Pill, State } from "./shared";
import { formatBytes } from "./v0250-models";

type FlowRow = {
  id: string; routerName: string; occurredAt: string; sourcePeerIp: string; sourcePort?: number | null;
  sourceCountry?: string | null;
  natSourceIp?: string | null; destinationIp: string; destinationPort?: number | null; protocol: string;
  destinationCountry?: string | null;
  destinationScope: string; matchedResource?: string | null; peerName?: string | null;
  userEmail?: string | null; userName?: string | null; peerGroups: string[];
  bytesSent: number; bytesReceived: number; action: string; anomalyTag?: string | null;
};

type TopologyResponse = {
  hours: number;
  summary: {
    totalPeers: number; connectedPeers: number; routingPeersOnline: number; routingPeersTotal: number;
    internalResources: number; externalResources: number; totalFlows: number; totalAnomalies: number;
  };
  routingPeers: { id: string; name: string; overlayIp: string; connected: boolean; version: string; os: string }[];
  resources: { id: string; networkName: string; resourceName: string; address: string; scope: string }[];
  routerFlows: { routerName: string; destinationScope: string; flows: number; bytes: number; anomalies: number }[];
};

type DossierResponse = {
  integritySha256: string;
  dossier: {
    query: string;
    windowHours: number;
    generatedAtUtc: string;
    peers: { peerId: string; name: string; overlayIp: string; userEmail?: string; os: string; version: string; connected: boolean; groups: string[] }[];
    summary: {
      peerCount: number; totalFlows: number; internalFlows: number; externalFlows: number;
      anomalyFlows: number; totalBytesSent: number; totalBytesReceived: number; distinctDestinations: number;
    };
    topDestinations: {
      destinationIp: string; destinationCountry?: string | null; destinationPort?: number | null; destinationScope: string;
      matchedResource?: string | null; connections: number; bytesSent: number; bytesReceived: number; anomalies: number;
    }[];
    recentFlows: FlowRow[];
  };
};

type PostureResponse = {
  summary: {
    totalPeers: number; duplicatePeerGroups: number; dormantPeersCount: number;
    outdatedClientsCount: number; unboundRoutersCount: number; resourcesCount: number; dnsCacheEntries: number;
  };
  duplicatePeers: { name: string; count: number; ips: string[]; groups: string[] }[];
  dormantPeers: { peerId: string; name: string; overlayIp: string; userEmail?: string; groups: string[]; daysInactive: number }[];
  outdatedPeers: { peerId: string; name: string; overlayIp: string; version: string; os: string; connected: boolean }[];
  unboundRouters: { peerId: string; name: string; overlayIp: string; connected: boolean; version: string }[];
};

export function NetBirdForensicsView({ query, navigate, revision }: {
  query: Query; navigate: Navigate; revision: number;
}) {
  const [tab, setTab] = useState<"topology" | "flows" | "dossier" | "posture">(
    (query.tab as "topology" | "flows" | "dossier" | "posture") || "flows",
  );
  const [flowHours, setFlowHours] = useState("720");
  const [flowQuery, setFlowQuery] = useState(query.q || "");
  const [flowScope, setFlowScope] = useState("");
  const [anomalyOnly, setAnomalyOnly] = useState(false);

  const [dossierInput, setDossierInput] = useState(query.q || "");
  const [dossierTarget, setDossierTarget] = useState(query.q || "");

  const topology = useRead<TopologyResponse>(tab === "topology" ? "/netbird/forensics/topology?hours=24" : null, revision);
  const flows = useRead<{ hours: number; totalReturned: number; summary: { internalCount: number; externalCount: number; anomalyCount: number; totalBytes: number }; items: FlowRow[] }>(
    tab === "flows"
      ? "/netbird/forensics/flows?" + searchString({ hours: flowHours, query: flowQuery, scope: flowScope, anomalyOnly: anomalyOnly ? "true" : "" })
      : null,
    revision,
  );
  const dossier = useRead<DossierResponse>(
    tab === "dossier" && dossierTarget ? `/netbird/forensics/user-profile?hours=720&query=${encodeURIComponent(dossierTarget)}` : null,
    revision,
  );
  const posture = useRead<PostureResponse>(tab === "posture" ? "/netbird/forensics/posture" : null, revision);

  function openDossier(target: string) {
    setDossierInput(target);
    setDossierTarget(target);
    setTab("dossier");
  }

  function downloadDossierMarkdown(res: DossierResponse) {
    const d = res.dossier;
    const lines = [
      `# NetBird VPN Forensic Dossier — ${d.query}`,
      `- **Generated (UTC):** ${d.generatedAtUtc}`,
      `- **Integrity SHA-256:** \`${res.integritySha256}\``,
      `- **Window:** Last ${d.windowHours} hours`,
      `- **Flows:** ${d.summary.totalFlows} (Internal: ${d.summary.internalFlows}, External: ${d.summary.externalFlows}, Anomalies: ${d.summary.anomalyFlows})`,
      `- **Data Transferred:** ↑ ${formatBytes(d.summary.totalBytesSent)} / ↓ ${formatBytes(d.summary.totalBytesReceived)}`,
      "",
      "## Top Destinations Accessed",
      "| Destination | Scope | Resource | Connections | Bytes Sent | Bytes Received | Anomalies |",
      "|---|---|---|---|---|---|---|",
      ...d.topDestinations.map(x => `| ${x.destinationIp}:${x.destinationPort ?? "*"} | ${x.destinationScope} | ${x.matchedResource ?? "—"} | ${x.connections} | ${formatBytes(x.bytesSent)} | ${formatBytes(x.bytesReceived)} | ${x.anomalies} |`),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `netbird-dossier-${d.query.replace(/[^a-zA-Z0-9._-]/g, "_")}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const csvUrl = "/api/v1/netbird/forensics/flows?" + searchString({
    hours: flowHours, query: flowQuery, scope: flowScope, anomalyOnly: anomalyOnly ? "true" : "", format: "csv",
  });

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>NetBird VPN Forensics &amp; Audit</h1>
          <p>Pre-NAT User &amp; Peer Activity Attribution across Internal VLANs &amp; External AWS RDS / Estar (30-Day Retention)</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => { topology.refresh(); flows.refresh(); dossier.refresh(); posture.refresh(); }}>
          <RefreshCw size={14} /> Refresh
        </Button>
      </div>

      <nav className="section-tabs" aria-label="NetBird Forensics tabs">
        <button aria-current={tab === "flows" ? "page" : undefined} onClick={() => setTab("flows")}>30-Day User &amp; Peer Activity</button>
        <button aria-current={tab === "dossier" ? "page" : undefined} onClick={() => setTab("dossier")}>Suspect User Dossier</button>
        <button aria-current={tab === "topology" ? "page" : undefined} onClick={() => setTab("topology")}>Live Topology &amp; Flows</button>
        <button aria-current={tab === "posture" ? "page" : undefined} onClick={() => setTab("posture")}>Posture &amp; Peer Hygiene</button>
      </nav>

      {tab === "flows" && (
        <Panel
          title="30-Day Pre-NAT VPN Client Activity"
          action={<a className="button-link" href={csvUrl} download="netbird-flows.csv"><Download size={14} /> Export CSV</a>}
        >
          <div className="filter-bar-compact">
            <select aria-label="Flow window" value={flowHours} onChange={e => setFlowHours(e.target.value)}>
              <option value="24">Last 24h</option>
              <option value="168">Last 7 days</option>
              <option value="720">Last 30 days</option>
            </select>
            <Input value={flowQuery} onChange={e => setFlowQuery(e.target.value)} placeholder="Search user email, peer, 100.72.x.x, or AWS RDS…" aria-label="Search NetBird flows" />
            <select aria-label="Destination scope" value={flowScope} onChange={e => setFlowScope(e.target.value)}>
              <option value="">Internal + External</option>
              <option value="Internal">Internal VLANs only</option>
              <option value="External">External (AWS RDS / Estar) only</option>
              <option value="Overlay">Overlay peer-to-peer</option>
            </select>
            <label className="inline-check">
              <input type="checkbox" checked={anomalyOnly} onChange={e => setAnomalyOnly(e.target.checked)} />
              <span><ShieldAlert size={13} /> Anomalies only</span>
            </label>
          </div>

          {!flows.value ? <State error={flows.error} retry={flows.refresh}>Loading NetBird client flows…</State> : (
            <div className="stack">
              <div className="kpis">
                <div className="metric-card"><span>Matched flows</span><strong>{flows.value.totalReturned.toLocaleString()}</strong></div>
                <div className="metric-card"><span>Internal accesses</span><strong>{flows.value.summary.internalCount.toLocaleString()}</strong></div>
                <div className="metric-card"><span>External accesses</span><strong>{flows.value.summary.externalCount.toLocaleString()}</strong></div>
                <div className="metric-card"><span>Anomalies</span><strong>{flows.value.summary.anomalyCount.toLocaleString()}</strong></div>
                <div className="metric-card"><span>Data transferred</span><strong>{formatBytes(flows.value.summary.totalBytes)}</strong></div>
              </div>
              {flows.value.items.length === 0 ? (
                <State>No pre-NAT VPN flows recorded in this filter window yet. Deploy compose.netbird-router-agent.yaml on your NetBird routing peers.</State>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Time</th><th>User / Peer (Pre-NAT)</th><th>Router</th><th>Destination &amp; Resource</th><th>Scope</th><th>Bytes ↑ / ↓</th><th>Anomaly</th><th>Audit</th></tr></thead>
                    <tbody>
                      {flows.value.items.map(f => (
                        <tr key={f.id}>
                          <td className="cell-nowrap">{date(f.occurredAt)}</td>
                          <td className="cell-nowrap">
                            <strong>{f.userEmail || f.peerName || f.sourcePeerIp}</strong>
                            <div className="muted"><IpWithFlag ip={f.sourcePeerIp} country={f.sourceCountry} />{f.peerName ? ` · ${f.peerName}` : ""}</div>
                          </td>
                          <td className="cell-nowrap">{f.routerName}{f.natSourceIp && <div className="muted">NAT <IpWithFlag ip={f.natSourceIp} /></div>}</td>
                          <td>
                            <strong>{f.matchedResource || f.destinationIp}</strong>
                            <div className="muted"><IpWithFlag ip={f.destinationIp} country={f.destinationCountry} port={f.destinationPort} /> ({f.protocol.toUpperCase()})</div>
                          </td>
                          <td><Pill>{f.destinationScope}</Pill></td>
                          <td>↑ {formatBytes(f.bytesSent)}<div className="muted">↓ {formatBytes(f.bytesReceived)}</div></td>
                          <td>{f.anomalyTag ? <Pill>{f.anomalyTag}</Pill> : "—"}</td>
                          <td>
                            <div className="actions">
                              <Button size="xs" variant="ghost" onClick={() => openDossier(f.userEmail || f.peerName || f.sourcePeerIp)}>
                                <UserCheck size={12} /> Dossier
                              </Button>
                              <Button size="xs" variant="ghost" onClick={() => navigate("investigation", { ip: f.sourcePeerIp, hours: flowHours })}>
                                <Search size={12} /> IP
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </Panel>
      )}

      {tab === "dossier" && (
        <Panel title="Suspect User / Compromised Endpoint Forensic Dossier">
          <form className="actions" onSubmit={e => { e.preventDefault(); setDossierTarget(dossierInput.trim()); }}>
            <Input value={dossierInput} onChange={e => setDossierInput(e.target.value)} placeholder="Enter user email, hostname (e.g. DESKTOP-...), or 100.72.x.x" aria-label="Suspect user or peer query" />
            <Button type="submit"><Search size={14} /> Build Dossier</Button>
            {dossier.value && (
              <Button type="button" variant="outline" onClick={() => downloadDossierMarkdown(dossier.value!)}>
                <FileText size={14} /> Export Evidence (.md)
              </Button>
            )}
          </form>
          {!dossierTarget ? <State>Enter a user email, laptop hostname, or NetBird overlay IP to generate a 30-day SHA-256 signed forensic dossier.</State> :
            !dossier.value ? <State error={dossier.error} retry={dossier.refresh}>Compiling 30-day forensic dossier…</State> : (
              <div className="stack">
                <p className="muted">Chain-of-Custody Integrity SHA-256: <code>{dossier.value.integritySha256}</code></p>
                <div className="kpis">
                  <div className="metric-card"><span>Devices owned</span><strong>{dossier.value.dossier.summary.peerCount}</strong></div>
                  <div className="metric-card"><span>Internal flows</span><strong>{dossier.value.dossier.summary.internalFlows}</strong></div>
                  <div className="metric-card"><span>External flows</span><strong>{dossier.value.dossier.summary.externalFlows}</strong></div>
                  <div className="metric-card"><span>Anomalies</span><strong>{dossier.value.dossier.summary.anomalyFlows}</strong></div>
                  <div className="metric-card"><span>Downloaded (Exfil watch)</span><strong>{formatBytes(dossier.value.dossier.summary.totalBytesReceived)}</strong></div>
                </div>
                <h3>Top Internal &amp; External Destinations</h3>
                {dossier.value.dossier.topDestinations.length === 0 ? <State>No recorded flows for this identity in the past 30 days.</State> : (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Destination</th><th>Resource</th><th>Scope</th><th>Connections</th><th>Sent</th><th>Received</th><th>Anomalies</th></tr></thead>
                      <tbody>
                        {dossier.value.dossier.topDestinations.map(d => (
                          <tr key={`${d.destinationIp}:${d.destinationPort}`}>
                            <td><IpWithFlag ip={d.destinationIp} country={d.destinationCountry} port={d.destinationPort} /></td>
                            <td>{d.matchedResource || "—"}</td>
                            <td><Pill>{d.destinationScope}</Pill></td>
                            <td>{d.connections}</td>
                            <td>{formatBytes(d.bytesSent)}</td>
                            <td><strong>{formatBytes(d.bytesReceived)}</strong></td>
                            <td>{d.anomalies > 0 ? <Pill>{String(d.anomalies)}</Pill> : "0"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
        </Panel>
      )}

      {tab === "topology" && (
        !topology.value ? <State error={topology.error} retry={topology.refresh}>Loading NetBird live topology…</State> : (
          <div className="stack">
            <div className="kpis">
              <div className="metric-card"><span>Registered peers</span><strong>{topology.value.summary.totalPeers}</strong></div>
              <div className="metric-card"><span>Connected</span><strong>{topology.value.summary.connectedPeers}</strong></div>
              <div className="metric-card"><span>Routing peers online</span><strong>{topology.value.summary.routingPeersOnline} / {topology.value.summary.routingPeersTotal}</strong></div>
              <div className="metric-card"><span>Internal / External resources</span><strong>{topology.value.summary.internalResources} / {topology.value.summary.externalResources}</strong></div>
              <div className="metric-card"><span>24h Flows / Anomalies</span><strong>{topology.value.summary.totalFlows} / {topology.value.summary.totalAnomalies}</strong></div>
            </div>
            <div className="detail-grid">
              <Panel title="Routing Peers & Active Flows">
                {topology.value.routingPeers.length === 0 ? <State>Sync NetBird Management API to populate routing peers.</State> : (
                  <div className="mini-list">
                    {topology.value.routingPeers.map(r => (
                      <div key={r.id}>
                        <span><Network size={14} /> <strong>{r.name}</strong> (<code>{r.overlayIp}</code>)</span>
                        <Pill>{r.connected ? "Connected" : "Offline"}</Pill>
                      </div>
                    ))}
                  </div>
                )}
              </Panel>
              <Panel title="Mapped Internal & External Resources">
                {topology.value.resources.length === 0 ? <State>No NetBird network resources synced yet.</State> : (
                  <div className="mini-list">
                    {topology.value.resources.map(res => (
                      <div key={res.id}>
                        <span><strong>{res.resourceName}</strong> <small className="muted">({res.networkName})</small></span>
                        <span><code>{res.address}</code> <Pill>{res.scope}</Pill></span>
                      </div>
                    ))}
                  </div>
                )}
              </Panel>
            </div>
          </div>
        )
      )}

      {tab === "posture" && (
        !posture.value ? <State error={posture.error} retry={posture.refresh}>Evaluating NetBird security hygiene…</State> : (
          <div className="stack">
            <div className="kpis">
              <div className="metric-card"><span>Duplicate peer names</span><strong>{posture.value.summary.duplicatePeerGroups}</strong></div>
              <div className="metric-card"><span>Dormant peers (&gt;60d)</span><strong>{posture.value.summary.dormantPeersCount}</strong></div>
              <div className="metric-card"><span>Outdated clients (&lt;0.80)</span><strong>{posture.value.summary.outdatedClientsCount}</strong></div>
              <div className="metric-card"><span>Unbound routers</span><strong>{posture.value.summary.unboundRoutersCount}</strong></div>
              <div className="metric-card"><span>RDS DNS cache entries</span><strong>{posture.value.summary.dnsCacheEntries}</strong></div>
            </div>
            <div className="detail-grid">
              <Panel title="Duplicate Peer Hostnames">
                {posture.value.duplicatePeers.length === 0 ? <State>No duplicate peer hostnames detected.</State> : (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Hostname</th><th>Count</th><th>Overlay IPs</th><th>Groups</th></tr></thead>
                      <tbody>
                        {posture.value.duplicatePeers.map(d => (
                          <tr key={d.name}><td><strong>{d.name}</strong></td><td><Pill>{String(d.count)}</Pill></td><td><code>{d.ips.join(", ")}</code></td><td>{d.groups.join(", ")}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
              <Panel title="Dormant Privileged Peers (> 60 Days Inactive)">
                {posture.value.dormantPeers.length === 0 ? <State>No dormant peers over 60 days.</State> : (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Peer</th><th>User</th><th>Inactive</th><th>Groups</th></tr></thead>
                      <tbody>
                        {posture.value.dormantPeers.map(d => (
                          <tr key={d.peerId}><td><strong>{d.name}</strong><div className="muted">{d.overlayIp}</div></td><td>{d.userEmail || "—"}</td><td><AlertTriangle size={12} /> {d.daysInactive}d</td><td>{d.groups.join(", ")}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </div>
          </div>
        )
      )}
    </div>
  );
}
