"use client";

import { useState } from "react";
import { Download, Play, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, levels, request, useRead, type Integration } from "./api";
import { Fields, Panel, Pill, State } from "./shared";
import type { ViewProps } from "./views";
import { downloadCsv, NocRecordsPanel, statusTone } from "./noc-records-panel";
import { NocExecutiveReportPanel } from "./noc-executive-report";
import { NocCapacityForecastPanel } from "./noc-capacity-forecast";

type AiInsightsResponse = {
  aiEnabled: boolean;
  autoTriage: boolean;
  primaryModel?: string | null;
  calls24h: number;
  cost24h: number;
  analyses: {
    id: string;
    incidentId: string;
    incidentTitle: string;
    incidentStatus: string;
    incidentPriority: number;
    state: string;
    model: string;
    result?: string | null;
    error?: string | null;
    createdAt: string;
    analysisDecision?: string | null;
    analysisReviewedBy?: string | null;
  }[];
  alertPatterns: {
    title: string;
    source: string;
    site: string;
    severity: number;
    activeAlerts: number;
    totalOccurrences: number;
    lastSeen: string;
  }[];
};

type CapacityResponse = {
  hours: number;
  methodology: string;
  summary: { totalAssets: number; critical: number; watch: number; normal: number; noTelemetry: number };
  items: {
    id: string;
    name: string;
    site: string;
    environment: string;
    status: string;
    pressure: string;
    sampleCount: number;
    avgCpu?: number | null;
    maxCpu?: number | null;
    avgRam?: number | null;
    maxRam?: number | null;
    avgDisk?: number | null;
    maxDisk?: number | null;
    avgLatencyMs?: number | null;
    maxPacketLossPct?: number | null;
  }[];
};

type ServiceSummaryRow = {
  service: { id: string; name: string; site: string; status: string; target: number; availability: number | null; burnHour: number | null; atRisk: boolean; targetMissed: boolean };
};

type NotificationChannel = { id: string; name: string; kind: string; enabled: boolean; target?: string };
type PipelineHealth = { auditForwarding: boolean; notificationForwarding: boolean; autoTriage: boolean };

const pct = (v?: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);

function extractAiSummary(raw?: string | null): string {
  if (!raw) return "—";
  try {
    const parsed = JSON.parse(raw) as { summary?: string };
    return typeof parsed?.summary === "string" && parsed.summary.trim() ? parsed.summary : "Structured analysis recorded";
  } catch {
    return "Raw analysis output";
  }
}

