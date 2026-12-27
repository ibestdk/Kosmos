"use client";

import { useState } from "react";
import { Download, FileJson, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, searchString, useRead, type User } from "./api";
import { Country } from "./country";
import { Panel, Pill, State } from "./shared";

type ExecutiveReportData = {
  generatedAt: string;
  days: number;
  site: string | null;
  sites: string[];
  assets: {
    total: number;
    healthy: number;
    problem: number;
    stale: number;
    unknown: number;
    availabilityPct: number | null;
  };
  sla: {
    totalServices: number;
    meeting: number;
    breached: number;
    services: {
      id: string;
      name: string;
      site: string;
      target: number;
      availability: number | null;
      observedMinutes: number;
      posture: string;
    }[];
  };
  alerts: {
    active: number;
    windowTotal: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
    info: number;
  };
  incidents: {
    open: number;
    resolvedInWindow: number;
    avgMttaMinutes: number | null;
    avgMttrMinutes: number | null;
    recent: { id: string; title: string; priority: number; status: string; openedAt: string; closedAt?: string | null }[];
  };
  integrations: {
    total: number;
    active: number;
    stale: number;
  };
  traffic: {
    firewallObservations: number;
    firewallPassed: number;
    firewallBlocked: number;
    haproxyObservations: number;
    haproxyErrors5xx: number;
    traefikObservations: number;
    traefikErrors5xx: number;
  } | null;
  topCountries: { country: string; count: number }[];
};

function formatMinutes(min: number | null): string {
  if (min == null) return "—";
  if (min < 60) return `${min.toFixed(1)}m`;
  return `${(min / 60).toFixed(1)}h`;
}

function downloadBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function NocExecutiveReportPanel({ revision, user }: { revision: number; user: User }) {
  const [days, setDays] = useState("30");
  const [site, setSite] = useState("");

  const report = useRead<ExecutiveReportData>(
    "/noc/reports/executive?" + searchString({ days, site }),
    revision,
  );

  const data = report.value;
  const maxCountry = data?.topCountries?.[0]?.count || 1;

  function exportJson() {
    if (!data) return;
    downloadBlob(
      `kosmos-executive-report-${data.days}d${data.site ? "-" + data.site : ""}.json`,
      JSON.stringify(data, null, 2),
      "application/json",
    );
  }

  function exportCsv() {
    if (!data) return;
    const rows: string[][] = [
      ["Section", "Metric", "Value"],
      ["Report", "GeneratedAt", data.generatedAt],
      ["Report", "WindowDays", String(data.days)],
      ["Report", "Site", data.site ?? "All Sites"],
      ["Assets", "Total", String(data.assets.total)],
      ["Assets", "Healthy", String(data.assets.healthy)],
      ["Assets", "Problem", String(data.assets.problem)],
      ["Assets", "AvailabilityPct", data.assets.availabilityPct == null ? "Unknown" : `${data.assets.availabilityPct}%`],
      ["SLA", "Meeting", String(data.sla.meeting)],
      ["SLA", "Breached", String(data.sla.breached)],
      ["Alerts", "Active", String(data.alerts.active)],
      ["Alerts", "Critical", String(data.alerts.critical)],
      ["Alerts", "High", String(data.alerts.high)],
      ["Incidents", "Open", String(data.incidents.open)],
      ["Incidents", "ResolvedInWindow", String(data.incidents.resolvedInWindow)],
      ["Incidents", "AvgMTTAMinutes", data.incidents.avgMttaMinutes == null ? "" : String(data.incidents.avgMttaMinutes)],
      ["Incidents", "AvgMTTRMinutes", data.incidents.avgMttrMinutes == null ? "" : String(data.incidents.avgMttrMinutes)],
    ];
    if (data.traffic) {
      rows.push(
        ["Traffic", "FirewallObservations", String(data.traffic.firewallObservations)],
        ["Traffic", "FirewallBlocked", String(data.traffic.firewallBlocked)],
        ["Traffic", "HAProxyObservations", String(data.traffic.haproxyObservations)],
        ["Traffic", "HAProxy5xx", String(data.traffic.haproxyErrors5xx)],
        ["Traffic", "TraefikObservations", String(data.traffic.traefikObservations)],
        ["Traffic", "Traefik5xx", String(data.traffic.traefikErrors5xx)],
      );
    }
    const csv = rows.map(r => r.map(v => `"${v.replaceAll('"', '""')}"`).join(",")).join("\n");
    downloadBlob(`kosmos-executive-summary-${data.days}d.csv`, csv, "text/csv;charset=utf-8");
  }

  return (
    <div className="noc-exec-report">
      <Panel
        title="Executive SLA & Incident Briefing"
        action={
          <div className="actions noc-no-print">
            <select aria-label="Executive report window" className="noc-flow-select" value={days} onChange={e => setDays(e.target.value)}>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
            </select>
            {data && data.sites.length > 0 && (
              <select aria-label="Executive report site" className="noc-flow-select" value={site} onChange={e => setSite(e.target.value)}>
                <option value="">All sites</option>
                {data.sites.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            )}
            <Button type="button" size="xs" variant="outline" disabled={!data} onClick={exportCsv}>
              <Download size={12} aria-hidden="true" />
              CSV
            </Button>
            <Button type="button" size="xs" variant="outline" disabled={!data} onClick={exportJson}>
              <FileJson size={12} aria-hidden="true" />
              JSON
            </Button>
            <Button type="button" size="xs" variant="secondary" disabled={!data} onClick={() => window.print()}>
              <Printer size={12} aria-hidden="true" />
              Print / Export PDF
            </Button>
          </div>
        }
      >
        {!data ? (
          <State error={report.error} retry={report.refresh}>Loading executive SLA &amp; incident briefing…</State>
        ) : (
          <div className="stack noc-exec-sheet">
            <div className="noc-exec-print-header">
              <div>
                <strong>KOSMOS NOC Executive SLA &amp; Incident Report</strong>
                <div className="muted">
                  Scope: {data.site || "All sites"} · Window: Last {data.days} days · Prepared for {user.username} ({user.role})
                </div>
              </div>
              <span className="muted">Generated {date(data.generatedAt)}</span>
            </div>

            <div className="health-grid" aria-label="Executive KPIs">
              <div>
                <span>Asset availability</span>
                <strong>{data.assets.availabilityPct == null ? "—" : `${data.assets.availabilityPct.toFixed(2)}%`}</strong>
                <small className="muted">{data.assets.healthy}/{data.assets.total} healthy</small>
              </div>
              <div>
                <span>Services meeting SLA</span>
                <strong>{data.sla.meeting}/{data.sla.totalServices}</strong>
                <small className="muted">{data.sla.breached > 0 ? `${data.sla.breached} breached` : "Zero SLA breaches"}</small>
              </div>
              <div>
                <span>Incident MTTA / MTTR</span>
                <strong>{formatMinutes(data.incidents.avgMttaMinutes)} / {formatMinutes(data.incidents.avgMttrMinutes)}</strong>
                <small className="muted">{data.incidents.open} open · {data.incidents.resolvedInWindow} resolved</small>
              </div>
              <div>
                <span>Active alerts</span>
                <strong>{data.alerts.active}</strong>
                <small className="muted">{data.alerts.critical} crit · {data.alerts.high} high · {data.alerts.windowTotal} total</small>
              </div>
              <div>
                <span>Telemetry feeds</span>
                <strong>{data.integrations.active}/{data.integrations.total}</strong>
                <small className="muted">{data.integrations.stale > 0 ? `${data.integrations.stale} stale` : "All feeds fresh"}</small>
              </div>
            </div>

            {data.traffic && (
              <div className="health-grid" aria-label="Executive ingress traffic summary">
                <div><span>Firewall observations</span><strong>{data.traffic.firewallObservations.toLocaleString()}</strong></div>
                <div><span>Firewall blocked</span><strong>{data.traffic.firewallBlocked.toLocaleString()}</strong></div>
                <div><span>HAProxy requests (5xx)</span><strong>{data.traffic.haproxyObservations.toLocaleString()} ({data.traffic.haproxyErrors5xx})</strong></div>
                <div><span>Traefik requests (5xx)</span><strong>{data.traffic.traefikObservations.toLocaleString()} ({data.traffic.traefikErrors5xx})</strong></div>
              </div>
            )}

            <div className="detail-grid">
              <div>
                <h3 style={{ margin: "0 0 0.5rem", fontSize: "0.86rem" }}>Service SLA Compliance</h3>
                {data.sla.services.length === 0 ? (
                  <p className="muted">No monitored services in this scope.</p>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr><th>Service</th><th>Site</th><th>Availability</th><th>Target</th><th>Posture</th></tr>
                      </thead>
                      <tbody>
                        {data.sla.services.slice(0, 10).map(s => (
                          <tr key={s.id}>
                            <td>{s.name}</td>
                            <td>{s.site}</td>
                            <td>{s.availability == null ? "—" : `${s.availability.toFixed(3)}%`}</td>
                            <td>{s.target}%</td>
                            <td>
                              <Pill tone={s.posture === "Breached" ? "high" : s.posture === "Meeting SLA" ? "healthy" : undefined}>
                                {s.posture}
                              </Pill>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div>
                <h3 style={{ margin: "0 0 0.5rem", fontSize: "0.86rem" }}>Top Geo-Origin Countries</h3>
                {data.topCountries.length === 0 ? (
                  <p className="muted">No geo-located connection origins in this window.</p>
                ) : (
                  <ul className="connection-country-list">
                    {data.topCountries.map(row => (
                      <li key={row.country} className="noc-exec-country-row">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                          <Country code={row.country} />
                          <strong>{row.count.toLocaleString()}</strong>
                        </div>
                        <span className="connection-country-track" aria-hidden="true">
                          <span className="connection-country-bar" style={{ width: `${(row.count / maxCountry) * 100}%` }} />
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
