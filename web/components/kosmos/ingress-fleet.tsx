import { useState } from "react";
import { Check, Copy, FileCode2, GitCompare, Globe, RefreshCw, Search, ShieldAlert, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type Navigate, type Query, type User, date, request, searchString, useRead } from "./api";
import { copyToClipboard } from "./clipboard";
import { IpWithFlag } from "./country";
import { Panel, Pill, State } from "./shared";
import { notifyError, notifySuccess } from "./toast";
import { computeParityPct, formatBytes } from "./v0250-models";

type FleetNode = {
  id: string; site: string; provider: string; nodeName: string; clusterGroup: string; driftMode: string;
  version: string; agentVersion: string; status: string; watchdogOffline: boolean;
  lastHeartbeatAt: string; lastSnapshotAt?: string | null;
  routeCount: number; serviceCount: number; middlewareCount: number; fileCount: number;
  errorCount: number; warningCount: number; spoolBytes: number; droppedEvents: number;
  requests: number; errors4xx: number; errors5xx: number; suspicious: number;
  avgLatencyMs: number | null; rps: number;
};

type FleetResponse = {
  hours: number;
  summary: {
    totalNodes: number; onlineNodes: number; offlineNodes: number; totalRoutes: number;
    totalFiles: number; totalErrors: number; totalRequests: number; total5xx: number; totalSuspicious: number;
  };
  nodes: FleetNode[];
};

type RouteRow = {
  id: string; nodeName: string; site: string; provider: string; routeKey: string; name: string;
  projectGroup: string; sourceFile: string; protocol: string; domains: string[]; rule: string;
  entryPoints: string[]; serviceName: string; backendTargets: string[]; middlewares: string[];
  tlsEnabled: boolean; certExpiresAt?: string | null; status: string; errors: string[];
  readyEndpoints?: number | null; totalEndpoints?: number | null;
};

type AuditFinding = {
  id: string; provider: string; nodeName: string; routeKey: string; ruleCode: string;
  severity: string; title: string; detail: string; lastSeenAt: string;
};

type DriftResponse = {
  comparable: boolean;
  message?: string;
  candidates: { id: string; nodeName: string; provider: string; routeCount: number; fileCount: number; driftMode: string }[];
  comparison?: {
    driftMode: string;
    nodeA: { id: string; nodeName: string; provider: string; version: string; routeCount: number; fileCount: number; errorCount: number };
    nodeB: { id: string; nodeName: string; provider: string; version: string; routeCount: number; fileCount: number; errorCount: number };
    routeSummary: { total: number; synced: number; onlyNodeA: number; onlyNodeB: number; mismatch: number; versionMatch: boolean };
    fileSummary: { total: number; synced: number; onlyNodeA: number; onlyNodeB: number; hashMismatch: number };
    routes: { routeKey: string; name: string; projectGroup: string; state: string; changedFields: string[]; serviceA?: string; serviceB?: string; backendsA: string[]; backendsB: string[] }[];
    files: { relativePath: string; projectGroup: string; state: string; sha256A?: string; sha256B?: string; sizeA?: number; sizeB?: number }[];
    syncHelper?: { source: string; target: string; dryRunCommand: string; applyCommand: string; verifyHint: string } | null;
  };
};

type LogRow = {
  id: string; occurredAt: string; provider: string; nodeName?: string | null; requestId: string;
  clientIp: string; clientCountry?: string | null; host: string; method?: string | null; path?: string | null; userAgent?: string | null;
  router: string; service: string; backendAddress: string; status: number; durationMs: number;
  originDurationMs?: number | null; attackTag?: string | null;
};

