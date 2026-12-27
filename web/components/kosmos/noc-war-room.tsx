"use client";

import { useState } from "react";
import { CheckSquare, ExternalLink, RefreshCw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, levels, request, searchString, useRead, type Navigate, type User } from "./api";
import { Panel, Pill, State } from "./shared";
import { cubicPath, FlowCanvas, FlowCard, flowColor, FlowEdge } from "./noc-flow-kit";

type WarRoomData = {
  incident: { id: string; title: string; priority: number; status: string; owner?: string | null; openedAt: string; acknowledgedAt?: string | null; closedAt?: string | null } | null;
  queue: { id: string; title: string; priority: number; status: string; openedAt: string }[];
  alerts: { id: string; title: string; source: string; site: string; severity: number; sourceStatus: string; assetId: string; lastSeen: string }[];
  assets: { id: string; name: string; site: string; status: string; group?: string | null }[];
  services: { id: string; name: string; site: string; target: number }[];
  correlated: {
    windowFrom: string;
    windowTo: string;
    concurrentAlerts: number;
    firewallBlocks: number | null;
    haproxy5xx: number | null;
    traefik5xx: number | null;
  } | null;
  checklist: { step: string; done: boolean }[];
  timeline: { id: number; at: string; actor: string; action: string; detail?: string | null }[];
};

