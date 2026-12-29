import { type FormEvent, useState } from "react";
import { CheckCircle2, Download, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type Navigate, type User, date, request, useRead } from "./api";
import { Panel, Pill, State } from "./shared";

type IsoControl = {
  family: string;
  name: string;
  status: string;
  score: number;
  evidence: string;
  targetView: string;
};

type IsoAttestation = {
  id: string;
  controlFamily: string;
  title: string;
  status: string;
  notes?: string | null;
  evidenceHash?: string | null;
  attestedBy: string;
  attestedAt: string;
  nextReviewDueAt?: string | null;
};

type IsoSummaryResponse = {
  standard: string;
  generatedAtUtc: string;
  overallScore: number;
  passCount: number;
  attentionCount: number;
  actionRequiredCount: number;
  retentionPolicy: { ingressLogDays: number; netbirdFlowDays: number; activityAuditImmutable: boolean };
  controls: IsoControl[];
  attestations: IsoAttestation[];
};

export function Iso27001ComplianceView({ navigate, revision, user }: {
  navigate: Navigate; revision: number; user: User;
}) {
  const { value, error, refresh } = useRead<IsoSummaryResponse>("/compliance/iso27001/summary", revision);
  const [exporting, setExporting] = useState(false);
  const [manifestHash, setManifestHash] = useState("");
  const [formNotice, setFormNotice] = useState("");
  const [formError, setFormError] = useState("");
  const [family, setFamily] = useState("A.8.13-8.14");
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState("Verified");
  const [notes, setNotes] = useState("");

  async function exportPack() {
    if (exporting) return;
    setExporting(true);
    setFormError("");
    try {
      const pack = await request<{ manifestSha256: string; markdownReport: string }>("/compliance/iso27001/evidence-pack");
      setManifestHash(pack.manifestSha256);
      const blob = new Blob([pack.markdownReport], { type: "text/markdown;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `kosmos-iso27001-evidence-${new Date().toISOString().slice(0, 10)}.md`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Could not export ISO 27001 evidence pack.");
    } finally {
      setExporting(false);
    }
  }

  async function submitAttestation(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    setFormError("");
    setFormNotice("");
    try {
      await request("/compliance/iso27001/attestations", "POST", {
        controlFamily: family,
        title: title.trim(),
        status,
        notes: notes.trim() || undefined,
      });
      setTitle("");
      setNotes("");
      setFormNotice(`Attestation recorded for ${family}.`);
      refresh();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Failed to save attestation.");
    }
  }

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>ISO/IEC 27001:2022 Compliance &amp; Audit Readiness</h1>
          <p>Live technical Annex A evidence mapped directly from PostgreSQL telemetry, retention governance, and immutable review attestations</p>
        </div>
        <div className="actions">
          <Button size="sm" variant="outline" onClick={refresh}><RefreshCw size={14} /> Refresh</Button>
          {user.role === "Admin" && (
            <Button size="sm" onClick={exportPack} disabled={exporting}>
              <Download size={14} /> {exporting ? "Exporting…" : "Export Auditor Evidence Pack"}
            </Button>
          )}
        </div>
      </div>

      {manifestHash && (
        <p role="status" className="dashboard-notice">
          <ShieldCheck size={14} /> ISO 27001 Evidence Pack exported. Manifest SHA-256: <code>{manifestHash}</code>
        </p>
      )}
      {formNotice && <p role="status" className="dashboard-notice">{formNotice}</p>}
      {formError && <p role="alert" className="dashboard-notice error">{formError}</p>}

      {!value ? (
        <State error={error} retry={refresh}>Evaluating ISO/IEC 27001:2022 controls…</State>
      ) : (
        <div className="stack">
          <div className="kpis">
            <div className="metric-card"><span>Overall Readiness</span><strong>{value.overallScore}%</strong></div>
            <div className="metric-card"><span>Controls Passing</span><strong>{value.passCount} / {value.controls.length}</strong></div>
            <div className="metric-card"><span>Needs Attention</span><strong>{value.attentionCount}</strong></div>
            <div className="metric-card"><span>Action Required</span><strong>{value.actionRequiredCount}</strong></div>
            <div className="metric-card"><span>Forensic Retention</span><strong>{value.retentionPolicy.ingressLogDays}d / {value.retentionPolicy.netbirdFlowDays}d</strong></div>
          </div>

          <Panel title="Annex A Technical Control Matrix">
            <div className="table-wrap">
              <table>
                <thead><tr><th>Annex A</th><th>Control Domain</th><th>Status</th><th>Score</th><th>Live Evidence</th><th>Inspect</th></tr></thead>
                <tbody>
                  {value.controls.map(c => (
                    <tr key={c.family}>
                      <td><code>{c.family}</code></td>
                      <td><strong>{c.name}</strong></td>
                      <td><Pill>{c.status}</Pill></td>
                      <td><strong>{c.score}%</strong></td>
                      <td>{c.evidence}</td>
                      <td>
                        <Button size="xs" variant="outline" onClick={() => navigate(c.targetView === "noc-netbird" ? "netbird-forensics" : c.targetView)}>
                          Open
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          <div className="detail-grid">
            {user.role === "Admin" && (
              <Panel title="Record Control Review / Backup Drill Attestation">
                <form className="stack" onSubmit={submitAttestation}>
                  <label className="field">
                    <span>Annex A Control Family</span>
                    <select value={family} onChange={e => setFamily(e.target.value)}>
                      {value.controls.map(c => <option key={c.family} value={c.family}>{c.family} · {c.name}</option>)}
                    </select>
                  </label>
                  <label className="field">
                    <span>Attestation Title</span>
                    <Input required value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g., Q4 PostgreSQL Restore Drill & NetBird Access Review" />
                  </label>
                  <label className="field">
                    <span>Status</span>
                    <select value={status} onChange={e => setStatus(e.target.value)}>
                      <option value="Verified">Verified</option>
                      <option value="Exception">Exception</option>
                      <option value="Planned">Planned</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>Audit Notes</span>
                    <Input value={notes} onChange={e => setNotes(e.target.value)} placeholder="Ticket reference, restore RPO/RTO, reviewer name…" />
                  </label>
                  <div><Button type="submit"><CheckCircle2 size={14} /> Record Attestation</Button></div>
                </form>
              </Panel>
            )}

            <Panel title="Formal Attestation & Audit Review Log">
              {value.attestations.length === 0 ? (
                <State>No formal ISO 27001 review attestations recorded yet.</State>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Control</th><th>Title</th><th>Status</th><th>By / Date</th><th>SHA-256</th></tr></thead>
                    <tbody>
                      {value.attestations.map(a => (
                        <tr key={a.id}>
                          <td><code>{a.controlFamily}</code></td>
                          <td><strong>{a.title}</strong>{a.notes && <div className="muted">{a.notes}</div>}</td>
                          <td><Pill>{a.status}</Pill></td>
                          <td>{a.attestedBy}<div className="muted">{date(a.attestedAt)}</div></td>
                          <td><code>{a.evidenceHash ? a.evidenceHash.slice(0, 12) : "—"}</code></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}
