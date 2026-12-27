"use client";

import { useMemo, useState } from "react";
import { Download, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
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

export type NocExtraField = {
  key: string;
  label: string;
  placeholder?: string;
  type?: "text" | "number";
};

export function statusTone(status: string): string | undefined {
  const s = status.toLowerCase();
  if (["active", "healthy", "approved", "published", "completed", "synced", "online", "passed"].includes(s)) return "healthy";
  if (["critical", "failed", "expired", "rejected", "degraded", "down", "offline", "exhausted"].includes(s)) return "high";
  if (["pending", "scheduled", "warning", "watch", "in progress", "paused", "expiring", "review due", "renewal due", "renewal planned"].includes(s)) return "medium";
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

function toDatetimeLocal(iso?: string | null): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (!Number.isFinite(dt.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

const PAGE_SIZE = 20;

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
  extraFields = [],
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
  extraFields?: NocExtraField[];
  emptyMessage?: string;
  extraAction?: (item: NocRecordItem) => React.ReactNode;
}) {
  const canOperate = user.role !== "Viewer";
  const isAdmin = user.role === "Admin";
  const [search, setSearch] = useState("");
  const [siteFilter, setSiteFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [sortBy, setSortBy] = useState<"updated" | "title" | "status" | "expires">("updated");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [editingItem, setEditingItem] = useState<NocRecordItem | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [formError, setFormError] = useState("");

  const [formTitle, setFormTitle] = useState("");
  const [formSite, setFormSite] = useState("");
  const [formStatus, setFormStatus] = useState(statusOptions[0] ?? "Active");
  const [formOwner, setFormOwner] = useState("");
  const [formReference, setFormReference] = useState("");
  const [formSummary, setFormSummary] = useState("");
  const [formEffective, setFormEffective] = useState("");
  const [formExpires, setFormExpires] = useState("");
  const [formExtra, setFormExtra] = useState<Record<string, string>>({});

  const path = `/noc/records/${domain}?` + searchString({ site: siteFilter, status: statusFilter, q: search.trim() });
  const records = useRead<NocRecordItem[]>(path, revision);

  const visibleItems = useMemo(() => {
    const items = records.value ?? [];
    const filtered = !categoryTag
      ? items
      : items.filter(item => {
          const cat = typeof item.metadata?.category === "string" ? item.metadata.category : "";
          return !cat || cat === categoryTag;
        });

    const sorted = [...filtered];
    sorted.sort((a, b) => {
      if (sortBy === "title") return a.title.localeCompare(b.title);
      if (sortBy === "status") return a.status.localeCompare(b.status) || a.title.localeCompare(b.title);
      if (sortBy === "expires") {
        const ae = a.expiresAt ? Date.parse(a.expiresAt) : Number.POSITIVE_INFINITY;
        const be = b.expiresAt ? Date.parse(b.expiresAt) : Number.POSITIVE_INFINITY;
        return ae - be;
      }
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
    return sorted;
  }, [records.value, categoryTag, sortBy]);

  const totalPages = Math.max(1, Math.ceil(visibleItems.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedItems = visibleItems.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const sites = useMemo(
    () => [...new Set((records.value ?? []).map(x => x.site).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [records.value],
  );

  function resetForm() {
    setFormTitle("");
    setFormSite("");
    setFormStatus(statusOptions[0] ?? "Active");
    setFormOwner("");
    setFormReference("");
    setFormSummary("");
    setFormEffective("");
    setFormExpires("");
    setFormExtra({});
    setEditingItem(null);
    setAdding(false);
    setFormError("");
  }

  function startAdd() {
    if (adding && !editingItem) {
      resetForm();
      return;
    }
    resetForm();
    setAdding(true);
  }

  function startEdit(item: NocRecordItem) {
    setFormError("");
    setEditingItem(item);
    setAdding(true);
    setFormTitle(item.title);
    setFormSite(item.site || "");
    setFormStatus(item.status);
    setFormOwner(item.owner || "");
    setFormReference(item.reference || "");
    setFormSummary(item.summary || "");
    setFormEffective(toDatetimeLocal(item.effectiveAt));
    setFormExpires(toDatetimeLocal(item.expiresAt));
    const extras: Record<string, string> = {};
    for (const f of extraFields) {
      const val = item.metadata?.[f.key];
      extras[f.key] = val == null ? "" : String(val);
    }
    setFormExtra(extras);
  }

  function buildMetadata(existing?: Record<string, unknown> | null): Record<string, unknown> | null {
    const merged: Record<string, unknown> = { ...(existing ?? {}) };
    if (categoryTag) merged.category = categoryTag;
    for (const f of extraFields) {
      const v = (formExtra[f.key] ?? "").trim();
      if (v) merged[f.key] = f.type === "number" && Number.isFinite(Number(v)) ? Number(v) : v;
      else delete merged[f.key];
    }
    return Object.keys(merged).length ? merged : null;
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    if (!formTitle.trim()) return;
    setFormError("");
    const opKey = editingItem ? editingItem.id : "create";
    setBusyId(opKey);
    try {
      const payload = {
        title: formTitle.trim(),
        site: formSite.trim(),
        status: approvalMode && !isAdmin
          ? (editingItem ? editingItem.status : "Pending")
          : formStatus,
        owner: formOwner.trim() || null,
        reference: formReference.trim() || null,
        summary: formSummary.trim() || null,
        effectiveAt: formEffective ? new Date(formEffective).toISOString() : null,
        expiresAt: formExpires ? new Date(formExpires).toISOString() : null,
        metadata: buildMetadata(editingItem?.metadata),
      };
      if (editingItem) {
        await request(`/noc/records/${domain}/${editingItem.id}`, "PUT", payload);
      } else {
        await request(`/noc/records/${domain}`, "POST", payload);
      }
      resetForm();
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
      if (editingItem?.id === item.id) resetForm();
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
                  ["Title", "Site", "Status", "Owner", "Reference", "Summary", ...extraFields.map(f => f.label), "UpdatedAt"],
                  visibleItems.map(x => [
                    x.title,
                    x.site,
                    x.status,
                    x.owner,
                    x.reference,
                    x.summary,
                    ...extraFields.map(f => {
                      const val = x.metadata?.[f.key];
                      return val == null ? "" : String(val);
                    }),
                    x.updatedAt,
                  ]),
                )
              }
            >
              <Download size={14} aria-hidden="true" />
              Export CSV
            </Button>
          )}
          {canOperate && (
            <Button type="button" size="sm" variant="secondary" onClick={startAdd}>
              <Plus size={14} aria-hidden="true" />
              {adding && !editingItem ? "Cancel" : "Add record"}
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
          <form className="stack noc-record-form" onSubmit={handleSave}>
            <strong>{editingItem ? `Edit record · ${editingItem.title}` : "Add new record"}</strong>
            <div className="filters">
              <label className="field">
                <span>Title</span>
                <Input
                  required
                  maxLength={200}
                  value={formTitle}
                  onChange={e => setFormTitle(e.target.value)}
                  placeholder="Enter record title"
                />
              </label>
              <label className="field">
                <span>Site</span>
                <Input
                  maxLength={100}
                  value={formSite}
                  onChange={e => setFormSite(e.target.value)}
                  placeholder="Optional site name"
                />
              </label>
              <label className="field">
                <span>{referenceLabel}</span>
                <Input
                  maxLength={240}
                  value={formReference}
                  onChange={e => setFormReference(e.target.value)}
                  placeholder={referencePlaceholder}
                />
              </label>
              <label className="field">
                <span>Owner</span>
                <Input
                  maxLength={100}
                  value={formOwner}
                  onChange={e => setFormOwner(e.target.value)}
                  placeholder={user.username}
                />
              </label>
              {(!approvalMode || isAdmin) && (
                <label className="field">
                  <span>Status</span>
                  <select value={formStatus} onChange={e => setFormStatus(e.target.value)}>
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
                      <Input type="datetime-local" value={formEffective} onChange={e => setFormEffective(e.target.value)} />
                    </label>
                  )}
                  <label className="field">
                    <span>{showExpiry ? "Expires at" : "End / Target"}</span>
                    <Input type="datetime-local" value={formExpires} onChange={e => setFormExpires(e.target.value)} />
                  </label>
                </>
              )}
              {extraFields.map(ef => (
                <label key={ef.key} className="field">
                  <span>{ef.label}</span>
                  <Input
                    type={ef.type ?? "text"}
                    maxLength={200}
                    value={formExtra[ef.key] ?? ""}
                    placeholder={ef.placeholder}
                    onChange={e => setFormExtra(prev => ({ ...prev, [ef.key]: e.target.value }))}
                  />
                </label>
              ))}
            </div>
            <label className="field">
              <span>Details / notes</span>
              <Input
                maxLength={2000}
                value={formSummary}
                onChange={e => setFormSummary(e.target.value)}
                placeholder="Scope, procedure, CIDR, schedule, or evidence notes"
              />
            </label>
            <div className="actions">
              <Button type="submit" size="sm" disabled={busyId !== null}>
                {busyId !== null ? "Saving…" : editingItem ? "Update record" : "Save record"}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={resetForm}>
                Cancel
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
              onChange={e => { setSearch(e.target.value); setPage(1); }}
            />
          </label>
          <label className="field">
            <span>Status</span>
            <select aria-label="Filter by status" value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setPage(1); }}>
              <option value="">All statuses</option>
              {statusOptions.map(opt => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          </label>
          {sites.length > 0 && (
            <label className="field">
              <span>Site</span>
              <select value={siteFilter} onChange={e => { setSiteFilter(e.target.value); setPage(1); }}>
                <option value="">All sites</option>
                {sites.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            <span>Sort by</span>
            <select aria-label="Sort records" value={sortBy} onChange={e => setSortBy(e.target.value as typeof sortBy)}>
              <option value="updated">Recently updated</option>
              <option value="title">Title (A–Z)</option>
              <option value="status">Status</option>
              {(showExpiry || showDates) && <option value="expires">Expiry / End date</option>}
            </select>
          </label>
        </div>

        {!records.value ? (
          <State error={records.error} retry={records.refresh}>Loading records…</State>
        ) : !visibleItems.length ? (
          <State>{emptyMessage || "No records stored yet. Use Add record to register live operational data."}</State>
        ) : (
          <>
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
                  {pagedItems.map(item => {
                    const exp = showExpiry ? expiryBadge(item.expiresAt) : null;
                    const metaTags = extraFields
                      .map(ef => {
                        const v = item.metadata?.[ef.key];
                        return v != null && String(v).trim() ? `${ef.label}: ${String(v)}` : null;
                      })
                      .filter((x): x is string => Boolean(x));
                    return (
                      <tr key={item.id}>
                        <td>
                          <strong>{item.title}</strong>
                          {item.summary && <div className="muted">{item.summary}</div>}
                          {metaTags.length > 0 && (
                            <div className="noc-meta-tags">
                              {metaTags.map(tag => <Pill key={tag}>{tag}</Pill>)}
                            </div>
                          )}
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
                              {canOperate && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  aria-label={`Edit ${item.title}`}
                                  disabled={busyId === item.id}
                                  onClick={() => startEdit(item)}
                                >
                                  <Pencil size={13} aria-hidden="true" />
                                </Button>
                              )}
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
            {totalPages > 1 && (
              <div className="actions noc-pager">
                <Button type="button" size="xs" variant="outline" disabled={currentPage <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>
                  Previous
                </Button>
                <span className="muted">Page {currentPage} of {totalPages} ({visibleItems.length} records)</span>
                <Button type="button" size="xs" variant="outline" disabled={currentPage >= totalPages} onClick={() => setPage(p => Math.min(totalPages, p + 1))}>
                  Next
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}
