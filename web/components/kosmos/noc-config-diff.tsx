"use client";

import { useMemo, useState, type FormEvent } from "react";
import { CheckCircle2, FileDiff, GitCompare, Plus, RefreshCw, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, request, searchString, useRead, type User } from "./api";
import { Panel, Pill, State } from "./shared";
import { statusTone } from "./noc-records-panel";
import { buildSideBySideRows, computeLineDiff } from "./noc-config-diff-model";

type DeviceSummary = {
  device: string;
  site: string;
  snapshotCount: number;
  latestId: string;
  latestVersion: number;
  latestHash: string;
  latestAt: string;
  baselineId?: string | null;
  baselineVersion?: number | null;
  driftDetected: boolean;
  status: string;
};

type SnapshotRow = {
  id: string;
  device: string;
  site: string;
  version: number;
  sha256: string;
  shortHash: string;
  lineCount: number;
  isBaseline: boolean;
  driftDetected: boolean;
  status: string;
  notes: string;
  createdBy: string;
  createdAt: string;
};

type BackupsResponse = {
  summary: {
    totalDevices: number;
    totalSnapshots: number;
    driftedDevices: number;
    syncedDevices: number;
  };
  devices: DeviceSummary[];
  snapshots: SnapshotRow[];
};

type DiffPayload = {
  identical: boolean;
  from: { id: string; device: string; version: number; sha256: string; isBaseline: boolean; createdAt: string; lineCount: number; content: string };
  to: { id: string; device: string; version: number; sha256: string; isBaseline: boolean; createdAt: string; lineCount: number; content: string };
};

