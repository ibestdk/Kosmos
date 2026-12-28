"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, request, searchString, useRead } from "./api";
import { ActionForm, Field, Panel, Pill, State, field } from "./shared";
import type { ViewProps } from "./views";
import { NocRecordsPanel, statusTone, type NocRecordItem } from "./noc-records-panel";
import { NocSwitchPortMatrix } from "./noc-switch-matrix";
import { NocConfigDiffPanel } from "./noc-config-diff";
import { NocMarkdown } from "./noc-markdown";

type RestoreDrill = { id: number; verifiedAt: string; outcome: string; notes?: string | null; actor: string };
type Health = { issues: { key: string; kind: string; message: string; since?: string }[]; lastRestore?: string; auditForwarding: boolean; notificationForwarding: boolean; autoTriage: boolean };
type UnifiedLogResponse = {
  source: string;
  hours?: number;
  level?: string | null;
  total: number;
  buckets?: { at: string; count: number }[];
  items: { id: string; source: string; at: string; level: string; origin: string; message: string; requestId?: string | null }[];
};
type ActiveMaintenanceResponse = { checkedAt: string; count: number; items: NocRecordItem[] };
type WorkersStatusResponse = {
  enabled: boolean;
  lastCycleAt?: string | null;
  lastDnsSweepAt?: string | null;
  lastReportSweepAt?: string | null;
  lastExpirySweepAt?: string | null;
  dnsCheckedLastCycle: number;
  reportsGeneratedLastCycle: number;
  expiryNoticesLastCycle: number;
  lastError?: string | null;
  activeDnsProbes: number;
  activeScheduledReports: number;
  expiringContracts: number;
};
type Job = { id: string; integrationId: string; externalEventId: string; eventType: string; state: string; receivedAt: string; attempts: number; error?: string };
type NetworkRule = { id: string; name: string; kind: string; enabled: boolean; severity: number; windowMinutes: number; threshold: number };