export function NocAiAssistantView({ query, navigate, revision, user, title }: ViewProps) {
  const section = query.section || "alerts";
  const insights = useRead<AiInsightsResponse>("/noc/ai-insights", revision);
  const capacity = useRead<CapacityResponse>(
    section === "anomaly" || section === "capacity" ? "/noc/capacity?hours=168" : null,
    revision,
  );

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || "AI Assistant"}</h1>
          <p>
            {section === "capacity" || section === "anomaly"
              ? "Deterministic statistical threshold and saturation indicators computed from stored telemetry alongside live AI triage state."
              : "Live Kosmos alert clusters, incident AI triage summaries, and analyst-reviewed root cause hypotheses."}
          </p>
        </div>
        <div className="actions">
          {user.role === "Admin" && (
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("settings", { tab: "openrouter" })}>
              OpenRouter Policy
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" onClick={() => { insights.refresh(); capacity.refresh(); }}>
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {insights.value && (
        <div className="health-grid" aria-label="AI Assistant status">
          <div><span>AI Triage</span><strong>{insights.value.aiEnabled ? "Active" : "Disabled"}</strong><small>{insights.value.primaryModel || "No model selected"}</small></div>
          <div><span>Auto-triage</span><strong>{insights.value.autoTriage ? "Enabled" : "Manual"}</strong></div>
          <div><span>Calls (24h)</span><strong>{insights.value.calls24h}</strong><small>${insights.value.cost24h.toFixed(4)} USD</small></div>
          <div><span>Recorded analyses</span><strong>{insights.value.analyses.length}</strong></div>
        </div>
      )}

      {(section === "overview" || section === "alerts" || section === "anomaly") && (
        <Panel title="Active alert patterns & recurring anomalies">
          {!insights.value ? (
            <State error={insights.error} retry={insights.refresh}>Loading alert patterns…</State>
          ) : !insights.value.alertPatterns.length ? (
            <State>No active alert patterns detected.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">Pattern</th><th scope="col">Source</th><th scope="col">Site</th><th scope="col">Severity</th><th scope="col">Active / Occurrences</th><th scope="col">Last seen</th></tr></thead>
                <tbody>
                  {insights.value.alertPatterns.map((p, i) => (
                    <tr key={p.title + i}>
                      <td>{p.title}</td>
                      <td>{p.source}</td>
                      <td>{p.site}</td>
                      <td><Pill tone={p.severity >= 3 ? "high" : undefined}>{levels[p.severity] || p.severity}</Pill></td>
                      <td>{p.activeAlerts} / {p.totalOccurrences}</td>
                      <td>{date(p.lastSeen)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {(section === "overview" || section === "summary" || section === "rca") && (
        <Panel title={section === "rca" ? "Incident root cause suggestions" : "Incident AI summaries"}>
          {!insights.value ? (
            <State error={insights.error} retry={insights.refresh}>Loading incident analyses…</State>
          ) : !insights.value.analyses.length ? (
            <State>No AI incident analyses have been generated yet. Trigger analysis from an open incident.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">Incident</th><th scope="col">State</th><th scope="col">Review</th><th scope="col">Summary</th><th scope="col">Generated</th></tr></thead>
                <tbody>
                  {insights.value.analyses.map(a => (
                    <tr key={a.id}>
                      <td>
                        <button type="button" className="link-button" onClick={() => navigate("incident", { id: a.incidentId })}>
                          {a.incidentTitle}
                        </button>
                      </td>
                      <td><Pill tone={statusTone(a.state)}>{a.state}</Pill></td>
                      <td>{a.analysisDecision ? <Pill tone={statusTone(a.analysisDecision)}>{a.analysisDecision}</Pill> : <span className="muted">Unreviewed</span>}</td>
                      <td>{a.error || extractAiSummary(a.result)}</td>
                      <td>{date(a.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {(section === "capacity" || section === "anomaly") && capacity.value && (
        <Panel title="Deterministic 7-day saturation & threshold projection">
          <p className="muted">Computed deterministically from stored asset metrics (Critical ≥ 90%, Watch ≥ 75%). No synthetic projections.</p>
          {!capacity.value.items.length ? (
            <State>No telemetry samples available for capacity projection.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">Asset</th><th scope="col">Site</th><th scope="col">Pressure</th><th scope="col">Peak CPU</th><th scope="col">Peak RAM</th><th scope="col">Peak Disk</th><th scope="col">Max Loss</th></tr></thead>
                <tbody>
                  {capacity.value.items.map(item => (
                    <tr key={item.id}>
                      <td><button type="button" className="link-button" onClick={() => navigate("asset", { id: item.id })}>{item.name}</button></td>
                      <td>{item.site}</td>
                      <td><Pill tone={statusTone(item.pressure)}>{item.pressure}</Pill></td>
                      <td>{pct(item.maxCpu)}</td>
                      <td>{pct(item.maxRam)}</td>
                      <td>{pct(item.maxDisk)}</td>
                      <td>{pct(item.maxPacketLossPct)}</td>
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

export function NocReportsView({ query, navigate, revision, user, title }: ViewProps) {
  const section = query.section || "performance";
  const [runningReportId, setRunningReportId] = useState<string | null>(null);
  const [reportDigest, setReportDigest] = useState<{ generatedAt: string; reportTitle: string; site: string; summary: string; metrics: { totalAssets: number; problemAssets: number; services: number; activeAlerts: number; openIncidents: number } } | null>(null);
  const [reportError, setReportError] = useState("");
  const services = useRead<ServiceSummaryRow[]>(section === "performance" || section === "slo" ? "/operations/services" : null, revision);
  const capacity = useRead<CapacityResponse>(section === "performance" || section === "capacity" ? "/noc/capacity?hours=168" : null, revision);

  if (section === "slo") {
    const rows = services.value ?? [];
    const atRiskCount = rows.filter(r => r.service.atRisk || r.service.targetMissed).length;
    const healthySloCount = rows.filter(r => !r.service.atRisk && !r.service.targetMissed && r.service.availability != null).length;

    return (
      <div className="stack">
        <div className="page-heading">
          <div>
            <h1>{title || "SLA / SLO"}</h1>
            <p>Live 30-day service availability compliance, error budget burn rate, and target-risk monitoring.</p>
          </div>
          <div className="actions">
            {rows.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  downloadCsv(
                    "kosmos-sla-slo.csv",
                    ["Service", "Site", "Status", "Availability30d", "Target", "ErrorBudgetRemainingPct", "BurnRate1h", "AtRisk"],
                    rows.map(({ service: s }) => {
                      const budget = s.availability == null ? null : Math.max(0, Math.min(100, ((s.availability - s.target) / Math.max(0.001, 100 - s.target) + 1) * 100));
                      return [s.name, s.site, s.status, s.availability, s.target, budget == null ? "" : budget.toFixed(1), s.burnHour, s.atRisk || s.targetMissed ? "Yes" : "No"];
                    }),
                  )
                }
              >
                <Download size={14} aria-hidden="true" />
                Export CSV
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("operations", { tab: "Service health" })}>
              Service Health
            </Button>
          </div>
        </div>
        <div className="health-grid" aria-label="SLO summary">
          <div><span>Tracked services</span><strong>{rows.length}</strong></div>
          <div><span>Meeting SLO</span><strong>{healthySloCount}</strong></div>
          <div><span>At risk / breached</span><strong>{atRiskCount}</strong></div>
        </div>
        <NocExecutiveReportPanel revision={revision} user={user} />
        <Panel title="Service SLO & error budget ledger">
          {!services.value ? <State error={services.error} retry={services.refresh}>Loading SLO data…</State> : !rows.length ? (
            <State>No monitored services configured yet.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Service</th>
                    <th scope="col">Site</th>
                    <th scope="col">30d Availability</th>
                    <th scope="col">SLO Target</th>
                    <th scope="col">Error Budget Left</th>
                    <th scope="col">1h Burn</th>
                    <th scope="col">Posture</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ service: s }) => {
                    const allowedError = Math.max(0.001, 100 - s.target);
                    const usedError = s.availability == null ? null : Math.max(0, 100 - s.availability);
                    const budgetLeftPct = usedError == null ? null : Math.max(0, Math.min(100, (1 - usedError / allowedError) * 100));
                    const posture = s.targetMissed ? "Breached" : s.atRisk ? "At Risk" : s.availability == null ? "Unknown" : "Healthy";
                    return (
                      <tr key={s.id}>
                        <td><button type="button" className="link-button" onClick={() => navigate("operations", { tab: "Service health", service: s.id })}>{s.name}</button></td>
                        <td>{s.site}</td>
                        <td>{s.availability == null ? "Unknown" : `${s.availability.toFixed(3)}%`}</td>
                        <td>{s.target}%</td>
                        <td>{budgetLeftPct == null ? "—" : `${budgetLeftPct.toFixed(1)}%`}</td>
                        <td>{s.burnHour == null ? "—" : `${s.burnHour.toFixed(1)}×`}</td>
                        <td><Pill tone={posture === "Breached" ? "high" : posture === "At Risk" ? "medium" : posture === "Healthy" ? "healthy" : undefined}>{posture}</Pill></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    );
  }

  if (section === "scheduled") {
    return (
      <div className="stack">
        <div className="page-heading"><div><h1>{title || "Scheduled Reports"}</h1><p>Define recurring SLA, capacity, and executive NOC reports and generate live digests on demand.</p></div></div>
        {reportError && <p className="error" role="alert">{reportError}</p>}
        {reportDigest && (
          <Panel
            title={`Generated digest · ${reportDigest.reportTitle}`}
            action={
              <div className="actions">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    downloadCsv(
                      "kosmos-scheduled-digest.csv",
                      ["Report", "Site", "GeneratedAt", "Assets", "ProblemAssets", "Services", "ActiveAlerts", "OpenIncidents"],
                      [[reportDigest.reportTitle, reportDigest.site, reportDigest.generatedAt, reportDigest.metrics.totalAssets, reportDigest.metrics.problemAssets, reportDigest.metrics.services, reportDigest.metrics.activeAlerts, reportDigest.metrics.openIncidents]],
                    )
                  }
                >
                  <Download size={12} aria-hidden="true" /> Export CSV
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={() => setReportDigest(null)}>Close</Button>
              </div>
            }
          >
            <p>{reportDigest.summary}</p>
            <div className="health-grid">
              <div><span>Assets (Problem)</span><strong>{reportDigest.metrics.totalAssets} ({reportDigest.metrics.problemAssets})</strong></div>
              <div><span>Monitored services</span><strong>{reportDigest.metrics.services}</strong></div>
              <div><span>Active alerts</span><strong>{reportDigest.metrics.activeAlerts}</strong></div>
              <div><span>Open incidents</span><strong>{reportDigest.metrics.openIncidents}</strong></div>
            </div>
          </Panel>
        )}
        <NocRecordsPanel
          domain="scheduled-report"
          title="Scheduled report definitions"
          description="Configure report cadence and recipients in PostgreSQL, or click Run now to generate a live digest."
          user={user}
          revision={revision}
          statusOptions={["Active", "Paused", "Draft"]}
          referenceLabel="Cadence / Format"
          referencePlaceholder="e.g. Monthly 1st 00:00 UTC · CSV"
          extraFields={[{ key: "recipients", label: "Recipients", placeholder: "noc-team@example.org" }]}
          extraAction={user.role !== "Viewer" ? (item => (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={runningReportId === item.id}
              onClick={async () => {
                setRunningReportId(item.id);
                setReportError("");
                try {
                  const res = await request<NonNullable<typeof reportDigest>>(`/noc/reports/scheduled/${item.id}/run`, "POST");
                  setReportDigest(res);
                } catch (e) {
                  setReportError(e instanceof Error ? e.message : "Could not generate report.");
                } finally {
                  setRunningReportId(null);
                }
              }}
            >
              <Play size={11} aria-hidden="true" />
              {runningReportId === item.id ? "Generating…" : "Run now"}
            </Button>
          )) : undefined}
          emptyMessage="No scheduled reports configured yet."
        />
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || (section === "capacity" ? "Capacity Planning" : "Performance Reports")}</h1>
          <p>Live service availability, SLO burn posture, and 7-day infrastructure capacity reports with CSV export.</p>
        </div>
        <div className="actions">
          {capacity.value && capacity.value.items.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                downloadCsv(
                  `kosmos-${section}-report.csv`,
                  ["Asset", "Site", "Pressure", "Samples", "AvgCPU", "MaxCPU", "AvgRAM", "MaxRAM", "MaxDisk", "AvgLatencyMs", "MaxPacketLossPct"],
                  capacity.value!.items.map(x => [x.name, x.site, x.pressure, x.sampleCount, x.avgCpu, x.maxCpu, x.avgRam, x.maxRam, x.maxDisk, x.avgLatencyMs, x.maxPacketLossPct]),
                )
              }
            >
              <Download size={14} aria-hidden="true" />
              Export CSV
            </Button>
          )}
        </div>
      </div>

      {section === "performance" && <NocExecutiveReportPanel revision={revision} user={user} />}
      {section === "capacity" && <NocCapacityForecastPanel revision={revision} navigate={navigate} />}

      {section === "performance" && (
        <Panel title="Service SLA & availability report">
          {!services.value ? <State error={services.error} retry={services.refresh}>Loading services…</State> : !services.value.length ? (
            <State>No monitored services configured yet.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">Service</th><th scope="col">Site</th><th scope="col">Status</th><th scope="col">30d Availability</th><th scope="col">Target</th><th scope="col">1h Burn</th></tr></thead>
                <tbody>
                  {services.value.map(({ service: s }) => (
                    <tr key={s.id}>
                      <td><button type="button" className="link-button" onClick={() => navigate("operations", { tab: "Service health", service: s.id })}>{s.name}</button></td>
                      <td>{s.site}</td>
                      <td><Pill tone={statusTone(s.status)}>{s.status}</Pill></td>
                      <td>{s.availability == null ? "Unknown" : `${s.availability.toFixed(3)}%`}</td>
                      <td>{s.target}%</td>
                      <td>{s.burnHour == null ? "—" : `${s.burnHour.toFixed(1)}×`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {capacity.value && (
        <Panel title="7-day capacity utilization summary">
          <div className="health-grid" aria-label="Capacity summary">
            <div><span>Total assets</span><strong>{capacity.value.summary.totalAssets}</strong></div>
            <div><span>Critical (≥ 90%)</span><strong>{capacity.value.summary.critical}</strong></div>
            <div><span>Watch (≥ 75%)</span><strong>{capacity.value.summary.watch}</strong></div>
            <div><span>No telemetry</span><strong>{capacity.value.summary.noTelemetry}</strong></div>
          </div>
          {capacity.value.items.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">Asset</th><th scope="col">Site</th><th scope="col">Pressure</th><th scope="col">Avg / Max CPU</th><th scope="col">Avg / Max RAM</th><th scope="col">Max Disk</th></tr></thead>
                <tbody>
                  {capacity.value.items.map(item => (
                    <tr key={item.id}>
                      <td><button type="button" className="link-button" onClick={() => navigate("asset", { id: item.id })}>{item.name}</button></td>
                      <td>{item.site}</td>
                      <td><Pill tone={statusTone(item.pressure)}>{item.pressure}</Pill></td>
                      <td>{pct(item.avgCpu)} / {pct(item.maxCpu)}</td>
                      <td>{pct(item.avgRam)} / {pct(item.maxRam)}</td>
                      <td>{pct(item.maxDisk)}</td>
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

export function NocIntegrationsExtraView({ query, navigate, revision, user, title }: ViewProps) {
  const section = query.section || "api";
  const isAdmin = user.role === "Admin";
  const [testingHookId, setTestingHookId] = useState<string | null>(null);
  const [hookNotice, setHookNotice] = useState("");
  const integrations = useRead<Integration[]>(isAdmin && section === "api" ? "/integrations" : null, revision);
  const channels = useRead<NotificationChannel[]>(isAdmin && section === "webhooks" ? "/notifications" : null, revision);
  const health = useRead<PipelineHealth>(isAdmin && section === "webhooks" ? "/operations/health" : null, revision);

  if (!isAdmin) return <State error="Admin access required." />;

  if (section === "rbac") {
    const matrix: [string, string, string, string][] = [
      ["Dashboards, Topology, Capacity & SLA/SLO", "Read + Customize", "Read + Customize", "Read-only"],
      ["Alerts & Incidents (Ack, Assign, Create, Suppress)", "Full", "Full", "Read-only"],
      ["Network & Firewall Logs / Traffic Trace / IP Investigation", "Full", "Full", "Blocked (403)"],
      ["NOC Operational Records (Create & Edit)", "Full", "Create & Edit", "Read-only (non-sensitive)"],
      ["NOC Record Deletion (except own Saved Queries)", "Allowed", "Blocked (403)", "Blocked (403)"],
      ["Approval Requests (Approve / Reject)", "Allowed", "Submit Pending only", "Blocked (403)"],
      ["Active DNS Probes, Workflows & Scheduled Reports", "Run + Manage", "Run + Manage", "Blocked (403)"],
      ["Restore Drills, Integrations, Webhooks & System Settings", "Full Admin", "Read Restore History", "Blocked (403)"],
    ];
    return (
      <div className="stack">
        <div className="page-heading">
          <div>
            <h1>{title || "Roles & Permissions"}</h1>
            <p>Enforced API-boundary role matrix across Admin, Operator, and Viewer accounts.</p>
          </div>
          <div className="actions">
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("settings", { tab: "users" })}>
              Manage Users &amp; Teams
            </Button>
          </div>
        </div>
        <Panel title="KOSMOS RBAC permission matrix">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Capability / API Boundary</th>
                  <th scope="col">Admin</th>
                  <th scope="col">Operator</th>
                  <th scope="col">Viewer</th>
                </tr>
              </thead>
              <tbody>
                {matrix.map(([cap, adm, op, vw]) => (
                  <tr key={cap}>
                    <td><strong>{cap}</strong></td>
                    <td><Pill tone="healthy">{adm}</Pill></td>
                    <td><Pill tone={op.includes("Blocked") ? "high" : "medium"}>{op}</Pill></td>
                    <td><Pill tone={vw.includes("Blocked") ? "high" : undefined}>{vw}</Pill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>
    );
  }

  if (section === "webhooks") {
    return (
      <div className="stack">
        <div className="page-heading">
          <div><h1>{title || "Webhooks"}</h1><p>Signed HMAC-SHA256 outbound webhooks (SSRF-guarded), notification channels, and audit forwarding posture.</p></div>
          <div className="actions">
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("settings", { tab: "notifications" })}>Configure Notification Channels</Button>
          </div>
        </div>
        {hookNotice && <p className="muted" role="status">{hookNotice}</p>}
        <NocRecordsPanel
          domain="webhook-endpoint"
          title="Signed outbound webhook endpoints"
          description="Register external HTTPS endpoints for HMAC-SHA256 signed event delivery (loopback/private/link-local targets are blocked by server SSRF guard)."
          user={user}
          revision={revision}
          statusOptions={["Active", "Paused", "Testing"]}
          referenceLabel="Target URL"
          referencePlaceholder="https://hooks.example.org/kosmos"
          extraFields={[
            { key: "url", label: "Webhook URL", placeholder: "https://hooks.example.org/kosmos" },
            { key: "events", label: "Subscribed Events", placeholder: "incident.created, alert.critical" },
          ]}
          extraAction={item => (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={testingHookId === item.id}
              onClick={async () => {
                setTestingHookId(item.id);
                setHookNotice("");
                try {
                  const res = await request<{ outcome: string; detail: string; signaturePrefix: string }>(`/noc/webhooks/${item.id}/test`, "POST");
                  setHookNotice(`${item.title}: ${res.outcome} · ${res.detail} (${res.signaturePrefix})`);
                } catch (e) {
                  setHookNotice(e instanceof Error ? e.message : "Webhook test failed.");
                } finally {
                  setTestingHookId(null);
                }
              }}
            >
              {testingHookId === item.id ? "Testing…" : "Test delivery"}
            </Button>
          )}
          emptyMessage="No custom outbound webhook endpoints registered yet."
        />
        {health.value && (
          <Panel title="Outbound forwarding posture">
            <Fields entries={[["Notification webhook forwarding", health.value.notificationForwarding ? "Configured" : "Off"], ["Audit HTTPS forwarding", health.value.auditForwarding ? "Configured" : "Off"]]} />
          </Panel>
        )}
        <Panel title="Configured notification channels">
          {!channels.value ? <State error={channels.error} retry={channels.refresh}>Loading channels…</State> : !channels.value.length ? (
            <State>No outbound notification channels configured yet.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">Name</th><th scope="col">Kind</th><th scope="col">Status</th></tr></thead>
                <tbody>
                  {channels.value.map(ch => (
                    <tr key={ch.id}><td>{ch.name}</td><td>{ch.kind}</td><td><Pill tone={ch.enabled ? "healthy" : "medium"}>{ch.enabled ? "Enabled" : "Disabled"}</Pill></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="page-heading">
        <div><h1>{title || "API Management"}</h1><p>Manage ingestion API integrations, active credentials, and supported v1 endpoints.</p></div>
        <div className="actions">
          <Button type="button" size="sm" variant="outline" onClick={() => navigate("integrations")}>Manage Integration Keys</Button>
        </div>
      </div>
      <Panel title="Active v1 API endpoints">
        <Fields
          entries={[
            ["Zabbix / Wazuh / Heartbeat / Metrics", "POST /api/v1/ingest/{zabbix|wazuh|heartbeat|metrics} (X-Ingestion-Key)"],
            ["Traefik & Application Trace", "POST /api/v1/ingest/traefik · POST /api/v1/ingest/application-trace"],
            ["Latency & Packet Loss History", "GET /api/v1/assets/{id}/telemetry (UTC [from, until), max 7d / 500 buckets)"],
            ["Service Dependency Bindings", "GET /api/v1/operations/services/{id}/bindings (Operator/Admin)"],
            ["Restore Drill History", "GET /api/v1/operations/restore-drills (Operator/Admin)"],
            ["NOC Platform Registry & Projections", "/api/v1/noc/{records/{domain}|topology|logs|database-health|capacity|ai-insights}"],
          ]}
        />
      </Panel>
      <Panel title="Registered integration credentials">
        {!integrations.value ? <State error={integrations.error} retry={integrations.refresh}>Loading integrations…</State> : !integrations.value.length ? (
          <State>No API integrations configured yet.</State>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th scope="col">Integration</th><th scope="col">Source</th><th scope="col">Site</th><th scope="col">Credential</th><th scope="col">Last received</th></tr></thead>
              <tbody>
                {integrations.value.map(i => (
                  <tr key={i.id}>
                    <td>{i.name}</td>
                    <td>{i.source}</td>
                    <td>{i.site}</td>
                    <td><Pill tone={i.keyActive ? "healthy" : "high"}>{i.keyActive ? "Active" : "Revoked"}</Pill></td>
                    <td>{date(i.lastReceived)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