export function NocConfigDiffPanel({ user, revision }: { user: User; revision: number }) {
  const canOperate = user.role !== "Viewer";
  const [selectedDevice, setSelectedDevice] = useState("");
  const [rev, setRev] = useState(0);
  const [showCapture, setShowCapture] = useState(false);
  const [capDevice, setCapDevice] = useState("");
  const [capSite, setCapSite] = useState("BKK-DC1");
  const [capNotes, setCapNotes] = useState("");
  const [capContent, setCapContent] = useState("");
  const [capBaseline, setCapBaseline] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [viewMode, setViewMode] = useState<"unified" | "split">("unified");

  const data = useRead<BackupsResponse>(
    canOperate ? "/noc/config-backups?" + searchString({ device: selectedDevice }) : null,
    revision + rev,
  );

  const effectivePair = useMemo(() => {
    if (fromId && toId) return { from: fromId, to: toId };
    const devs = data.value?.devices ?? [];
    const targetDev = devs.find(d => d.driftDetected && d.baselineId && d.baselineId !== d.latestId)
      ?? devs.find(d => d.baselineId && d.latestId);
    if (targetDev?.baselineId && targetDev.latestId) {
      return { from: targetDev.baselineId, to: targetDev.latestId };
    }
    const snaps = data.value?.snapshots ?? [];
    if (snaps.length >= 2) return { from: snaps[1].id, to: snaps[0].id };
    return null;
  }, [fromId, toId, data.value]);

  const diffRes = useRead<DiffPayload>(
    canOperate && effectivePair
      ? "/noc/config-backups/diff?" + searchString({ fromId: effectivePair.from, toId: effectivePair.to })
      : null,
    revision + rev,
  );

  const computedDiff = useMemo(() => {
    if (!diffRes.value) return null;
    return computeLineDiff(diffRes.value.from.content, diffRes.value.to.content);
  }, [diffRes.value]);

  const sideBySide = useMemo(
    () => (computedDiff ? buildSideBySideRows(computedDiff.rows) : []),
    [computedDiff],
  );

  if (!canOperate) {
    return (
      <Panel title="Network Config Backup Diff & Golden Baseline Drift">
        <State>Operator or Admin role is required to inspect network device configurations.</State>
      </Panel>
    );
  }

  async function saveSnapshot(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const created = await request<SnapshotRow>("/noc/config-backups", "POST", {
        device: capDevice.trim(),
        site: capSite.trim(),
        notes: capNotes.trim(),
        content: capContent,
        setAsBaseline: capBaseline,
      });
      setNotice(`Captured ${created.device} v${created.version} (${created.status} · sha256:${created.shortHash}).`);
      setCapContent("");
      setCapNotes("");
      setCapBaseline(false);
      setShowCapture(false);
      setToId(created.id);
      setRev(x => x + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save configuration snapshot.");
    } finally {
      setSaving(false);
    }
  }

  async function promoteBaseline(snap: SnapshotRow) {
    setError("");
    setNotice("");
    try {
      await request(`/noc/config-backups/${snap.id}/baseline`, "POST");
      setNotice(`Promoted ${snap.device} v${snap.version} as Golden Baseline.`);
      setFromId(snap.id);
      setRev(x => x + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to promote baseline.");
    }
  }

  const snapshots = data.value?.snapshots ?? [];

  return (
    <Panel
      title="Network Config Backup Diff & Golden Baseline Drift"
      action={
        <div className="actions">
          <Button type="button" size="xs" variant={showCapture ? "secondary" : "outline"} onClick={() => setShowCapture(s => !s)}>
            <Plus size={12} aria-hidden="true" />
            Capture snapshot
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => setRev(x => x + 1)}>
            <RefreshCw size={12} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      }
    >
      <div className="stack">
        {notice && <p className="muted" role="status">{notice}</p>}
        {error && <p className="error" role="alert">{error}</p>}

        {showCapture && (
          <form className="noc-config-form" onSubmit={saveSnapshot} aria-label="Capture configuration snapshot">
            <div className="filters">
              <label className="field">
                <span>Device name</span>
                <Input name="device" value={capDevice} onChange={e => setCapDevice(e.target.value)} placeholder="e.g. bkk-core-sw01" required />
              </label>
              <label className="field">
                <span>Site</span>
                <Input name="site" value={capSite} onChange={e => setCapSite(e.target.value)} placeholder="e.g. BKK-DC1" />
              </label>
              <label className="field">
                <span>Change notes</span>
                <Input name="notes" value={capNotes} onChange={e => setCapNotes(e.target.value)} placeholder="e.g. Added VLAN 210 trunk" />
              </label>
            </div>
            <label className="field">
              <span>Running configuration text</span>
              <textarea
                name="content"
                rows={6}
                className="noc-config-textarea"
                value={capContent}
                onChange={e => setCapContent(e.target.value)}
                placeholder="Paste router, switch, or firewall running-config..."
                required
              />
            </label>
            <div className="actions">
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.84rem" }}>
                <input type="checkbox" checked={capBaseline} onChange={e => setCapBaseline(e.target.checked)} />
                Set as Golden Baseline
              </label>
              <Button type="submit" size="sm" disabled={saving}>
                {saving ? "Saving…" : "Save snapshot"}
              </Button>
            </div>
          </form>
        )}

        {!data.value ? (
          <State error={data.error} retry={data.refresh}>Loading configuration backups…</State>
        ) : (
          <>
            <div className="health-grid" aria-label="Config drift summary">
              <div><span>Tracked devices</span><strong>{data.value.summary.totalDevices}</strong></div>
              <div><span>Total snapshots</span><strong>{data.value.summary.totalSnapshots}</strong></div>
              <div><span>Drift detected</span><strong>{data.value.summary.driftedDevices}</strong></div>
              <div><span>Synced to baseline</span><strong>{data.value.summary.syncedDevices}</strong></div>
            </div>

            {data.value.devices.length > 0 && (
              <div className="actions" aria-label="Tracked devices">
                <Button type="button" size="xs" variant={selectedDevice === "" ? "secondary" : "outline"} onClick={() => setSelectedDevice("")}>
                  All devices
                </Button>
                {data.value.devices.map(d => (
                  <Button
                    key={d.device}
                    type="button"
                    size="xs"
                    variant={selectedDevice === d.device ? "secondary" : "outline"}
                    onClick={() => {
                      setSelectedDevice(d.device);
                      if (d.baselineId) setFromId(d.baselineId);
                      setToId(d.latestId);
                    }}
                  >
                    {d.driftDetected ? <ShieldAlert size={11} aria-hidden="true" /> : <CheckCircle2 size={11} aria-hidden="true" />}
                    {d.device} · {d.status}
                  </Button>
                ))}
              </div>
            )}

            {!snapshots.length ? (
              <State>No configuration snapshots captured yet. Click Capture snapshot to establish a Golden Baseline.</State>
            ) : (
              <>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Device &amp; Version</th>
                        <th scope="col">Site</th>
                        <th scope="col">Status</th>
                        <th scope="col">SHA-256</th>
                        <th scope="col">Lines</th>
                        <th scope="col">Captured</th>
                        <th scope="col">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshots.slice(0, 15).map(snap => (
                        <tr key={snap.id}>
                          <td>
                            <strong>{snap.device} v{snap.version}</strong>
                            {snap.notes && <div className="muted">{snap.notes}</div>}
                          </td>
                          <td>{snap.site}</td>
                          <td><Pill tone={snap.driftDetected ? "high" : snap.isBaseline ? "info" : statusTone(snap.status)}>{snap.status}</Pill></td>
                          <td><code>{snap.shortHash}</code></td>
                          <td>{snap.lineCount}</td>
                          <td>{date(snap.createdAt)}</td>
                          <td>
                            <div className="actions">
                              <Button type="button" size="xs" variant={effectivePair?.from === snap.id ? "secondary" : "outline"} onClick={() => setFromId(snap.id)}>
                                Base (L)
                              </Button>
                              <Button type="button" size="xs" variant={effectivePair?.to === snap.id ? "secondary" : "outline"} onClick={() => setToId(snap.id)}>
                                Compare (R)
                              </Button>
                              {!snap.isBaseline && (
                                <Button type="button" size="xs" variant="ghost" onClick={() => void promoteBaseline(snap)}>
                                  Promote baseline
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {diffRes.value && computedDiff && (
                  <div className="noc-diff-box" aria-label="Configuration diff viewer">
                    <div className="noc-diff-head">
                      <div>
                        <strong>
                          <FileDiff size={14} aria-hidden="true" />{" "}
                          {diffRes.value.from.device} v{diffRes.value.from.version}
                          {diffRes.value.from.isBaseline ? " (Golden Baseline)" : ""} → v{diffRes.value.to.version}
                        </strong>
                        <div className="muted">
                          {computedDiff.identical
                            ? "Identical SHA-256 — zero configuration drift."
                            : `+${computedDiff.added} added · -${computedDiff.removed} removed · ${computedDiff.unchanged} unchanged`}
                        </div>
                      </div>
                      <div className="actions">
                        <Pill tone={computedDiff.identical ? "healthy" : "high"}>
                          {computedDiff.identical ? "No Drift" : "Drift Detected"}
                        </Pill>
                        <Button type="button" size="xs" variant={viewMode === "unified" ? "secondary" : "outline"} onClick={() => setViewMode("unified")}>
                          Unified
                        </Button>
                        <Button type="button" size="xs" variant={viewMode === "split" ? "secondary" : "outline"} onClick={() => setViewMode("split")}>
                          <GitCompare size={12} aria-hidden="true" />
                          Side-by-side
                        </Button>
                      </div>
                    </div>

                    {viewMode === "unified" ? (
                      <div className="noc-diff-code" role="region" aria-label="Unified configuration diff">
                        {computedDiff.rows.map((row, idx) => (
                          <div key={idx} className={`noc-diff-line is-${row.kind}`}>
                            <span className="noc-diff-ln">{row.leftLine ?? ""}</span>
                            <span className="noc-diff-ln">{row.rightLine ?? ""}</span>
                            <span className="noc-diff-sign">{row.kind === "add" ? "+" : row.kind === "remove" ? "-" : " "}</span>
                            <span className="noc-diff-text">{row.text || " "}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="noc-diff-split" role="region" aria-label="Side-by-side configuration diff">
                        {sideBySide.map((row, idx) => (
                          <div key={idx} className="noc-diff-split-row">
                            <div className={`noc-diff-split-cell is-${row.leftKind}`}>
                              <span className="noc-diff-ln">{row.leftLine ?? ""}</span>
                              <span className="noc-diff-text">{row.leftText || " "}</span>
                            </div>
                            <div className={`noc-diff-split-cell is-${row.rightKind}`}>
                              <span className="noc-diff-ln">{row.rightLine ?? ""}</span>
                              <span className="noc-diff-text">{row.rightText || " "}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}
