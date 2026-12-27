"use client";

import { useMemo, useState } from "react";
import { Download, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, request, searchString, useRead, type User } from "./api";
import { Panel, Pill, State } from "./shared";

export type NocRecordItem = {
  id: string;
  domain: string;
  site: string;
  title: string;
  status: string;
  owner?: string | null;
  reference?: string | null;
  summary?: string | null;
  effectiveAt?: string | null;
  expiresAt?: string | null;
  metadata?: Record<string, unknown> | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

export function statusTone(status: string): string | undefined {
  const s = status.toLowerCase();
  if (["active", "healthy", "approved", "published", "completed", "synced", "online", "passed"].includes(s)) return "healthy";
  if (["critical", "failed", "expired", "rejected", "degraded", "down", "offline"].includes(s)) return "high";
  if (["pending", "scheduled", "warning", "watch", "in progress", "paused", "expiring"].includes(s)) return "medium";
  return undefined;
}

export function expiryBadge(expiresAt?: string | null): { label: string; tone?: string } | null {
  if (!expiresAt) return null;
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return null;
  const days = Math.ceil((ms - Date.now()) / 86_400_000);
  if (days <= 0) return { label: "Expired", tone: "high" };
  if (days <= 30) return { label: `Expires in ${days}d`, tone: "medium" };
  return { label: `${days}d left`, tone: "healthy" };
}

export function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  const escape = (value: string | number | null | undefined) => {
    const text = value == null ? "" : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const csv = [headers.map(escape).join(","), ...rows.map(row => row.map(escape).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function NocRecordsPanel({
  domain,
  title,
  description,
  user,
  revision,
  categoryTag,
  statusOptions = ["Active", "Scheduled", "Pending", "Completed", "Archived"],
  referenceLabel = "Reference / identifier",
  referencePlaceholder = "e.g. CIDR, ticket, hostname, or ID",
  showDates = false,
  showExpiry = false,
  approvalMode = false,
  emptyMessage,
  extraAction,
}: {
  domain: string;
  title: string;
  description: string;
  user: User;
  revision: number;
  categoryTag?: string;
  statusOptions?: string[];
  referenceLabel?: string;
  referencePlaceholder?: string;
  showDates?: boolean;
  showExpiry?: boolean;
  approvalMode?: boolean;
  emptyMessage?: string;
  extraAction?: (item: NocRecordItem) => React.ReactNode;
}) {
  const canOperate = user.role !== "Viewer";
  const isAdmin = user.role === "Admin";
  const [search, setSearch] = useState("");
  const [siteFilter, setSiteFilter] = useState("");
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [formError, setFormError] = useState("");

  const [newTitle, setNewTitle] = useState("");
  const [newSite, setNewSite] = useState("");
  const [newStatus, setNewStatus] = useState(statusOptions[0] ?? "Active");
  const [newReference, setNewReference] = useState("");
  const [newSummary, setNewSummary] = useState("");
  const [newEffective, setNewEffective] = useState("");
  const [newExpires, setNewExpires] = useState("");

  const path = `/noc/records/${domain}?` + searchString({ site: siteFilter, q: search.trim() });
  const records = useRead<NocRecordItem[]>(path, revision);

  const visibleItems = useMemo(() => {
    const items = records.value ?? [];
    if (!categoryTag) return items;
    return items.filter(item => {
      const cat = typeof item.metadata?.category === "string" ? item.metadata.category : "";
      return !cat || cat === categoryTag;
    });
  }, [records.value, categoryTag]);

  const sites = useMemo(
    () => [...new Set((records.value ?? []).map(x => x.site).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [records.value],
  );

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    if (!newTitle.trim()) return;
    setFormError("");
    setBusyId("create");
    try {
      await request(`/noc/records/${domain}`, "POST", {
        title: newTitle.trim(),
        site: newSite.trim(),
        status: approvalMode && !isAdmin ? "Pending" : newStatus,
        reference: newReference.trim() || null,
        summary: newSummary.trim() || null,
        effectiveAt: newEffective ? new Date(newEffective).toISOString() : null,
        expiresAt: newExpires ? new Date(newExpires).toISOString() : null,
        metadata: categoryTag ? { category: categoryTag } : null,
      });
      setNewTitle("");
      setNewReference("");
      setNewSummary("");
      setNewEffective("");
      setNewExpires("");
      setAdding(false);
      records.refresh();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Could not save record.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleStatusChange(item: NocRecordItem, nextStatus: string) {
    setFormError("");
    setBusyId(item.id);
    try {
      await request(`/noc/records/${domain}/${item.id}`, "PUT", {
        title: item.title,
        site: item.site,
        status: nextStatus,
        owner: item.owner,
        reference: item.reference,
        summary: item.summary,
        effectiveAt: item.effectiveAt,
        expiresAt: item.expiresAt,
        metadata: item.metadata ?? null,
      });
      records.refresh();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Could not update status.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(item: NocRecordItem) {
    setFormError("");
    setBusyId(item.id);
    try {
      await request(`/noc/records/${domain}/${item.id}`, "DELETE");
      records.refresh();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Could not delete record.");
    } finally {
      setBusyId(null);
    }
  }

  const canDelete = (item: NocRecordItem) =>
    isAdmin || (domain === "saved-query" && item.createdBy.toLowerCase() === user.username.toLowerCase());

  return (
    <Panel
      title={title}
      action={
        <div className="actions">
          {visibleItems.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                downloadCsv(
                  `kosmos-${domain}.csv`,
                  ["Title", "Site", "Status", "Owner", "Reference", "Summary", "UpdatedAt"],
                  visibleItems.map(x => [x.title, x.site, x.status, x.owner, x.reference, x.summary, x.updatedAt]),
                )
              }
            >
              <Download size={14} aria-hidden="true" />
              Export CSV
            </Button>
          )}
          {canOperate && (
            <Button type="button" size="sm" variant="secondary" onClick={() => setAdding(x => !x)}>
              <Plus size={14} aria-hidden="true" />
              {adding ? "Cancel" : "Add record"}
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" onClick={records.refresh}>
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      }
    >
      <div className="stack">
        <p className="muted">{description}</p>
        {formError && <p className="error" role="alert">{formError}</p>}

        {adding && canOperate && (
          <form className="stack" onSubmit={handleCreate}>
            <div className="filters">
              <label className="field">
                <span>Title</span>
                <Input
                  required
                  maxLength={200}
                  value={newTitle}
                  onChange={e => setNewTitle(e.target.value)}
                  placeholder="Enter record title"
                />
              </label>
              <label className="field">
                <span>Site</span>
                <Input
                  maxLength={100}
                  value={newSite}
                  onChange={e => setNewSite(e.target.value)}
                  placeholder="Optional site name"
                />
              </label>
              <label className="field">
                <span>{referenceLabel}</span>
                <Input
                  maxLength={240}
                  value={newReference}
                  onChange={e => setNewReference(e.target.value)}
                  placeholder={referencePlaceholder}
                />
              </label>
              {!approvalMode && (
                <label className="field">
                  <span>Status</span>
                  <select value={newStatus} onChange={e => setNewStatus(e.target.value)}>
                    {statusOptions.map(opt => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </select>
                </label>
              )}
              {(showDates || showExpiry) && (
                <>
                  {showDates && (
                    <label className="field">
                      <span>Effective / Start (local)</span>
                      <Input type="datetime-local" value={newEffective} onChange={e => setNewEffective(e.target.value)} />
                    </label>
                  )}
                  <label className="field">
                    <span>{showExpiry ? "Expires at" : "End / Target"}</span>
                    <Input type="datetime-local" value={newExpires} onChange={e => setNewExpires(e.target.value)} />
                  </label>
                </>
              )}
            </div>
            <label className="field">
              <span>Details / notes</span>
              <Input
                maxLength={2000}
                value={newSummary}
                onChange={e => setNewSummary(e.target.value)}
                placeholder="Scope, procedure, CIDR, schedule, or evidence notes"
              />
            </label>
            <div className="actions">
              <Button type="submit" size="sm" disabled={busyId === "create"}>
                {busyId === "create" ? "Saving…" : "Save record"}
              </Button>
            </div>
          </form>
        )}

        <div className="filters">
          <label className="field">
            <span>Search</span>
            <Input
              type="search"
              value={search}
              maxLength={160}
              placeholder="Filter by title, reference, or notes…"
              onChange={e => setSearch(e.target.value)}
            />
          </label>
          {sites.length > 0 && (
            <label className="field">
              <span>Site</span>
              <select value={siteFilter} onChange={e => setSiteFilter(e.target.value)}>
                <option value="">All sites</option>
                {sites.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
          )}
        </div>

        {!records.value ? (
          <State error={records.error} retry={records.refresh}>Loading records…</State>
        ) : !visibleItems.length ? (
          <State>{emptyMessage || "No records stored yet. Use Add record to register live operational data."}</State>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Title</th>
                  <th scope="col">Site</th>
                  <th scope="col">Status</th>
                  <th scope="col">{referenceLabel}</th>
                  {(showDates || showExpiry) && <th scope="col">{showExpiry ? "Expiry" : "Window"}</th>}
                  <th scope="col">Updated</th>
                  {(canOperate || extraAction) && <th scope="col">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {visibleItems.map(item => {
                  const exp = showExpiry ? expiryBadge(item.expiresAt) : null;
                  return (
                    <tr key={item.id}>
                      <td>
                        <strong>{item.title}</strong>
                        {item.summary && <div className="muted">{item.summary}</div>}
                      </td>
                      <td>{item.site || "Global"}</td>
                      <td>
                        <Pill tone={statusTone(item.status)}>{item.status}</Pill>
                      </td>
                      <td>{item.reference || "—"}</td>
                      {(showDates || showExpiry) && (
                        <td>
                          {exp ? (
                            <>
                              <Pill tone={exp.tone}>{exp.label}</Pill>
                              <div className="muted">{date(item.expiresAt)}</div>
                            </>
                          ) : (
                            <span className="muted">
                              {item.effectiveAt ? date(item.effectiveAt) : "—"}
                              {item.expiresAt ? ` → ${date(item.expiresAt)}` : ""}
                            </span>
                          )}
                        </td>
                      )}
                      <td>
                        <div>{date(item.updatedAt)}</div>
                        <small className="muted">{item.owner || item.createdBy}</small>
                      </td>
                      {(canOperate || extraAction) && (
                        <td>
                          <div className="actions">
                            {extraAction?.(item)}
                            {approvalMode && isAdmin && item.status === "Pending" && (
                              <>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="secondary"
                                  disabled={busyId === item.id}
                                  onClick={() => void handleStatusChange(item, "Approved")}
                                >
                                  Approve
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={busyId === item.id}
                                  onClick={() => void handleStatusChange(item, "Rejected")}
                                >
                                  Reject
                                </Button>
                              </>
                            )}
                            {canDelete(item) && (
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                aria-label={`Delete ${item.title}`}
                                disabled={busyId === item.id}
                                onClick={() => void handleDelete(item)}
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </Button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Panel>
  );
}
