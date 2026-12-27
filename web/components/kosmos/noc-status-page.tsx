"use client";

import { useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Maximize2, RefreshCw, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, searchString, useRead } from "./api";
import { Panel, Pill, State } from "./shared";

type DayBucket = { date: string; state: "up" | "degraded" | "down" | "nodata"; uptimePct: number | null };
type StatusComponent = {
  id: string;
  name: string;
  site: string;
  status: string;
  uptime30d: number | null;
  detail: string;
  days: DayBucket[];
};
type StatusPageData = {
  generatedAt: string;
  site: string | null;
  sites: string[];
  overallState: "All Systems Operational" | "Partial Degradation" | "Major Outage";
  summary: {
    totalComponents: number;
    operational: number;
    degraded: number;
    outage: number;
    activeIncidents: number;
    activeMaintenance: number;
  };
  groups: { id: string; name: string; items: StatusComponent[] }[];
  maintenances: { id: string; title: string; site: string; status: string; summary?: string | null; effectiveAt?: string | null; expiresAt?: string | null }[];
  activeIncidents: { id: string; title: string; priority: number; status: string; openedAt: string }[];
};

export function NocStatusPagePanel({ revision }: { revision: number }) {
  const [site, setSite] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const pageData = useRead<StatusPageData>(
    "/noc/status-page?" + searchString({ site }),
    revision,
  );
  const data = pageData.value;
  const heroTone = data?.overallState === "Major Outage" ? "down"
    : data?.overallState === "Partial Degradation" ? "warn" : "up";

  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void containerRef.current?.requestFullscreen?.().catch(() => undefined);
  }

  return (
    <div ref={containerRef} className="stack noc-status-page">
      <Panel
        title="Live Service Status Page"
        action={
          <div className="actions">
            {data && data.sites.length > 0 && (
              <select aria-label="Filter status page by site" className="noc-flow-select" value={site} onChange={e => setSite(e.target.value)}>
                <option value="">All sites</option>
                {data.sites.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            )}
            <Button type="button" size="xs" variant="outline" onClick={toggleFullscreen}>
              <Maximize2 size={12} aria-hidden="true" />
              TV Fullscreen
            </Button>
            <Button type="button" size="xs" variant="ghost" aria-label="Refresh status page" onClick={pageData.refresh}>
              <RefreshCw size={12} aria-hidden="true" />
            </Button>
          </div>
        }
      >
        {!data ? (
          <State error={pageData.error} retry={pageData.refresh}>Loading live service status page…</State>
        ) : (
          <div className="stack">
            <div className="noc-status-hero" data-tone={heroTone} role="status">
              <div className="noc-status-hero-main">
                {heroTone === "up" ? <CheckCircle2 size={22} aria-hidden="true" /> : <AlertTriangle size={22} aria-hidden="true" />}
                <div>
                  <strong>{data.overallState}</strong>
                  <div className="muted">
                    {data.summary.operational}/{data.summary.totalComponents} operational
                    {data.summary.degraded > 0 ? ` · ${data.summary.degraded} degraded` : ""}
                    {data.summary.outage > 0 ? ` · ${data.summary.outage} outage` : ""}
                    {" · "}Updated {date(data.generatedAt)}
                  </div>
                </div>
              </div>
              <Pill tone={heroTone === "up" ? "healthy" : heroTone === "warn" ? "medium" : "high"}>
                {data.site || "All Sites"}
              </Pill>
            </div>

            {data.maintenances.length > 0 && (
              <div className="noc-status-banner" data-tone="maint">
                <Wrench size={15} aria-hidden="true" />
                <div>
                  <strong>Scheduled Maintenance ({data.maintenances.length})</strong>
                  {data.maintenances.map(m => (
                    <div key={m.id} className="muted">
                      {m.title} ({m.site || "Global"}) — {m.status}{m.effectiveAt ? ` · starts ${date(m.effectiveAt)}` : ""}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {data.activeIncidents.length > 0 && (
              <div className="noc-status-banner" data-tone="incident">
                <AlertTriangle size={15} aria-hidden="true" />
                <div>
                  <strong>Active Incidents ({data.activeIncidents.length})</strong>
                  {data.activeIncidents.map(inc => (
                    <div key={inc.id} className="muted">
                      {inc.title} · P{inc.priority} · {inc.status} · opened {date(inc.openedAt)}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="stack">
              {data.groups.filter(g => g.items.length > 0).length === 0 ? (
                <State>No monitored services or infrastructure components registered yet.</State>
              ) : (
                data.groups.filter(g => g.items.length > 0).map(group => {
                  const groupDown = group.items.some(i => i.status === "Major Outage");
                  const groupDeg = group.items.some(i => i.status === "Degraded");
                  return (
                    <section key={group.id} className="noc-status-group">
                      <div className="noc-status-group-head">
                        <h3>{group.name}</h3>
                        <Pill tone={groupDown ? "high" : groupDeg ? "medium" : "healthy"}>
                          {groupDown ? "Outage" : groupDeg ? "Degraded" : "Operational"}
                        </Pill>
                      </div>
                      <div className="stack">
                        {group.items.map(comp => (
                          <div key={comp.id} className="noc-status-comp">
                            <div className="noc-status-comp-head">
                              <div>
                                <strong>{comp.name}</strong>
                                <span className="muted"> · {comp.site} · {comp.detail}</span>
                              </div>
                              <div className="actions">
                                <span className="muted" style={{ fontSize: "0.76rem", fontVariantNumeric: "tabular-nums" }}>
                                  {comp.uptime30d == null ? "—" : `${comp.uptime30d.toFixed(2)}% (30d)`}
                                </span>
                                <Pill tone={comp.status === "Operational" ? "healthy" : comp.status === "Degraded" ? "medium" : "high"}>
                                  {comp.status}
                                </Pill>
                              </div>
                            </div>
                            <div className="noc-status-bars-30" role="img" aria-label={`30-day uptime bar for ${comp.name}`}>
                              {comp.days.map(d => (
                                <span
                                  key={d.date}
                                  className="noc-status-day"
                                  data-state={d.state}
                                  title={`${d.date}: ${d.state === "nodata" ? "No telemetry" : `${d.uptimePct?.toFixed(2) ?? "—"}% (${d.state})`}`}
                                />
                              ))}
                            </div>
                            <div className="noc-status-axis">
                              <span>30 days ago</span>
                              <span>Today</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  );
                })
              )}
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
