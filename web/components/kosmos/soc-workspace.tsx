"use client";

import {
  Activity,
  AlertTriangle,
  FileCheck2,
  Flame,
  Globe2,
  Radar,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, searchString, useRead } from "./api";
import { Panel, Pill, State } from "./shared";
import type { ViewProps } from "./views";

type Rule = { label: string; value: number; key: string; lastSeen?: string };

export function socHours(hours: string | undefined) {
  return hours && ["1", "24", "72", "168"].includes(hours) ? hours : "24";
}

export function SocWorkspace({ query, navigate, revision, user }: ViewProps) {
  const hours = socHours(query.hours);
  const canOperate = user.role !== "Viewer";

  const newFilter = { hours, team: "New", sort: "severity" };
  const criticalFilter = { hours, severity: "4", team: "New" };
  const incidentFilter = { minPriority: "3", status: "Open" };

  const newAlerts = useRead<{ total: number }>("/alerts?" + searchString({ ...newFilter, source: "wazuh" }), revision);
  const criticalAlerts = useRead<{ total: number }>("/alerts?" + searchString({ ...criticalFilter, source: "wazuh" }), revision);
  const incidents = useRead<{ total: number }>("/incidents?" + searchString(incidentFilter), revision);
  const firewall = useRead<{ blockedCount: number; idsCount: number }>(
    canOperate ? `/overview/firewall?hours=${hours}` : null,
    revision,
  );
  const fleet = useRead<{ summary: { totalSuspicious: number; totalErrors: number } }>(
    canOperate ? `/ingress/fleet?hours=${hours}` : null,
    revision,
  );
  const netbird = useRead<{ summary: { anomalyCount: number; externalCount: number } }>(
    canOperate ? `/netbird/forensics/flows?hours=${hours}` : null,
    revision,
  );

  const openSoc = (view: string, q: Record<string, string> = {}) => navigate(view, { ...q, soc: "1" });

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>SOC Dashboard</h1>
          <p>Live Security Operations Command Center · Wazuh, OPNsense Suricata, Ingress Attacks &amp; NetBird VPN Forensics ({hours}h window)</p>
        </div>
        <div className="actions">
          <Button type="button" size="sm" variant="outline" onClick={() => openSoc("soc-event-search", { hours })}>
            <Search size={14} aria-hidden="true" /> Event Search
          </Button>
          {canOperate && (
            <Button type="button" size="sm" variant="outline" onClick={() => openSoc("investigation", { hours })}>
              <ShieldAlert size={14} aria-hidden="true" /> IP Investigation
            </Button>
          )}
        </div>
      </div>

      {/* Live Security KPI Strip */}
      <div className="soc-kpi-grid">
        <button type="button" className="soc-kpi-card" onClick={() => openSoc("soc", newFilter)}>
          <div className="soc-kpi-head">
            <span>New Wazuh alert groups</span>
            <Radar size={15} className="soc-kpi-icon" aria-hidden="true" />
          </div>
          <strong>{newAlerts.error ? "—" : newAlerts.value?.total?.toLocaleString() ?? "…"}</strong>
          <small className="muted">Last {hours}h · Click to triage</small>
        </button>

        <button
          type="button"
          className={`soc-kpi-card${(criticalAlerts.value?.total ?? 0) > 0 ? " is-crit" : ""}`}
          onClick={() => openSoc("soc", criticalFilter)}
        >
          <div className="soc-kpi-head">
            <span>New critical Wazuh alerts</span>
            <AlertTriangle size={15} className="soc-kpi-icon" aria-hidden="true" />
          </div>
          <strong>{criticalAlerts.error ? "—" : criticalAlerts.value?.total?.toLocaleString() ?? "…"}</strong>
          <small className="muted">Severity 4 / Critical</small>
        </button>

        <button
          type="button"
          className={`soc-kpi-card${(incidents.value?.total ?? 0) > 0 ? " is-warn" : ""}`}
          onClick={() => openSoc("incidents", incidentFilter)}
        >
          <div className="soc-kpi-head">
            <span>Open high &amp; crit incidents</span>
            <Flame size={15} className="soc-kpi-icon" aria-hidden="true" />
          </div>
          <strong>{incidents.error ? "—" : incidents.value?.total?.toLocaleString() ?? "…"}</strong>
          <small className="muted">Priority 3–4 active queue</small>
        </button>

        {canOperate && (
          <button type="button" className="soc-kpi-card" onClick={() => openSoc("firewall", { kind: "Suricata", hours })}>
            <div className="soc-kpi-head">
              <span>Suricata IDS / FW blocks</span>
              <ShieldCheck size={15} className="soc-kpi-icon" aria-hidden="true" />
            </div>
            <strong>
              {firewall.value ? firewall.value.idsCount.toLocaleString() : "—"}
              <small className="muted" style={{ fontSize: ".75rem", marginLeft: ".35rem" }}>
                / {firewall.value ? firewall.value.blockedCount.toLocaleString() : "0"} blk
              </small>
            </strong>
            <small className="muted">OPNsense edge telemetry</small>
          </button>
        )}

        {canOperate && (
          <button
            type="button"
            className={`soc-kpi-card${(fleet.value?.summary?.totalSuspicious ?? 0) > 0 ? " is-warn" : ""}`}
            onClick={() => openSoc("ingress-fleet", { tab: "logs" })}
          >
            <div className="soc-kpi-head">
              <span>Ingress web attacks</span>
              <Activity size={15} className="soc-kpi-icon" aria-hidden="true" />
            </div>
            <strong>{fleet.value?.summary ? fleet.value.summary.totalSuspicious.toLocaleString() : "—"}</strong>
            <small className="muted">Traefik / NPM / K3s tagger</small>
          </button>
        )}

        {canOperate && (
          <button
            type="button"
            className={`soc-kpi-card${(netbird.value?.summary?.anomalyCount ?? 0) > 0 ? " is-crit" : ""}`}
            onClick={() => openSoc("netbird-forensics", { tab: "flows" })}
          >
            <div className="soc-kpi-head">
              <span>NetBird VPN anomalies</span>
              <Globe2 size={15} className="soc-kpi-icon" aria-hidden="true" />
            </div>
            <strong>{netbird.value?.summary ? netbird.value.summary.anomalyCount.toLocaleString() : "—"}</strong>
            <small className="muted">
              {netbird.value?.summary ? `${netbird.value.summary.externalCount.toLocaleString()} external RDS/DB flows` : "Pre-NAT VPN forensics"}
            </small>
          </button>
        )}
      </div>

      {/* Main 2-column Security Command Deck */}
      <div className="soc-command-grid">
        <ObservedWazuhRules hours={hours} navigate={navigate} revision={revision} />

        <div className="stack">
          <Panel title="Quick triage & response">
            <div className="soc-quick-grid">
              <Button type="button" variant="outline" onClick={() => openSoc("soc", { hours, team: "New", sort: "severity" })}>
                New Wazuh alerts
              </Button>
              <Button type="button" variant="outline" onClick={() => openSoc("soc", { hours, severity: "4" })}>
                Critical Wazuh alerts
              </Button>
              <Button type="button" variant="outline" onClick={() => openSoc("incidents", { mine: "true" })}>
                My incidents
              </Button>
              <Button type="button" variant="outline" onClick={() => openSoc("incidents", { minPriority: "3" })}>
                High &amp; critical incidents
              </Button>
            </div>
          </Panel>

          <Panel title="Security workspaces">
            <div className="soc-domain-cards">
              {canOperate && (
                <button type="button" className="soc-domain-card" onClick={() => openSoc("soc-vulnerabilities")}>
                  <ShieldAlert size={16} aria-hidden="true" />
                  <div>
                    <strong>Vulnerability Management (CVE)</strong>
                    <span className="muted">Wazuh Indexer CVE sync &amp; package exposure</span>
                  </div>
                </button>
              )}
              {canOperate && (
                <button type="button" className="soc-domain-card" onClick={() => openSoc("threat-intelligence", { hours })}>
                  <Radar size={16} aria-hidden="true" />
                  <div>
                    <strong>Threat Intelligence &amp; IOC Watchlist</strong>
                    <span className="muted">Malicious IP watchlist &amp; IOC hit tracking</span>
                  </div>
                </button>
              )}
              {canOperate && (
                <button type="button" className="soc-domain-card" onClick={() => openSoc("traffic-countries")}>
                  <Globe2 size={16} aria-hidden="true" />
                  <div>
                    <strong>Traffic by Country</strong>
                    <span className="muted">GeoIP origin analytics &amp; OPNsense Alias export</span>
                  </div>
                </button>
              )}
              {canOperate && (
                <button type="button" className="soc-domain-card" onClick={() => openSoc("iso27001-compliance")}>
                  <FileCheck2 size={16} aria-hidden="true" />
                  <div>
                    <strong>ISO/IEC 27001:2022 Compliance</strong>
                    <span className="muted">Control readiness score &amp; Auditor Evidence Pack</span>
                  </div>
                </button>
              )}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

export function ObservedWazuhRules({ hours: requestedHours, navigate, revision }: Pick<ViewProps, "navigate" | "revision"> & { hours: string }) {
  const hours = socHours(requestedHours);
  const { value, error, refresh } = useRead<Rule[]>("/overview/source-widgets/wazuh-rules?" + new URLSearchParams({ hours }), revision);
  const maxVal = Math.max(1, ...(value ?? []).map(r => r.value));
  return (
    <Panel
      title="Most frequent Wazuh rules"
      action={
        <Button type="button" variant="outline" size="xs" onClick={refresh}>
          <RefreshCw size={12} aria-hidden="true" /> Refresh rules
        </Button>
      }
    >
      <p className="muted">Top observed Wazuh alert rule groups in the past {hours} hours. Click any rule to inspect matching alerts.</p>
      {error ? (
        <State error={error} retry={refresh} />
      ) : !value ? (
        <State />
      ) : value.length === 0 ? (
        <State>No Wazuh rule groups were reported in this window.</State>
      ) : (
        <div className="soc-rule-bars">
          {value.map(rule => {
            const pct = Math.max(4, Math.round((rule.value / maxVal) * 100));
            return (
              <button
                type="button"
                key={rule.key}
                className="soc-rule-row"
                onClick={() => navigate("soc", { hours, rule: rule.key, soc: "1" })}
              >
                <div className="soc-rule-top">
                  <span className="soc-rule-label">{rule.label}</span>
                  <div className="actions" style={{ gap: ".35rem" }}>
                    <Pill tone="wazuh">Rule {rule.key}</Pill>
                    <strong className="cell-nowrap">{rule.value.toLocaleString()}</strong>
                  </div>
                </div>
                <div className="soc-rule-bar-track">
                  <span className="soc-rule-bar-fill" style={{ width: `${pct}%` }} />
                </div>
                {rule.lastSeen && <small className="muted">Last seen {date(rule.lastSeen)}</small>}
              </button>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
