"use client";

import { useState, type FormEvent } from "react";
import { CheckCircle2, Download, Printer, RefreshCw, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, levels, request, searchString, useRead, type Navigate, type User } from "./api";
import { Panel, Pill, State } from "./shared";
import { statusTone } from "./noc-records-panel";
import { buildShiftBriefMarkdown, type ShiftHandoverBriefData } from "./noc-shift-handover-board-model";

type SignoffRow = {
  id: string;
  shiftName: string;
  site: string;
  outgoingEngineer: string;
  incomingEngineer: string;
  checklistVerified: boolean;
  openIncidentsCount: number;
  activeHighAlertsCount: number;
  degradedProbesCount: number;
  problemAssetsCount: number;
  notes: string;
  signedAt: string;
};

type BriefResponse = ShiftHandoverBriefData & {
  sites: string[];
  recentSignoffs: SignoffRow[];
};

export function NocShiftHandoverBoard({
  user,
  revision,
  navigate,
}: {
  user: User;
  revision: number;
  navigate: Navigate;
}) {
  const canOperate = user.role !== "Viewer";
  const [site, setSite] = useState("");
  const [rev, setRev] = useState(0);
  const [shiftName, setShiftName] = useState("Night → Morning Handover");
  const [incomingEngineer, setIncomingEngineer] = useState("");
  const [notes, setNotes] = useState("");
  const [checklistVerified, setChecklistVerified] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const brief = useRead<BriefResponse>(
    "/noc/shift-handover/brief?" + searchString({ site }),
    revision + rev,
  );

  async function submitSignoff(e: FormEvent) {
    e.preventDefault();
    if (!canOperate) return;
    setSubmitting(true);
    setError("");
    setNotice("");
    try {
      const created = await request<SignoffRow>("/noc/shift-handover/signoff", "POST", {
        shiftName: shiftName.trim(),
        incomingEngineer: incomingEngineer.trim(),
        site: site || "All Sites",
        notes: notes.trim(),
        checklistVerified,
      });
      setNotice(`Shift handover "${created.shiftName}" signed off to ${created.incomingEngineer}.`);
      setNotes("");
      setRev(x => x + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record shift handover sign-off.");
    } finally {
      setSubmitting(false);
    }
  }

  function downloadMarkdown() {
    if (!brief.value) return;
    const md = buildShiftBriefMarkdown(brief.value, {
      shiftName,
      outgoing: user.username,
      incoming: incomingEngineer,
      notes,
    });
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `kosmos-shift-handover-${new Date().toISOString().slice(0, 10)}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  return (
    <Panel
      title="Automated Shift Handover Command Board & Sign-Off Log"
      action={
        <div className="actions">
          {brief.value && (
            <>
              <Button type="button" size="xs" variant="outline" onClick={downloadMarkdown}>
                <Download size={12} aria-hidden="true" />
                Export Markdown
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={() => window.print()}>
                <Printer size={12} aria-hidden="true" />
                Print Brief
              </Button>
            </>
          )}
          <Button type="button" size="xs" variant="ghost" onClick={() => setRev(x => x + 1)}>
            <RefreshCw size={12} aria-hidden="true" />
            Compile Brief
          </Button>
        </div>
      }
    >
      {!brief.value ? (
        <State error={brief.error} retry={brief.refresh}>Compiling live shift handover brief…</State>
      ) : (
        <div className="stack">
          {brief.value.sites.length > 0 && (
            <div className="actions">
              <Button type="button" size="xs" variant={site === "" ? "secondary" : "outline"} onClick={() => setSite("")}>
                All sites
              </Button>
              {brief.value.sites.map(s => (
                <Button key={s} type="button" size="xs" variant={site === s ? "secondary" : "outline"} onClick={() => setSite(s)}>
                  {s}
                </Button>
              ))}
            </div>
          )}

          <div className="health-grid" aria-label="Compiled shift KPIs">
            <div><span>High/Critical alerts</span><strong>{brief.value.kpis.activeHighAlerts}</strong></div>
            <div><span>Problem / stale assets</span><strong>{brief.value.kpis.problemAssets}</strong></div>
            <div><span>Degraded probes / SSL ≤14d</span><strong>{brief.value.kpis.degradedProbes}</strong></div>
            <div><span>Active maintenance</span><strong>{brief.value.kpis.upcomingMaintenance}</strong></div>
          </div>

          <div className="detail-grid">
            <div className="noc-handover-card" aria-label="Auto-compiled watchlist">
              <strong><ShieldAlert size={14} aria-hidden="true" /> Live Handover Watchlist</strong>
              <div className="stack" style={{ gap: "0.5rem" }}>
                <div>
                  <div className="muted">Active High/Critical Alerts ({brief.value.activeHighAlerts.length})</div>
                  {!brief.value.activeHighAlerts.length ? (
                    <p className="muted">None active.</p>
                  ) : (
                    <ul className="noc-handover-list">
                      {brief.value.activeHighAlerts.slice(0, 6).map(a => (
                        <li key={a.id}>
                          <button type="button" className="link-button" onClick={() => navigate("alert", { id: a.id })}>
                            [{levels[a.severity] ?? `Sev ${a.severity}`}] {a.title}
                          </button>
                          <span className="muted"> · {a.site}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <div className="muted">Degraded Probes &amp; Expiring TLS ({brief.value.degradedProbes.length})</div>
                  {!brief.value.degradedProbes.length ? (
                    <p className="muted">All synthetic probes healthy and certificates &gt; 14d.</p>
                  ) : (
                    <ul className="noc-handover-list">
                      {brief.value.degradedProbes.slice(0, 5).map(p => (
                        <li key={p.id}>
                          <strong>{p.title}</strong> ({p.site}) — <Pill tone={statusTone(p.status)}>{p.status}</Pill>
                          {p.sslDaysRemaining != null && <span className="muted"> · SSL {p.sslDaysRemaining}d</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <div className="muted">Problem / Stale Assets ({brief.value.problemAssets.length})</div>
                  {!brief.value.problemAssets.length ? (
                    <p className="muted">All monitored assets healthy.</p>
                  ) : (
                    <ul className="noc-handover-list">
                      {brief.value.problemAssets.slice(0, 5).map(a => (
                        <li key={a.id}>
                          <button type="button" className="link-button" onClick={() => navigate("asset", { id: a.id })}>
                            {a.name}
                          </button>
                          <span className="muted"> · {a.site} ({a.status})</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>

            <div className="noc-handover-card" aria-label="Shift handover sign-off form">
              <strong><CheckCircle2 size={14} aria-hidden="true" /> Record Immutable Shift Sign-Off</strong>
              {notice && <p className="muted" role="status">{notice}</p>}
              {error && <p className="error" role="alert">{error}</p>}
              {!canOperate ? (
                <State>Operator or Admin role is required to sign off a shift handover.</State>
              ) : (
                <form className="stack" style={{ gap: "0.55rem" }} onSubmit={submitSignoff}>
                  <label className="field">
                    <span>Shift label</span>
                    <Input name="shiftName" value={shiftName} onChange={e => setShiftName(e.target.value)} required />
                  </label>
                  <label className="field">
                    <span>Incoming engineer</span>
                    <Input
                      name="incomingEngineer"
                      value={incomingEngineer}
                      onChange={e => setIncomingEngineer(e.target.value)}
                      placeholder="e.g. somchai.noc"
                      required
                    />
                  </label>
                  <label className="field">
                    <span>Key handover notes &amp; watch items</span>
                    <textarea
                      name="notes"
                      rows={3}
                      className="noc-config-textarea"
                      value={notes}
                      onChange={e => setNotes(e.target.value)}
                      placeholder="Summarize open tickets, planned maintenance, or links under observation..."
                    />
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.84rem" }}>
                    <input type="checkbox" checked={checklistVerified} onChange={e => setChecklistVerified(e.target.checked)} />
                    All active incidents, probes, and maintenance windows reviewed
                  </label>
                  <div className="actions">
                    <Button type="submit" size="sm" disabled={submitting}>
                      {submitting ? "Signing off…" : "Sign off shift handover"}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </div>

          <div>
            <div className="muted" style={{ marginBottom: 6 }}>Signed-off shift handover log</div>
            {!brief.value.recentSignoffs.length ? (
              <State>No shift handovers signed off yet.</State>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Shift</th>
                      <th scope="col">Outgoing → Incoming</th>
                      <th scope="col">Snapshot</th>
                      <th scope="col">Checklist</th>
                      <th scope="col">Notes</th>
                      <th scope="col">Signed at</th>
                    </tr>
                  </thead>
                  <tbody>
                    {brief.value.recentSignoffs.map(row => (
                      <tr key={row.id}>
                        <td><strong>{row.shiftName}</strong><div className="muted">{row.site}</div></td>
                        <td>{row.outgoingEngineer} → <strong>{row.incomingEngineer}</strong></td>
                        <td>{row.openIncidentsCount} inc · {row.activeHighAlertsCount} alerts · {row.degradedProbesCount} probes</td>
                        <td><Pill tone={row.checklistVerified ? "healthy" : "medium"}>{row.checklistVerified ? "Verified" : "Partial"}</Pill></td>
                        <td>{row.notes || "—"}</td>
                        <td>{date(row.signedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}
