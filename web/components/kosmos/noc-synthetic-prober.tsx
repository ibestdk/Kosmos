"use client";

import { useState } from "react";
import { Play, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, request, searchString, useRead, type User } from "./api";
import { Panel, Pill, State } from "./shared";

export type SyntheticHistoryPoint = {
  at: string;
  ok: boolean;
  latencyMs: number;
  statusCode?: number | null;
  error?: string | null;
};

export type SyntheticProbeDto = {
  id: string;
  title: string;
  site: string;
  target: string;
  status: string;
  kind: "https" | "tcp";
  expectedStatus: number;
  intervalSeconds: number;
  timeoutMs: number;
  lastLatencyMs?: number | null;
  lastStatusCode?: number | null;
  lastError?: string | null;
  lastCheckedAt?: string | null;
  sslExpiresAt?: string | null;
  sslDaysRemaining?: number | null;
  uptimePct?: number | null;
  history: SyntheticHistoryPoint[];
};

const BAR_SLOTS = 32;

export function NocSyntheticProberPanel({
  site,
  revision,
  user,
}: {
  site?: string;
  revision: number;
  user: User;
}) {
  const canOperate = user.role !== "Viewer";
  const [localRev, setLocalRev] = useState(0);
  const [showAdd, setShowAdd] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [target, setTarget] = useState("");
  const [kind, setKind] = useState<"https" | "tcp">("https");
  const [probeSite, setProbeSite] = useState(site || "Default");
  const [expectedStatus, setExpectedStatus] = useState("200");
  const [intervalSec, setIntervalSec] = useState("300");

  const probes = useRead<SyntheticProbeDto[]>(
    "/noc/synthetic?" + searchString({ site: site || "" }),
    revision + localRev,
  );

  const items = probes.value ?? [];
  const upCount = items.filter(p => p.status === "Up").length;
  const degradedCount = items.filter(p => p.status === "Degraded").length;
  const downCount = items.filter(p => p.status === "Down").length;
  const latencies = items.map(p => p.lastLatencyMs).filter((n): n is number => typeof n === "number");
  const avgMs = latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;

  async function addProbe() {
    setSaving(true);
    setErrorMsg(null);
    try {
      await request<SyntheticProbeDto>("/noc/synthetic", "POST", {
        title: title.trim(),
        target: target.trim(),
        kind,
        site: probeSite.trim() || "Default",
        expectedStatus: Number(expectedStatus) || 200,
        intervalSeconds: Number(intervalSec) || 300,
      });
      setTitle("");
      setTarget("");
      setShowAdd(false);
      setLocalRev(r => r + 1);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Could not add synthetic probe.");
    } finally {
      setSaving(false);
    }
  }

  async function checkNow(id: string) {
    setCheckingId(id);
    setErrorMsg(null);
    try {
      await request<SyntheticProbeDto>(`/noc/synthetic/${id}/check`, "POST");
      setLocalRev(r => r + 1);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Active probe check failed.");
    } finally {
      setCheckingId(null);
    }
  }

  async function deleteProbe(id: string) {
    setErrorMsg(null);
    try {
      await request(`/noc/synthetic/${id}`, "DELETE");
      setLocalRev(r => r + 1);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Could not delete probe.");
    }
  }

  return (
    <Panel
      title="Active Synthetic Monitoring & SSL/API Prober"
      action={
        canOperate ? (
          <Button type="button" size="xs" variant="secondary" onClick={() => setShowAdd(v => !v)}>
            <Plus size={12} aria-hidden="true" />
            {showAdd ? "Close" : "Add Probe"}
          </Button>
        ) : undefined
      }
    >
      <div className="stack">
        <div className="health-grid" aria-label="Synthetic probe summary">
          <div><span>Active probes</span><strong>{items.length}</strong></div>
          <div><span>Up</span><strong>{upCount}</strong></div>
          <div><span>Degraded / SSL warn</span><strong>{degradedCount}</strong></div>
          <div><span>Down</span><strong>{downCount}</strong></div>
          <div><span>Avg latency</span><strong>{avgMs == null ? "—" : `${avgMs} ms`}</strong></div>
        </div>

        {errorMsg && <p role="alert">{errorMsg}</p>}

        {showAdd && canOperate && (
          <form
            className="stack"
            onSubmit={e => {
              e.preventDefault();
              void addProbe();
            }}
          >
            <div className="detail-grid">
              <label>
                Probe Name
                <input type="text" required value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Public Checkout API" />
              </label>
              <label>
                Protocol
                <select value={kind} onChange={e => setKind(e.target.value as "https" | "tcp")}>
                  <option value="https">HTTP / HTTPS + TLS Expiry</option>
                  <option value="tcp">TCP Port Reachability</option>
                </select>
              </label>
              <label>
                Target ({kind === "tcp" ? "tcp://host:port" : "https://..."})
                <input type="text" required value={target} onChange={e => setTarget(e.target.value)} placeholder={kind === "tcp" ? "tcp://edge.example.org:443" : "https://api.example.org/health"} />
              </label>
              <label>
                Site
                <input type="text" value={probeSite} onChange={e => setProbeSite(e.target.value)} placeholder="HQ-BKK" />
              </label>
              {kind === "https" && (
                <label>
                  Expected HTTP Status
                  <input type="number" min={100} max={599} value={expectedStatus} onChange={e => setExpectedStatus(e.target.value)} />
                </label>
              )}
              <label>
                Interval (seconds)
                <input type="number" min={60} max={86400} value={intervalSec} onChange={e => setIntervalSec(e.target.value)} />
              </label>
            </div>
            <div className="actions">
              <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving…" : "Create Probe"}</Button>
            </div>
          </form>
        )}

        {!probes.value ? (
          <State error={probes.error} retry={probes.refresh}>Loading synthetic probes…</State>
        ) : items.length === 0 ? (
          <State>No built-in synthetic probes configured yet. Click &ldquo;Add Probe&rdquo; to monitor HTTP/HTTPS endpoints, TCP ports, and TLS certificate expiration 24/7.</State>
        ) : (
          <div className="noc-synth-list">
            {items.map(probe => {
              const tail = probe.history.slice(-BAR_SLOTS);
              const pad = Math.max(0, BAR_SLOTS - tail.length);
              const statusTone = probe.status === "Up" ? "healthy" : probe.status === "Down" ? "high" : probe.status === "Degraded" ? "medium" : undefined;
              const sslTone = probe.sslDaysRemaining == null ? undefined : probe.sslDaysRemaining <= 7 ? "high" : probe.sslDaysRemaining <= 14 ? "medium" : "healthy";
              return (
                <article key={probe.id} className="noc-synth-card">
                  <div className="noc-synth-head">
                    <div>
                      <strong>{probe.title}</strong>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>
                        {probe.target} · {probe.site} · {probe.kind.toUpperCase()}
                      </div>
                    </div>
                    <div className="actions">
                      <Pill tone={statusTone}>{probe.status}</Pill>
                      {probe.uptimePct != null && <Pill tone={probe.uptimePct >= 99 ? "healthy" : probe.uptimePct >= 95 ? "medium" : "high"}>{probe.uptimePct.toFixed(1)}% uptime</Pill>}
                      {probe.lastLatencyMs != null && <Pill>{probe.lastLatencyMs} ms</Pill>}
                      {probe.sslDaysRemaining != null && (
                        <Pill tone={sslTone}>
                          <ShieldCheck size={11} aria-hidden="true" /> SSL {probe.sslDaysRemaining}d
                        </Pill>
                      )}
                      {canOperate && (
                        <>
                          <Button type="button" size="xs" variant="outline" disabled={checkingId === probe.id} onClick={() => void checkNow(probe.id)}>
                            <Play size={11} aria-hidden="true" />
                            {checkingId === probe.id ? "Checking…" : "Check Now"}
                          </Button>
                          <Button type="button" size="icon-xs" variant="ghost" aria-label={`Delete ${probe.title}`} onClick={() => void deleteProbe(probe.id)}>
                            <Trash2 size={12} />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="noc-uptime-bars" role="img" aria-label={`Uptime history for ${probe.title}`}>
                    {Array.from({ length: pad }).map((_, idx) => (
                      <span key={`pad-${idx}`} className="noc-uptime-bar" data-state="empty" title="No sample yet" />
                    ))}
                    {tail.map((pt, idx) => (
                      <span
                        key={`${pt.at}-${idx}`}
                        className="noc-uptime-bar"
                        data-state={!pt.ok ? "down" : pt.latencyMs >= 1500 ? "warn" : "up"}
                        title={`${date(pt.at)} · ${pt.ok ? (pt.statusCode ? `HTTP ${pt.statusCode}` : "OK") : (pt.error || "Failed")} · ${pt.latencyMs} ms`}
                      />
                    ))}
                  </div>
                  {probe.lastError && <p className="muted" style={{ margin: 0, fontSize: "0.75rem" }}>Last error: {probe.lastError}</p>}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </Panel>
  );
}