export function IngressFleetView({ query, navigate, revision, user }: {
  query: Query; navigate: Navigate; revision: number; user: User;
}) {
  const [tab, setTab] = useState<"fleet" | "routes" | "audit" | "drift" | "logs">(
    (query.tab as "fleet" | "routes" | "audit" | "drift" | "logs") || "fleet",
  );
  const [providerFilter, setProviderFilter] = useState(query.provider || "");
  const [projectFilter, setProjectFilter] = useState("");
  const [routeSearch, setRouteSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [nodeAId, setNodeAId] = useState("");
  const [nodeBId, setNodeBId] = useState("");
  const [driftLayer, setDriftLayer] = useState<"routes" | "files">("routes");
  const [copiedCmd, setCopiedCmd] = useState("");

  // Logs filters
  const [logHours, setLogHours] = useState("24");
  const [logIp, setLogIp] = useState("");
  const [logHost, setLogHost] = useState(query.q || "");
  const [logAttackOnly, setLogAttackOnly] = useState(false);
  const [logStatusBand, setLogStatusBand] = useState("");

  const fleet = useRead<FleetResponse>("/ingress/fleet?hours=24", revision);
  const routes = useRead<{ total: number; projects: string[]; items: RouteRow[] }>(
    tab === "routes"
      ? "/ingress/routes?" + searchString({ provider: providerFilter, project: projectFilter, status: statusFilter, q: routeSearch })
      : null,
    revision,
  );
  const audit = useRead<{ total: number; bySeverity: { critical: number; high: number; medium: number; low: number }; items: AuditFinding[] }>(
    tab === "audit" ? "/ingress/audit?" + searchString({ provider: providerFilter }) : null,
    revision,
  );
  const drift = useRead<DriftResponse>(
    tab === "drift" ? "/ingress/drift?" + searchString({ nodeAId, nodeBId }) : null,
    revision,
  );
  const logs = useRead<{ hours: number; totalReturned: number; items: LogRow[] }>(
    tab === "logs"
      ? "/ingress/logs?" + searchString({
          hours: logHours,
          provider: providerFilter,
          clientIp: logIp,
          host: logHost,
          attackOnly: logAttackOnly ? "true" : "",
          statusMin: logStatusBand === "5xx" ? "500" : logStatusBand === "4xx" ? "400" : "",
          statusMax: logStatusBand === "4xx" ? "499" : "",
        })
      : null,
    revision,
  );

  async function copyText(text: string, label: string) {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedCmd(label);
      notifySuccess("Command copied to clipboard.");
      window.setTimeout(() => setCopiedCmd(cur => (cur === label ? "" : cur)), 1800);
    } else {
      notifyError("Clipboard copy failed. Select and copy manually.", "Clipboard unavailable");
    }
  }

  async function toggleDriftMode(id: string, nextMode: "ActiveActive" | "SplitRole") {
    try {
      await request(`/ingress/nodes/${id}/policy`, "PUT", { driftMode: nextMode });
      notifySuccess(`Drift mode updated to ${nextMode}.`);
      drift.refresh();
      fleet.refresh();
    } catch (e) {
      notifyError(e instanceof Error ? e.message : "Could not update policy.");
    }
  }

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>Ingress Fleet &amp; Config Audit</h1>
          <p>Unified Traefik, Nginx Proxy Manager, K3s Ingress &amp; NetBird Router Watchdog, Config Drift &amp; 30-Day Forensic Access Logs</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => { fleet.refresh(); routes.refresh(); audit.refresh(); drift.refresh(); logs.refresh(); }}>
          <RefreshCw size={14} /> Refresh
        </Button>
      </div>

      <nav className="section-tabs" aria-label="Ingress Fleet tabs">
        <button aria-current={tab === "fleet" ? "page" : undefined} onClick={() => setTab("fleet")}>Fleet &amp; Watchdog</button>
        <button aria-current={tab === "routes" ? "page" : undefined} onClick={() => setTab("routes")}>Web &amp; Domain Catalog</button>
        <button aria-current={tab === "audit" ? "page" : undefined} onClick={() => setTab("audit")}>Config Audit &amp; Errors</button>
        <button aria-current={tab === "drift" ? "page" : undefined} onClick={() => setTab("drift")}>Node Parity &amp; Sync Drift</button>
        <button aria-current={tab === "logs" ? "page" : undefined} onClick={() => setTab("logs")}>30-Day Forensic Logs</button>
      </nav>

      {tab === "fleet" && (
        !fleet.value ? <State error={fleet.error} retry={fleet.refresh}>Loading ingress fleet…</State> : (
          <div className="stack">
            <div className="kpis">
              <div className="metric-card"><span>Agents online</span><strong>{fleet.value.summary.onlineNodes} / {fleet.value.summary.totalNodes}</strong></div>
              <div className="metric-card"><span>Published web routes</span><strong>{fleet.value.summary.totalRoutes.toLocaleString()}</strong></div>
              <div className="metric-card"><span>Config errors</span><strong>{fleet.value.summary.totalErrors.toLocaleString()}</strong></div>
              <div className="metric-card"><span>Requests (24h)</span><strong>{fleet.value.summary.totalRequests.toLocaleString()}</strong></div>
              <div className="metric-card"><span>Suspicious / Attacks</span><strong>{fleet.value.summary.totalSuspicious.toLocaleString()}</strong></div>
            </div>

            <Panel title="Agent Fleet Watchdog" action={<span className="muted">Alert threshold: &gt; 3 min heartbeat gap</span>}>
              {fleet.value.nodes.length === 0 ? (
                <State>No ingress agents reporting yet. Create a Traefik, NPM, K3s, or NetBird Router integration in Admin -&gt; Integrations and deploy the agent sidecar.</State>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Node</th><th>Provider</th><th>Status</th><th>Version / Agent</th>
                        <th>Routes / Files</th><th>Errors</th><th>Traffic (24h)</th><th>5xx / Attacks</th><th>Spool</th><th>Last Heartbeat</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fleet.value.nodes.map(n => (
                        <tr key={n.id}>
                          <td><strong>{n.nodeName}</strong><div className="muted">{n.site} · {n.clusterGroup}</div></td>
                          <td><Pill>{n.provider}</Pill></td>
                          <td><Pill>{n.watchdogOffline ? "Offline" : n.status}</Pill></td>
                          <td className="cell-nowrap">{n.version || "—"}<div className="muted">agent {n.agentVersion || "—"}</div></td>
                          <td className="cell-nowrap">{n.routeCount.toLocaleString()} / {n.fileCount.toLocaleString()}</td>
                          <td>{n.errorCount > 0 ? <strong className="error">{n.errorCount}</strong> : "0"}</td>
                          <td className="cell-nowrap">{n.requests.toLocaleString()} <span className="muted">({n.rps} rps)</span></td>
                          <td className="cell-nowrap">{n.errors5xx} / {n.suspicious}</td>
                          <td className="cell-nowrap">{formatBytes(n.spoolBytes)}</td>
                          <td className="cell-nowrap">{date(n.lastHeartbeatAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </div>
        )
      )}

      {tab === "routes" && (
        <Panel title="Web & Domain Catalog" action={<span className="muted">{routes.value ? `${routes.value.total.toLocaleString()} routes` : ""}</span>}>
          <div className="filter-bar-compact">
            <Input value={routeSearch} onChange={e => setRouteSearch(e.target.value)} placeholder="Search domain, router, backend IP…" aria-label="Search routes" />
            <select aria-label="Filter provider" value={providerFilter} onChange={e => setProviderFilter(e.target.value)}>
              <option value="">All providers</option>
              <option value="traefik">Traefik</option>
              <option value="npm">NPM</option>
              <option value="k3s">K3s</option>
            </select>
            <select aria-label="Filter project folder" value={projectFilter} onChange={e => setProjectFilter(e.target.value)}>
              <option value="">All project folders</option>
              {(routes.value?.projects ?? []).map(p => <option key={p} value={p}>{p}</option>)}
            </select>
            <select aria-label="Filter status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option>
              <option value="Error">Errors only</option>
              <option value="Warning">Warnings</option>
              <option value="Enabled">Enabled</option>
            </select>
          </div>
          {!routes.value ? <State error={routes.error} retry={routes.refresh}>Loading web catalog…</State> : routes.value.items.length === 0 ? (
            <State>No matching web routes found.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Domain(s)</th><th>Router / Project</th><th>Node</th><th>TLS / Cert</th><th>Backend Targets</th><th>Status / Errors</th></tr></thead>
                <tbody>
                  {routes.value.items.map(r => (
                    <tr key={r.id}>
                      <td><strong>{r.domains.length ? r.domains.join(", ") : r.name}</strong><div className="muted"><Globe size={11} /> {r.entryPoints.join(", ") || "default"}</div></td>
                      <td>{r.name}<div className="muted">{r.projectGroup || "—"}{r.sourceFile ? ` · ${r.sourceFile}` : ""}</div></td>
                      <td><Pill>{r.provider}</Pill> {r.nodeName}</td>
                      <td>{r.tlsEnabled ? <Pill>TLS</Pill> : <span className="muted">HTTP</span>}{r.certExpiresAt && <div className="muted">exp {date(r.certExpiresAt)}</div>}</td>
                      <td><code>{r.backendTargets.join(", ") || r.serviceName || "—"}</code>{r.totalEndpoints != null && <div className="muted">Pods ready: {r.readyEndpoints}/{r.totalEndpoints}</div>}</td>
                      <td><Pill>{r.status}</Pill>{r.errors.length > 0 && <div className="error">{r.errors.join("; ")}</div>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {tab === "audit" && (
        !audit.value ? <State error={audit.error} retry={audit.refresh}>Running config audit…</State> : (
          <div className="stack">
            <div className="kpis">
              <div className="metric-card"><span>Critical</span><strong>{audit.value.bySeverity.critical}</strong></div>
              <div className="metric-card"><span>High</span><strong>{audit.value.bySeverity.high}</strong></div>
              <div className="metric-card"><span>Medium</span><strong>{audit.value.bySeverity.medium}</strong></div>
              <div className="metric-card"><span>Low (Hygiene)</span><strong>{audit.value.bySeverity.low}</strong></div>
            </div>
            <Panel title="Active Config Audit Findings & Cross-Platform Conflicts">
              {audit.value.items.length === 0 ? <State>Zero active configuration errors or security findings.</State> : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Severity</th><th>Rule</th><th>Node / Provider</th><th>Title &amp; Detail</th><th>Last Seen</th></tr></thead>
                    <tbody>
                      {audit.value.items.map(f => (
                        <tr key={f.id}>
                          <td><Pill>{f.severity}</Pill></td>
                          <td><code>{f.ruleCode}</code></td>
                          <td><Pill>{f.provider}</Pill> {f.nodeName}</td>
                          <td><strong>{f.title}</strong><div className="muted">{f.detail}</div></td>
                          <td>{date(f.lastSeenAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </div>
        )
      )}

      {tab === "drift" && (
        !drift.value ? <State error={drift.error} retry={drift.refresh}>Comparing ingress node parity…</State> : !drift.value.comparable || !drift.value.comparison ? (
          <Panel title="Node Parity & Drift Comparator"><State>{drift.value.message || "Add at least two ingress nodes to compare parity."}</State></Panel>
        ) : (
          <div className="stack">
            <Panel
              title="Node Parity & Sync Drift Comparator"
              action={
                <div className="actions">
                  <select aria-label="Primary node A" value={nodeAId || drift.value.comparison.nodeA.id} onChange={e => setNodeAId(e.target.value)}>
                    {drift.value.candidates.map(c => <option key={c.id} value={c.id}>{c.nodeName} ({c.provider})</option>)}
                  </select>
                  <GitCompare size={15} />
                  <select aria-label="Peer node B" value={nodeBId || drift.value.comparison.nodeB.id} onChange={e => setNodeBId(e.target.value)}>
                    {drift.value.candidates.map(c => <option key={c.id} value={c.id}>{c.nodeName} ({c.provider})</option>)}
                  </select>
                  {user.role === "Admin" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => toggleDriftMode(
                        drift.value!.comparison!.nodeA.id,
                        drift.value!.comparison!.driftMode === "ActiveActive" ? "SplitRole" : "ActiveActive",
                      )}
                    >
                      Mode: {drift.value.comparison.driftMode}
                    </Button>
                  )}
                </div>
              }
            >
              <div className="kpis">
                <div className="metric-card"><span>Route parity</span><strong>{computeParityPct(drift.value.comparison.routeSummary.synced, drift.value.comparison.routeSummary.total)}%</strong></div>
                <div className="metric-card"><span>Only on {drift.value.comparison.nodeA.nodeName}</span><strong>{drift.value.comparison.routeSummary.onlyNodeA}</strong></div>
                <div className="metric-card"><span>Only on {drift.value.comparison.nodeB.nodeName}</span><strong>{drift.value.comparison.routeSummary.onlyNodeB}</strong></div>
                <div className="metric-card"><span>Config Mismatch</span><strong>{drift.value.comparison.routeSummary.mismatch}</strong></div>
                <div className="metric-card"><span>YAML File Hash Drift</span><strong>{drift.value.comparison.fileSummary.hashMismatch + drift.value.comparison.fileSummary.onlyNodeA + drift.value.comparison.fileSummary.onlyNodeB}</strong></div>
              </div>
              <div className="parity-bar-track" aria-label="Route parity percentage">
                <div className="parity-bar-fill" style={{ width: `${computeParityPct(drift.value.comparison.routeSummary.synced, drift.value.comparison.routeSummary.total)}%` }} />
              </div>

              <div className="actions">
                <Button size="sm" variant={driftLayer === "routes" ? "secondary" : "outline"} onClick={() => setDriftLayer("routes")}>
                  Runtime Routes Diff ({drift.value.comparison.routeSummary.total})
                </Button>
                <Button size="sm" variant={driftLayer === "files" ? "secondary" : "outline"} onClick={() => setDriftLayer("files")}>
                  <FileCode2 size={14} /> YAML File Tree Diff ({drift.value.comparison.fileSummary.total})
                </Button>
              </div>

              {driftLayer === "routes" ? (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>State</th><th>Route</th><th>Project</th><th>Changed Fields</th><th>{drift.value.comparison.nodeA.nodeName}</th><th>{drift.value.comparison.nodeB.nodeName}</th></tr></thead>
                    <tbody>
                      {drift.value.comparison.routes.map(r => (
                        <tr key={r.routeKey}>
                          <td><Pill>{r.state}</Pill></td>
                          <td><strong>{r.name}</strong></td>
                          <td>{r.projectGroup || "—"}</td>
                          <td>{r.changedFields.join(", ") || "—"}</td>
                          <td><code>{r.backendsA.join(", ") || r.serviceA || "—"}</code></td>
                          <td><code>{r.backendsB.join(", ") || r.serviceB || "—"}</code></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>State</th><th>Config File</th><th>Project Folder</th><th>SHA-256 ({drift.value.comparison.nodeA.nodeName})</th><th>SHA-256 ({drift.value.comparison.nodeB.nodeName})</th></tr></thead>
                    <tbody>
                      {drift.value.comparison.files.map(f => (
                        <tr key={f.relativePath}>
                          <td><Pill>{f.state}</Pill></td>
                          <td><code>{f.relativePath}</code></td>
                          <td>{f.projectGroup}</td>
                          <td><code>{f.sha256A ? f.sha256A.slice(0, 12) : "missing"}</code></td>
                          <td><code>{f.sha256B ? f.sha256B.slice(0, 12) : "missing"}</code></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {drift.value.comparison.syncHelper && (
                <div className="sync-helper-box">
                  <div className="sync-helper-head">
                    <strong><Terminal size={14} /> Safe Traefik Sync Helper ({drift.value.comparison.syncHelper.source} → {drift.value.comparison.syncHelper.target})</strong>
                    <span className="muted">Automatically skips *.bak and *.tar.gz files</span>
                  </div>
                  <div className="sync-cmd-row">
                    <span>1. Dry-run preview:</span>
                    <code>{drift.value.comparison.syncHelper.dryRunCommand}</code>
                    <Button size="xs" variant="outline" onClick={() => copyText(drift.value!.comparison!.syncHelper!.dryRunCommand, "dry")}>
                      {copiedCmd === "dry" ? <Check size={12} /> : <Copy size={12} />} Copy
                    </Button>
                  </div>
                  <div className="sync-cmd-row">
                    <span>2. Apply safe sync:</span>
                    <code>{drift.value.comparison.syncHelper.applyCommand}</code>
                    <Button size="xs" variant="outline" onClick={() => copyText(drift.value!.comparison!.syncHelper!.applyCommand, "apply")}>
                      {copiedCmd === "apply" ? <Check size={12} /> : <Copy size={12} />} Copy
                    </Button>
                  </div>
                  <p className="muted">{drift.value.comparison.syncHelper.verifyHint}</p>
                </div>
              )}
            </Panel>
          </div>
        )
      )}

      {tab === "logs" && (
        <Panel title="30-Day Forensic Access Logs" action={<span className="muted">100% full request retention</span>}>
          <div className="filter-bar-compact">
            <select aria-label="Log window" value={logHours} onChange={e => setLogHours(e.target.value)}>
              <option value="1">Last 1h</option>
              <option value="24">Last 24h</option>
              <option value="168">Last 7 days</option>
              <option value="720">Last 30 days</option>
            </select>
            <Input value={logIp} onChange={e => setLogIp(e.target.value)} placeholder="Client IP…" aria-label="Filter client IP" />
            <Input value={logHost} onChange={e => setLogHost(e.target.value)} placeholder="Host / Domain…" aria-label="Filter host" />
            <select aria-label="Status band" value={logStatusBand} onChange={e => setLogStatusBand(e.target.value)}>
              <option value="">All status</option>
              <option value="4xx">4xx</option>
              <option value="5xx">5xx</option>
            </select>
            <label className="inline-check">
              <input type="checkbox" checked={logAttackOnly} onChange={e => setLogAttackOnly(e.target.checked)} />
              <span><ShieldAlert size={13} /> Suspicious / Attacks only</span>
            </label>
          </div>
          {!logs.value ? <State error={logs.error} retry={logs.refresh}>Querying forensic access logs…</State> : logs.value.items.length === 0 ? (
            <State>No matching access log entries in this window.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Time</th><th>Node</th><th>Client IP</th><th>Request</th><th>Status</th><th>Latency</th><th>Tag</th><th>Actions</th></tr></thead>
                <tbody>
                  {logs.value.items.map(l => (
                    <tr key={l.id}>
                      <td className="cell-nowrap">{date(l.occurredAt)}</td>
                      <td className="cell-nowrap"><Pill>{l.provider}</Pill> {l.nodeName || "—"}</td>
                      <td className="cell-nowrap"><IpWithFlag ip={l.clientIp} country={l.clientCountry} /></td>
                      <td>
                        <strong>{l.method || "GET"}</strong> {l.host}<code>{l.path || "/"}</code>
                        {l.userAgent && l.userAgent.trim() !== "-" && <div className="muted">{l.userAgent}</div>}
                      </td>
                      <td className="cell-nowrap"><Pill>{String(l.status)}</Pill></td>
                      <td className="cell-nowrap">{l.durationMs.toFixed(1)} ms</td>
                      <td className="cell-nowrap">{l.attackTag ? <Pill>{l.attackTag}</Pill> : "—"}</td>
                      <td className="cell-nowrap">
                        <div className="actions">
                          <Button size="xs" variant="ghost" onClick={() => navigate("investigation", { ip: l.clientIp, hours: logHours })}>
                            <Search size={12} /> IP
                          </Button>
                          {l.requestId && (
                            <Button size="xs" variant="ghost" onClick={() => navigate("traffic-trace", { q: l.requestId })}>Trace</Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}