export function NocWarRoomPanel({
  revision,
  user,
  navigate,
}: {
  revision: number;
  user: User;
  navigate: Navigate;
}) {
  const canOperate = user.role !== "Viewer";
  const [selectedId, setSelectedId] = useState("");
  const [localRev, setLocalRev] = useState(0);
  const [toggling, setToggling] = useState<string | null>(null);

  const wr = useRead<WarRoomData>(
    "/noc/war-room?" + searchString({ incidentId: selectedId }),
    revision + localRev,
  );
  const data = wr.value;
  const inc = data?.incident;

  async function toggleStep(step: string, done: boolean) {
    if (!inc || !canOperate) return;
    setToggling(step);
    try {
      await request(`/noc/war-room/${inc.id}/checklist`, "POST", { step, done });
      setLocalRev(r => r + 1);
    } finally {
      setToggling(null);
    }
  }

  const doneCount = data?.checklist.filter(c => c.done).length ?? 0;
  const totalSteps = data?.checklist.length ?? 0;

  return (
    <Panel
      title="NOC Incident War Room & Blast-Radius Command"
      action={
        <div className="actions">
          {data && data.queue.length > 0 && (
            <select
              aria-label="Select War Room incident"
              className="noc-flow-select"
              value={selectedId || inc?.id || ""}
              onChange={e => setSelectedId(e.target.value)}
            >
              {data.queue.map(q => (
                <option key={q.id} value={q.id}>
                  [{levels[q.priority] ?? `P${q.priority}`}] {q.title} ({q.status})
                </option>
              ))}
            </select>
          )}
          {inc && (
            <Button type="button" size="xs" variant="outline" onClick={() => navigate("incident", { id: inc.id })}>
              <ExternalLink size={12} aria-hidden="true" />
              Full Incident
            </Button>
          )}
          <Button type="button" size="xs" variant="ghost" aria-label="Refresh War Room" onClick={wr.refresh}>
            <RefreshCw size={12} aria-hidden="true" />
          </Button>
        </div>
      }
    >
      {!data ? (
        <State error={wr.error} retry={wr.refresh}>Loading Incident War Room…</State>
      ) : !inc ? (
        <State>No active incidents in the War Room right now. All monitored operations are clear.</State>
      ) : (
        <div className="stack">
          <div className="noc-war-banner">
            <div>
              <strong>{inc.title}</strong>
              <div className="muted">
                Opened {date(inc.openedAt)} · Owner: {inc.owner || "Unassigned"}
                {inc.acknowledgedAt ? ` · Ack ${date(inc.acknowledgedAt)}` : " · Awaiting acknowledgement"}
              </div>
            </div>
            <div className="actions">
              <Pill tone={inc.priority >= 3 ? "high" : "medium"}>{levels[inc.priority] ?? `P${inc.priority}`}</Pill>
              <Pill tone={inc.status === "Open" ? "high" : inc.status === "Closed" ? "healthy" : "medium"}>{inc.status}</Pill>
            </div>
          </div>

          {data.correlated && (
            <div className="health-grid" aria-label="Auto-correlated ±15m telemetry">
              <div><span>Concurrent alerts (±15m)</span><strong>{data.correlated.concurrentAlerts}</strong></div>
              <div><span>Linked alerts</span><strong>{data.alerts.length}</strong></div>
              <div><span>Affected assets</span><strong>{data.assets.length}</strong></div>
              <div><span>Impacted services</span><strong>{data.services.length}</strong></div>
              {data.correlated.firewallBlocks != null && (
                <div><span>Firewall blocks (±15m)</span><strong>{data.correlated.firewallBlocks.toLocaleString()}</strong></div>
              )}
              {data.correlated.haproxy5xx != null && (
                <div><span>HAProxy / Traefik 5xx (±15m)</span><strong>{data.correlated.haproxy5xx} / {data.correlated.traefik5xx ?? 0}</strong></div>
              )}
            </div>
          )}

          {/* Animated Blast-Radius Flow */}
          {(() => {
            const topAlerts = data.alerts.slice(0, 4);
            const topAssets = data.assets.slice(0, 4);
            const topServices = data.services.slice(0, 4);
            const rows = Math.max(2, topAlerts.length, topAssets.length, topServices.length);
            const h = Math.max(280, 48 + rows * 62 + (rows - 1) * 14 + 24);
            const inner = h - 72;
            const yOf = (idx: number, len: number) => 48 + (inner - (len * 62 + Math.max(0, len - 1) * 14)) / 2 + idx * 76;
            const alertNodes = topAlerts.length > 0 ? topAlerts : [{ id: "inc-root", title: inc.title, source: "incident", site: "Global", severity: inc.priority, sourceStatus: inc.status, assetId: "", lastSeen: inc.openedAt }];
            const assetNodes = topAssets.length > 0 ? topAssets : [{ id: "no-asset", name: "No linked asset", site: "—", status: "Idle", group: "Scope" }];
            const serviceNodes = topServices.length > 0 ? topServices : [{ id: "no-svc", name: "No service impact detected", site: "—", target: 99.9 }];

            return (
              <FlowCanvas
                ariaLabel="Animated incident blast-radius impact graph"
                width={980}
                height={h}
                idPrefix="noc-war"
                stages={[
                  { x: 138, label: "TRIGGER ALERTS" },
                  { x: 490, label: "AFFECTED ASSETS" },
                  { x: 842, label: "IMPACTED SERVICES" },
                ]}
              >
                {alertNodes.map((a, ai) => {
                  const ay = yOf(ai, alertNodes.length) + 31;
                  const targetIdx = Math.max(0, assetNodes.findIndex(x => x.id === a.assetId));
                  const by = yOf(targetIdx < assetNodes.length ? targetIdx : 0, assetNodes.length) + 31;
                  const col = flowColor(a.severity >= 3 ? "Degraded" : "Warning", "#f43f5e");
                  return <FlowEdge key={`al-${a.id}`} d={cubicPath(252, ay, 376, by)} color={col} glowId="noc-war-glow" active dur="2.1s" />;
                })}
                {assetNodes.map((as, bi) => {
                  const by = yOf(bi, assetNodes.length) + 31;
                  const sy = yOf(bi % serviceNodes.length, serviceNodes.length) + 31;
                  const col = flowColor(as.status === "Problem" ? "Degraded" : "Warning", "#f59e0b");
                  return <FlowEdge key={`as-${as.id}`} d={cubicPath(604, by, 728, sy)} color={col} glowId="noc-war-glow" active={topServices.length > 0} dur="2.4s" />;
                })}

                {alertNodes.map((a, idx) => (
                  <FlowCard
                    key={`card-al-${a.id}`}
                    x={24}
                    y={yOf(idx, alertNodes.length)}
                    w={228}
                    h={62}
                    title={a.title.slice(0, 22)}
                    subtitle={`${a.source} · ${a.site}`}
                    badge="AL"
                    accent="#f43f5e"
                    statusColor={flowColor(a.severity >= 3 ? "Degraded" : "Warning", "#f43f5e")}
                    glowId="noc-war-glow"
                    pulse={a.severity >= 3}
                  />
                ))}
                {assetNodes.map((as, idx) => (
                  <FlowCard
                    key={`card-as-${as.id}`}
                    x={376}
                    y={yOf(idx, assetNodes.length)}
                    w={228}
                    h={62}
                    title={as.name.slice(0, 22)}
                    subtitle={`${as.site} · ${as.status}`}
                    badge="AS"
                    accent="#f59e0b"
                    statusColor={flowColor(as.status === "Problem" ? "Degraded" : as.status === "Healthy" ? "Healthy" : "Idle", "#f59e0b")}
                    glowId="noc-war-glow"
                    pulse={as.status === "Problem"}
                    onClick={as.id !== "no-asset" ? () => navigate("asset", { id: as.id }) : undefined}
                  />
                ))}
                {serviceNodes.map((sv, idx) => (
                  <FlowCard
                    key={`card-sv-${sv.id}`}
                    x={728}
                    y={yOf(idx, serviceNodes.length)}
                    w={228}
                    h={62}
                    title={sv.name.slice(0, 22)}
                    subtitle={`${sv.site} · SLO ${sv.target}%`}
                    badge="SV"
                    accent="#a78bfa"
                    statusColor={topServices.length > 0 ? "#f43f5e" : "#64748b"}
                    glowId="noc-war-glow"
                    pulse={topServices.length > 0}
                    onClick={sv.id !== "no-svc" ? () => navigate("operations", { tab: "Service health", service: sv.id }) : undefined}
                  />
                ))}
              </FlowCanvas>
            );
          })()}

          <div className="detail-grid">
            <div className="noc-war-box">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h3 style={{ margin: 0, fontSize: "0.86rem" }}>Interactive Runbook Checklist</h3>
                <Pill tone={doneCount === totalSteps && totalSteps > 0 ? "healthy" : "medium"}>{doneCount}/{totalSteps} done</Pill>
              </div>
              <ul className="noc-war-checklist">
                {data.checklist.map(item => (
                  <li key={item.step}>
                    <button
                      type="button"
                      className={`noc-war-check-btn${item.done ? " is-done" : ""}`}
                      disabled={!canOperate || toggling === item.step}
                      onClick={() => void toggleStep(item.step, !item.done)}
                    >
                      {item.done ? <CheckSquare size={15} aria-hidden="true" /> : <Square size={15} aria-hidden="true" />}
                      <span>{item.step}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="noc-war-box">
              <h3 style={{ margin: "0 0 0.4rem", fontSize: "0.86rem" }}>War Room Activity Timeline</h3>
              {data.timeline.length === 0 ? (
                <p className="muted">No activity entries recorded for this incident yet.</p>
              ) : (
                <ul className="noc-war-timeline">
                  {data.timeline.slice(0, 8).map(ev => (
                    <li key={ev.id}>
                      <strong>{ev.action}</strong> <span className="muted">by {ev.actor} · {date(ev.at)}</span>
                      {ev.detail && <div className="muted">{ev.detail}</div>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}