export function NocBackupView({ query, revision, user, title }: ViewProps) {
  const section = query.section || "overview";
  const canOperate = user.role !== "Viewer";
  const isAdmin = user.role === "Admin";

  const drills = useRead<RestoreDrill[]>(canOperate ? "/operations/restore-drills" : null, revision);
  const health = useRead<Health>(canOperate ? "/operations/health" : null, revision);

  if (!canOperate) {
    return <State error="Operator access required for Backup & Recovery workflows." />;
  }

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || "Backup & Recovery"}</h1>
          <p>Track backup jobs, replication posture, disaster recovery plans, and verified PostgreSQL restore drills.</p>
        </div>
        <div className="actions">
          <Button type="button" size="sm" variant="ghost" onClick={() => { drills.refresh(); health.refresh(); }}>
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      <div className="health-grid" aria-label="Backup summary">
        <div><span>Verified restore drills</span><strong>{drills.value?.length ?? 0}</strong></div>
        <div><span>Last verified restore</span><strong>{health.value?.lastRestore ? date(health.value.lastRestore) : "None"}</strong></div>
        <div><span>Pipeline issues</span><strong>{health.value?.issues.length ?? 0}</strong></div>
      </div>

      {(section === "overview" || section === "history") && (
        <NocConfigDiffPanel user={user} revision={revision} />
      )}

      {(section === "overview" || section === "restore" || section === "history") && (
        <div className="detail-grid">
          <Panel title="Verified restore drill history (latest 50)">
            {!drills.value ? (
              <State error={drills.error} retry={drills.refresh}>Loading restore drill history…</State>
            ) : !drills.value.length ? (
              <State>No restore drills recorded yet. Run scripts/verify-restore.mjs and record its evidence reference.</State>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Verified at</th>
                      <th scope="col">Outcome</th>
                      <th scope="col">Evidence reference</th>
                      <th scope="col">Actor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drills.value.map(d => (
                      <tr key={d.id}>
                        <td>{date(d.verifiedAt)}</td>
                        <td><Pill tone="healthy">{d.outcome}</Pill></td>
                        <td>{d.notes || "—"}</td>
                        <td>{d.actor}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {isAdmin && (
            <Panel title="Record verified restore drill">
              <p className="description">Record ticket or verification evidence after completing an isolated PostgreSQL restore drill.</p>
              <ActionForm
                submit="Record verified restore"
                onSaved={() => { drills.refresh(); health.refresh(); }}
                onSubmit={f => request("/operations/restore-drills", "POST", { reference: field(f, "reference") })}
              >
                <Field label="Verification evidence reference" name="reference" required />
              </ActionForm>
            </Panel>
          )}
        </div>
      )}

      {(section === "overview" || section === "jobs") && (
        <NocRecordsPanel
          domain="backup-job"
          title="Backup jobs & schedules"
          description="Register database, Proxmox, and configuration backup schedules, retention targets, and latest status."
          user={user}
          revision={revision}
          statusOptions={["Healthy", "Scheduled", "Warning", "Failed", "Paused"]}
          referenceLabel="Schedule / Retention"
          referencePlaceholder="e.g. Daily 02:00 UTC · 30d"
          extraFields={[
            { key: "schedule", label: "Cron / Schedule", placeholder: "0 2 * * *" },
            { key: "retentionDays", label: "Retention (days)", placeholder: "30", type: "number" },
          ]}
          emptyMessage="No backup jobs registered yet."
        />
      )}

      {section === "replication" && (
        <NocRecordsPanel
          domain="replication"
          title="Replication status & targets"
          description="Track off-site replication targets, RPO lag thresholds, and synchronization state."
          user={user}
          revision={revision}
          statusOptions={["Synced", "Lagging", "Degraded", "Paused"]}
          referenceLabel="Target / RPO"
          referencePlaceholder="e.g. DR-Site-B · RPO 15m"
          emptyMessage="No replication targets registered yet."
        />
      )}

      {section === "dr" && (
        <NocRecordsPanel
          domain="dr-plan"
          title="Disaster recovery plans & RTO/RPO targets"
          description="Maintain authoritative failover procedures, RTO/RPO objectives, and recovery verification links."
          user={user}
          revision={revision}
          statusOptions={["Active", "Review Due", "Tested", "Draft"]}
          referenceLabel="RTO / RPO"
          referencePlaceholder="e.g. RTO 30m / RPO 15m"
          emptyMessage="No disaster recovery plans registered yet."
        />
      )}
    </div>
  );
}

export function NocLogsView({ query, navigate, revision, user, title }: ViewProps) {
  const section = query.section || "explorer";
  const canOperate = user.role !== "Viewer";
  const defaultSource = section === "application" ? "application" : section === "system" ? "system" : "all";
  const [source, setSource] = useState(query.source || defaultSource);
  const [level, setLevel] = useState(query.level || "");
  const [hours, setHours] = useState(query.hours || "24");
  const [q, setQ] = useState(query.q || "");
  const [liveTail, setLiveTail] = useState(false);
  const [tailTick, setTailTick] = useState(0);
  const [saveNotice, setSaveNotice] = useState("");

  useEffect(() => {
    if (!liveTail || section === "saved") return;
    const timer = window.setInterval(() => setTailTick(t => t + 1), 5000);
    return () => window.clearInterval(timer);
  }, [liveTail, section]);

  const logsPath = canOperate && section !== "saved"
    ? "/noc/logs?" + searchString({ source, level, hours, q: q.trim(), limit: "150" })
    : null;
  const logs = useRead<UnifiedLogResponse>(logsPath, revision + tailTick);

  if (!canOperate) {
    return <State error="Operator access required for NOC logs." />;
  }

  async function saveCurrentQuery() {
    setSaveNotice("");
    const label = q.trim() ? `${source}${level ? ` [${level}]` : ""}: ${q.trim()}` : `${source}${level ? ` [${level}]` : ""} (${hours}h)`;
    await request("/noc/records/saved-query", "POST", {
      title: label,
      site: "",
      status: "Active",
      reference: searchString({ source, level, hours, q: q.trim() }),
      summary: `Source=${source}${level ? ` · Level=${level}` : ""} · Window=${hours}h${q.trim() ? ` · Filter=${q.trim()}` : ""}`,
    });
    setSaveNotice("Saved query to Saved Queries.");
  }

  if (section === "saved") {
    return (
      <div className="stack">
        <div className="page-heading">
          <div>
            <h1>{title || "Saved Queries"}</h1>
            <p>Reusable operator log search filters persisted in PostgreSQL. Click Run to execute directly in Log Explorer.</p>
          </div>
        </div>
        <NocRecordsPanel
          domain="saved-query"
          title="Saved log queries"
          description="Save frequently used System, Application, Traffic, or Firewall log filters and run them in one click."
          user={user}
          revision={revision}
          statusOptions={["Active", "Archived"]}
          referenceLabel="Query string"
          referencePlaceholder="e.g. source=application&level=Error&q=500"
          emptyMessage="No saved queries yet."
          extraAction={item => (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                const params = new URLSearchParams(item.reference || "");
                navigate("noc-logs", {
                  section: "explorer",
                  source: params.get("source") || "all",
                  level: params.get("level") || "",
                  hours: params.get("hours") || "24",
                  q: params.get("q") || "",
                });
              }}
            >
              Run in Explorer
            </Button>
          )}
        />
      </div>
    );
  }

  const buckets = logs.value?.buckets ?? [];
  const maxBucket = Math.max(1, ...buckets.map(b => b.count));

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || (section === "explorer" ? "Log Explorer" : section === "application" ? "Application Logs" : "System Logs")}</h1>
          <p>Unified multi-source log search across application traces, Traefik traffic, OPNsense firewall, and operational records.</p>
        </div>
        <div className="actions">
          <Button type="button" size="sm" variant={liveTail ? "secondary" : "outline"} onClick={() => setLiveTail(v => !v)}>
            {liveTail ? "Live tail: ON (5s)" : "Live tail"}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => void saveCurrentQuery()}>
            Save query
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={logs.refresh}>
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {saveNotice && <p className="muted" role="status">{saveNotice}</p>}

      <Panel title="Log filters">
        <div className="filters">
          <label className="field">
            <span>Source</span>
            <select aria-label="Log source" value={source} onChange={e => setSource(e.target.value)}>
              <option value="all">All sources</option>
              <option value="system">System operations</option>
              <option value="application">Application traces</option>
              <option value="traffic">Traefik traffic</option>
              <option value="firewall">OPNsense firewall</option>
            </select>
          </label>
          <label className="field">
            <span>Level</span>
            <select aria-label="Log level" value={level} onChange={e => setLevel(e.target.value)}>
              <option value="">All levels</option>
              <option value="Error">Error</option>
              <option value="Warning">Warning</option>
              <option value="Info">Info</option>
            </select>
          </label>
          <label className="field">
            <span>Window</span>
            <select aria-label="Log time window" value={hours} onChange={e => setHours(e.target.value)}>
              <option value="1">Last 1 hour</option>
              <option value="6">Last 6 hours</option>
              <option value="24">Last 24 hours</option>
              <option value="72">Last 3 days</option>
              <option value="168">Last 7 days</option>
            </select>
          </label>
          <label className="field">
            <span>Search</span>
            <Input
              type="search"
              aria-label="Search logs"
              value={q}
              maxLength={200}
              placeholder="Request ID, IP, service, or message…"
              onChange={e => setQ(e.target.value)}
            />
          </label>
        </div>
      </Panel>

      {buckets.length > 0 && (
        <Panel title="Log volume histogram">
          <div className="noc-log-histogram" aria-label="Log volume over time">
            {buckets.map((b, idx) => (
              <div
                key={idx}
                className="noc-log-bar"
                title={`${date(b.at)} · ${b.count} events`}
                style={{ height: `${Math.max(6, (b.count / maxBucket) * 100)}%` }}
              />
            ))}
          </div>
        </Panel>
      )}

      <Panel title={`Log entries (${logs.value?.total ?? 0})`}>
        {!logs.value ? (
          <State error={logs.error} retry={logs.refresh}>Loading logs…</State>
        ) : !logs.value.items.length ? (
          <State>No log entries match the selected filters.</State>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Source</th>
                  <th scope="col">Level</th>
                  <th scope="col">Origin (click to filter)</th>
                  <th scope="col">Message</th>
                </tr>
              </thead>
              <tbody>
                {logs.value.items.map(row => (
                  <tr key={row.id}>
                    <td>{date(row.at)}</td>
                    <td><Pill>{row.source}</Pill></td>
                    <td><Pill tone={row.level === "Error" ? "high" : row.level === "Warning" ? "medium" : undefined}>{row.level}</Pill></td>
                    <td>
                      <button type="button" className="link-button" title="Filter logs by this origin" onClick={() => setQ(row.origin.split(" ")[0])}>
                        {row.origin}
                      </button>
                    </td>
                    <td>
                      <div>{row.message}</div>
                      {row.requestId && (
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => navigate("traffic-trace", { q: row.requestId! })}
                        >
                          Trace {row.requestId}
                        </button>
                      )}
                    </td>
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

export function NocAssetLifecycleView({ query, revision, user, title }: ViewProps) {
  const section = query.section || "rack";
  const rackRecords = useRead<NocRecordItem[]>(section === "rack" ? "/noc/records/rack" : null, revision);
  const rackInterfaces = useRead<NocRecordItem[]>(section === "rack" ? "/noc/records/net-interface" : null, revision);
  const [selectedRackDevice, setSelectedRackDevice] = useState<string | null>(null);

  if (section === "rack") {
    const groupedRacks = [...(rackRecords.value ?? []).reduce((map, item) => {
      const code = typeof item.metadata?.rackCode === "string" && item.metadata.rackCode.trim()
        ? item.metadata.rackCode.trim()
        : (item.reference?.split("·")[0]?.trim() || item.site || "Default Rack");
      const list = map.get(code) ?? [];
      list.push(item);
      map.set(code, list);
      return map;
    }, new Map<string, NocRecordItem[]>()).entries()].sort((a, b) => a[0].localeCompare(b[0]));

    return (
      <div className="stack">
        <div className="page-heading"><div><h1>{title || "Rack Management"}</h1><p>Visual 42U rack elevation diagram, power load totals, and U-slot placement registry by site.</p></div></div>
        {groupedRacks.length > 0 && (
          <Panel title={`Visual 42U rack elevation (${groupedRacks.length} cabinet${groupedRacks.length > 1 ? "s" : ""})`}>
            <div className="noc-rack-grid">
              {groupedRacks.map(([rackCode, items]) => {
                const totalWatts = items.reduce((sum, x) => sum + (Number(x.metadata?.powerWatts) || 0), 0);
                const usedU = items.reduce((sum, x) => sum + Math.max(1, Number(x.metadata?.uHeight) || 1), 0);
                const sorted = [...items].sort((a, b) => (Number(b.metadata?.uStart) || 0) - (Number(a.metadata?.uStart) || 0));
                return (
                  <div key={rackCode} className="noc-rack-cabinet">
                    <div className="noc-rack-head">
                      <strong>{rackCode}</strong>
                      <span className="muted">{usedU}/42U · {totalWatts > 0 ? `${totalWatts}W` : "Power N/A"}</span>
                    </div>
                    <div className="noc-rack-slots">
                      {sorted.map(item => {
                        const uStart = Number(item.metadata?.uStart) || 0;
                        const uHeight = Math.max(1, Number(item.metadata?.uHeight) || 1);
                        const uLabel = uStart > 0 ? `U${uStart}${uHeight > 1 ? `–U${uStart + uHeight - 1}` : ""}` : (item.reference || "Slot");
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={`noc-rack-slot noc-rack-slot-btn${selectedRackDevice === item.title ? " is-selected" : ""}`}
                            data-tone={statusTone(item.status) || "neutral"}
                            onClick={() => setSelectedRackDevice(cur => (cur === item.title ? null : item.title))}
                          >
                            <span className="noc-rack-u">{uLabel}</span>
                            <strong>{item.title}</strong>
                            <Pill tone={statusTone(item.status)}>{item.status}</Pill>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </Panel>
        )}
        {selectedRackDevice && (
          <NocSwitchPortMatrix
            records={rackInterfaces.value ?? []}
            focusedDevice={selectedRackDevice}
            title={`Rack Device Port Matrix · ${selectedRackDevice}`}
          />
        )}
        <NocRecordsPanel domain="rack" title="Rack & U-slot inventory" description="Authoritative rack layout registry persisted in PostgreSQL." user={user} revision={revision} statusOptions={["Active", "Near Full", "Maintenance", "Decommissioned"]} referenceLabel="Rack / U-Position" referencePlaceholder="e.g. DC1-R04 · U18-U20" extraFields={[{ key: "rackCode", label: "Rack Code", placeholder: "DC1-R04" }, { key: "uStart", label: "Start U (1-42)", placeholder: "18", type: "number" }, { key: "uHeight", label: "Height (U)", placeholder: "2", type: "number" }, { key: "powerWatts", label: "Power (W)", placeholder: "450", type: "number" }]} emptyMessage="No rack allocations registered yet." />
      </div>
    );
  }
  if (section === "warranty") {
    return (
      <div className="stack">
        <div className="page-heading"><div><h1>{title || "Warranty & Lifecycle"}</h1><p>Monitor hardware support contracts, EOL dates, and renewal deadlines across sites.</p></div></div>
        <NocRecordsPanel domain="warranty" title="Hardware warranty & EOL tracker" description="Track support contract expirations with automated 30-day and expired indicators." user={user} revision={revision} statusOptions={["Active", "Renewal Planned", "Expired", "Decommissioned"]} referenceLabel="Vendor / Contract #" referencePlaceholder="e.g. Dell ProSupport · SN-9942" showExpiry emptyMessage="No warranty or lifecycle contracts registered yet." />
      </div>
    );
  }
  return (
    <div className="stack">
      <div className="page-heading"><div><h1>{title || "Software Licenses"}</h1><p>Track commercial software entitlements, seat counts, and renewal dates.</p></div></div>
      <NocRecordsPanel domain="license" title="Software license inventory" description="Maintain software license quantities, owners, and expiration dates." user={user} revision={revision} statusOptions={["Active", "Renewal Due", "Expired", "Archived"]} referenceLabel="Product / Seats" referencePlaceholder="e.g. Proxmox Enterprise · 12 sockets" showExpiry extraFields={[{ key: "purchasedSeats", label: "Purchased Seats", placeholder: "12", type: "number" }, { key: "usedSeats", label: "Used Seats", placeholder: "10", type: "number" }]} emptyMessage="No software licenses registered yet." />
    </div>
  );
}

export function NocOperationsGovernanceView({ query, navigate, revision, user, title }: ViewProps) {
  const section = query.section || "maintenance";
  const canOperate = user.role !== "Viewer";
  const isAdmin = user.role === "Admin";
  const opLogs = useRead<UnifiedLogResponse>(section === "records" && canOperate ? "/noc/logs?source=system&limit=100" : null, revision);
  const activeMw = useRead<ActiveMaintenanceResponse>(section === "maintenance" ? "/noc/maintenance/active" : null, revision);
  const workerStatus = useRead<WorkersStatusResponse>(section === "scheduled" && canOperate ? "/noc/workers/status" : null, revision);

  if (section === "records") {
    if (!canOperate) return <State error="Operator access required for Operation Records." />;
    return (
      <div className="stack">
        <div className="page-heading">
          <div>
            <h1>{title || "Operation Records"}</h1>
            <p>Live operational activity trail covering shift actions, NOC record changes, approvals, and workflow updates.</p>
          </div>
          <div className="actions">
            {isAdmin && (
              <Button type="button" size="sm" variant="outline" onClick={() => navigate("settings", { tab: "audit" })}>
                Full Admin Audit Logs
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={opLogs.refresh}>
              <RefreshCw size={14} aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </div>
        <Panel title={`Operational activity records (${opLogs.value?.total ?? 0})`}>
          {!opLogs.value ? (
            <State error={opLogs.error} retry={opLogs.refresh}>Loading operation records…</State>
          ) : !opLogs.value.items.length ? (
            <State>No operational records logged yet.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">Time</th><th scope="col">Actor / Origin</th><th scope="col">Action</th></tr></thead>
                <tbody>
                  {opLogs.value.items.map(row => (
                    <tr key={row.id}>
                      <td>{date(row.at)}</td>
                      <td>{row.origin}</td>
                      <td>{row.message}</td>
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

  if (section === "maintenance") {
    return (
      <div className="stack">
        <div className="page-heading">
          <div>
            <h1>{title || "Maintenance Calendar"}</h1>
            <p>Schedule planned maintenance windows. Active windows automatically suppress matching incoming alerts and mute paging.</p>
          </div>
          <div className="actions">
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("alerts", { team: "Suppressed" })}>
              Suppressed Alerts
            </Button>
          </div>
        </div>
        {activeMw.value && activeMw.value.count > 0 && (
          <Panel title={`Active alert suppression (${activeMw.value.count} window${activeMw.value.count > 1 ? "s" : ""})`}>
            <div className="stack">
              {activeMw.value.items.map(mw => (
                <div key={mw.id} className="noc-mw-banner">
                  <Pill tone="medium">{mw.status}</Pill>
                  <strong>{mw.title}</strong>
                  <span className="muted">{mw.site || "All sites"} · {mw.effectiveAt ? date(mw.effectiveAt) : "Now"} → {mw.expiresAt ? date(mw.expiresAt) : "Until completed"}</span>
                </div>
              ))}
            </div>
          </Panel>
        )}
        <NocRecordsPanel
          domain="maintenance"
          title="Planned maintenance windows"
          description="Set Status to In Progress (or Scheduled with start/end UTC window) to auto-suppress matching site/asset alerts."
          user={user}
          revision={revision}
          statusOptions={["Scheduled", "In Progress", "Completed", "Cancelled"]}
          referenceLabel="Ticket / Impact"
          referencePlaceholder="e.g. CHG-2041 · Core switch firmware"
          showDates
          extraFields={[
            { key: "assetName", label: "Specific Asset (optional)", placeholder: "Leave empty for whole site" },
            { key: "impact", label: "Impact Scope", placeholder: "Site-wide / Asset-only" },
          ]}
          emptyMessage="No maintenance windows scheduled yet."
        />
      </div>
    );
  }
  if (section === "change") {
    return (
      <div className="stack">
        <div className="page-heading"><div><h1>{title || "Change Management"}</h1><p>Record production change requests, rollback plans, and post-change verification.</p></div></div>
        <NocRecordsPanel domain="change" title="Change requests" description="Track infrastructure and network changes with explicit owners and audit logs." user={user} revision={revision} statusOptions={["Draft", "Pending", "Approved", "Completed", "Rolled Back"]} referenceLabel="Change ID / Ticket" referencePlaceholder="e.g. CHG-2042" showDates extraFields={[{ key: "riskLevel", label: "Risk Level", placeholder: "Low / Medium / High" }, { key: "rollbackPlan", label: "Rollback Plan", placeholder: "Revert config snapshot" }]} emptyMessage="No change requests logged yet." />
      </div>
    );
  }
  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || "Scheduled Tasks"}</h1>
          <p>Live 24/7 NOC background automation workers (auto DNS probes, scheduled reports, warranty/license expiry) and recurring task registry.</p>
        </div>
        {canOperate && (
          <div className="actions">
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("noc-automation", { section: "history" })}>
              Execution History
            </Button>
          </div>
        )}
      </div>
      {canOperate && workerStatus.value && (
        <Panel title="24/7 Background Automation Workers">
          <div className="health-grid" aria-label="Background worker status">
            <div>
              <span>Worker Status</span>
              <strong>{workerStatus.value.enabled ? "Running" : "Disabled"}</strong>
              <small>{workerStatus.value.lastCycleAt ? `Last tick ${date(workerStatus.value.lastCycleAt)}` : "Warming up"}</small>
            </div>
            <div>
              <span>Auto DNS Probes (5m)</span>
              <strong>{workerStatus.value.activeDnsProbes} active</strong>
              <small>{workerStatus.value.lastDnsSweepAt ? `Checked ${workerStatus.value.dnsCheckedLastCycle} · ${date(workerStatus.value.lastDnsSweepAt)}` : "Pending first sweep"}</small>
            </div>
            <div>
              <span>Auto Reports (hourly)</span>
              <strong>{workerStatus.value.activeScheduledReports} active</strong>
              <small>{workerStatus.value.lastReportSweepAt ? `Ran ${workerStatus.value.reportsGeneratedLastCycle} · ${date(workerStatus.value.lastReportSweepAt)}` : "Pending first sweep"}</small>
            </div>
            <div>
              <span>Expiry Notifier (12h)</span>
              <strong>{workerStatus.value.expiringContracts} due ≤30d</strong>
              <small>{workerStatus.value.lastExpirySweepAt ? `Notified ${workerStatus.value.expiryNoticesLastCycle} · ${date(workerStatus.value.lastExpirySweepAt)}` : "Pending first sweep"}</small>
            </div>
          </div>
          {workerStatus.value.lastError && <p className="error" role="alert">Last worker error: {workerStatus.value.lastError}</p>}
        </Panel>
      )}
      <NocRecordsPanel domain="scheduled-task" title="Recurring operational tasks" description="Catalog scheduled NOC operational routines and cadences." user={user} revision={revision} statusOptions={["Active", "Paused", "Completed"]} referenceLabel="Cadence / Cron" referencePlaceholder="e.g. Weekly Monday 03:00 UTC" emptyMessage="No scheduled tasks registered yet." />
    </div>
  );
}

export function NocAutomationView({ query, navigate, revision, user, title }: ViewProps) {
  const section = query.section || "workflows";
  const canOperate = user.role !== "Viewer";
  const isAdmin = user.role === "Admin";
  const [runningId, setRunningId] = useState<string | null>(null);
  const [runNotice, setRunNotice] = useState("");
  const [runRev, setRunRev] = useState(0);
  const jobs = useRead<Job[]>(section === "history" && isAdmin ? "/jobs" : null, revision + runRev);
  const wfRuns = useRead<NocRecordItem[]>(section === "history" && canOperate ? "/noc/records/workflow-run" : null, revision + runRev);
  const rules = useRead<NetworkRule[]>(section === "remediation" && isAdmin ? "/operations/network-rules" : null, revision);

  if (!canOperate) return <State error="Operator access required for Automation workflows." />;

  if (section === "history") {
    return (
      <div className="stack">
        <div className="page-heading">
          <div><h1>{title || "Execution History"}</h1><p>Live NOC workflow, scheduled report, webhook test, and ingestion delivery execution logs.</p></div>
          <div className="actions">
            <Button type="button" size="sm" variant="ghost" onClick={() => { wfRuns.refresh(); jobs.refresh(); }}><RefreshCw size={14} aria-hidden="true" /> Refresh</Button>
          </div>
        </div>
        <Panel title={`NOC workflow, report & webhook executions (${wfRuns.value?.length ?? 0})`}>
          {!wfRuns.value ? <State error={wfRuns.error} retry={wfRuns.refresh}>Loading workflow runs…</State> : !wfRuns.value.length ? (
            <State>No workflow, scheduled report, or webhook executions recorded yet.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">Execution</th><th scope="col">Action</th><th scope="col">Status</th><th scope="col">Duration</th><th scope="col">Output</th><th scope="col">Ran at</th></tr></thead>
                <tbody>
                  {wfRuns.value.slice(0, 50).map(r => (
                    <tr key={r.id}>
                      <td><strong>{r.title}</strong><div className="muted">{r.owner || r.createdBy}</div></td>
                      <td>{String(r.metadata?.actionType || "workflow")}</td>
                      <td><Pill tone={statusTone(r.status)}>{r.status}</Pill></td>
                      <td>{r.metadata?.durationMs != null ? `${String(r.metadata.durationMs)} ms` : "—"}</td>
                      <td>{r.summary || "—"}</td>
                      <td>{date(r.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        {isAdmin && (
          <Panel title="Ingestion delivery jobs">
            {!jobs.value ? <State error={jobs.error} retry={jobs.refresh}>Loading delivery jobs…</State> : !jobs.value.length ? (
              <State>No delivery job executions recorded yet.</State>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th scope="col">Event ID</th><th scope="col">Type</th><th scope="col">State</th><th scope="col">Attempts</th><th scope="col">Received</th><th scope="col">Action</th></tr></thead>
                  <tbody>
                    {jobs.value.slice(0, 50).map(j => (
                      <tr key={j.id}>
                        <td>{j.externalEventId}</td>
                        <td>{j.eventType}</td>
                        <td><Pill tone={statusTone(j.state)}>{j.state}</Pill></td>
                        <td>{j.attempts}</td>
                        <td>{date(j.receivedAt)}</td>
                        <td>
                          {j.state === "Failed" && (
                            <Button type="button" size="xs" variant="outline" onClick={() => void request(`/jobs/${j.id}/retry`, "POST").then(jobs.refresh)}>
                              Retry
                            </Button>
                          )}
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

  if (section === "approvals") {
    return (
      <div className="stack">
        <div className="page-heading"><div><h1>{title || "Approval Requests"}</h1><p>Governance queue for high-impact operational changes and remediation approvals (Admin approval enforced at the API boundary).</p></div></div>
        <NocRecordsPanel domain="approval" title="Operational approval queue" description="Operators submit requests in Pending state; Admins approve or reject with immutable audit logging." user={user} revision={revision} statusOptions={["Pending", "Approved", "Rejected"]} referenceLabel="Target / Scope" referencePlaceholder="e.g. Failover BGP peer at HQ" approvalMode emptyMessage="No approval requests in queue." />
      </div>
    );
  }

  if (section === "remediation") {
    return (
      <div className="stack">
        <div className="page-heading">
          <div><h1>{title || "Auto Remediation"}</h1><p>Governed remediation policies paired with live network alert rules and mandatory approval guardrails.</p></div>
          {isAdmin && (
            <div className="actions">
              <Button type="button" size="sm" variant="outline" onClick={() => navigate("settings", { tab: "network-rules" })}>Manage Network Rules</Button>
            </div>
          )}
        </div>
        {isAdmin && rules.value && (
          <Panel title="Active network alert triggers">
            {!rules.value.length ? <State>No network rules configured yet.</State> : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th scope="col">Rule</th><th scope="col">Kind</th><th scope="col">Window</th><th scope="col">Status</th></tr></thead>
                  <tbody>
                    {rules.value.map(r => (
                      <tr key={r.id}><td>{r.name}</td><td>{r.kind}</td><td>{r.windowMinutes}m</td><td><Pill tone={r.enabled ? "healthy" : "medium"}>{r.enabled ? "Enabled" : "Disabled"}</Pill></td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}
        <NocRecordsPanel domain="workflow" categoryTag="remediation" title="Governed remediation playbooks" description="Register approved remediation triggers with explicit manual approval requirements." user={user} revision={revision} statusOptions={["Approval Required", "Dry Run", "Paused"]} referenceLabel="Trigger / Playbook" referencePlaceholder="e.g. HAProxy 5xx -> n8n diagnostics" emptyMessage="No remediation playbooks registered yet." />
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="page-heading">
        <div><h1>{title || "Workflows"}</h1><p>Catalog and run safe bounded NOC automation workflows (diagnostic snapshots, DNS verification sweeps, executive digests).</p></div>
        <div className="actions">
          <Button type="button" size="sm" variant="outline" onClick={() => navigate("noc-automation", { section: "history" })}>Execution History</Button>
        </div>
      </div>
      {runNotice && <p className="muted" role="status">{runNotice}</p>}
      <NocRecordsPanel
        domain="workflow"
        categoryTag="workflow"
        title="Automation workflow catalog"
        description="Register safe workflows (actionType: diagnostic-snapshot | check-all-dns | generate-digest) and trigger runs with immutable execution logs."
        user={user}
        revision={revision + runRev}
        statusOptions={["Active", "Testing", "Paused"]}
        referenceLabel="Engine / Endpoint"
        referencePlaceholder="e.g. kosmos-builtin · diagnostic-snapshot"
        extraFields={[
          { key: "actionType", label: "Action Type", placeholder: "diagnostic-snapshot | check-all-dns | generate-digest" },
          { key: "trigger", label: "Trigger", placeholder: "Manual / Schedule / Alert" },
        ]}
        extraAction={item => (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={runningId === item.id}
            onClick={async () => {
              setRunningId(item.id);
              setRunNotice("");
              try {
                const res = await request<{ outputSummary: string; durationMs: number }>(`/noc/workflows/${item.id}/run`, "POST");
                setRunNotice(`${item.title} completed (${res.durationMs}ms): ${res.outputSummary}`);
                setRunRev(x => x + 1);
              } catch (e) {
                setRunNotice(e instanceof Error ? e.message : "Workflow run failed.");
              } finally {
                setRunningId(null);
              }
            }}
          >
            {runningId === item.id ? "Running…" : "Run now"}
          </Button>
        )}
        emptyMessage="No automation workflows registered yet."
      />
    </div>
  );
}

export function NocKnowledgeView({ query, revision, user, title }: ViewProps) {
  const section = query.section || "sop";
  const [previewItem, setPreviewItem] = useState<NocRecordItem | null>(null);
  const meta = {
    sop: { heading: "SOP", desc: "Standard Operating Procedures for recurring NOC shift and escalation tasks.", ref: "SOP ID", placeholder: "e.g. SOP-NOC-001" },
    troubleshooting: { heading: "Troubleshooting Guides", desc: "Diagnostic playbooks for network latency, BGP, HAProxy, and service degradation.", ref: "Symptom / Domain", placeholder: "e.g. ICMP Packet Loss / OPNsense" },
    known: { heading: "Known Issues", desc: "Documented platform/vendor quirks, active workarounds, and upstream tracking references.", ref: "Tracking ID", placeholder: "e.g. KI-2026-04 · Vendor firmware" },
  }[section] ?? { heading: "Knowledge Base", desc: "Operational documentation.", ref: "Document ID", placeholder: "e.g. DOC-001" };

  return (
    <div className="stack">
      <div className="page-heading"><div><h1>{title || meta.heading}</h1><p>{meta.desc}</p></div></div>
      {previewItem && (
        <Panel
          title={`Article preview · ${previewItem.title}`}
          action={<Button type="button" size="xs" variant="ghost" onClick={() => setPreviewItem(null)}>Close preview</Button>}
        >
          <NocMarkdown text={previewItem.summary || "No markdown body provided."} />
        </Panel>
      )}
      <NocRecordsPanel
        domain="knowledge"
        categoryTag={section}
        title={meta.heading}
        description="PostgreSQL-backed operational knowledge base supporting Markdown procedures, code copy buttons, and checklists."
        user={user}
        revision={revision}
        statusOptions={["Published", "Draft", "Review Due", "Archived"]}
        referenceLabel={meta.ref}
        referencePlaceholder={meta.placeholder}
        extraFields={section === "known" ? [
          { key: "workaround", label: "Workaround", placeholder: "Temporary mitigation steps" },
          { key: "upstreamTicket", label: "Upstream Ticket", placeholder: "e.g. VENDOR-4412" },
        ] : [
          { key: "lastVerified", label: "Last Verified", placeholder: "YYYY-MM-DD" },
        ]}
        extraAction={item => (
          <Button type="button" size="xs" variant="outline" onClick={() => setPreviewItem(item)}>
            Read
          </Button>
        )}
        emptyMessage={`No ${meta.heading.toLowerCase()} articles published yet.`}
      />
    </div>
  );
}
