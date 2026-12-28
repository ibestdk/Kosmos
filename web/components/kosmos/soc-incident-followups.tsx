"use client";

import { useState, type FormEvent } from "react";
import { CheckCircle2, ClipboardCheck, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, request, useRead, type Incident } from "./api";
import { Panel, Pill, State } from "./shared";
import {
  canMarkReadyForReview,
  isFollowUpOverdue,
  reviewStateLabel,
  summarizeFollowUps,
  type FollowUpItem,
  type FollowUpStatus,
  type ReviewState,
} from "./soc-incident-followups-model";

type FollowUpsResponse = {
  incidentId: string;
  reviewState: ReviewState;
  reviewRequestedAt?: string | null;
  reviewCompletedAt?: string | null;
  reviewedBy?: string | null;
  items: FollowUpItem[];
};

const FOLLOWUP_STATUSES: FollowUpStatus[] = ["Open", "InProgress", "Completed", "Cancelled"];

export function SocIncidentFollowUpsPanel({
  incident,
  canEdit,
  revision,
  onChanged,
}: {
  incident: Incident;
  canEdit: boolean;
  revision: number;
  onChanged: () => void;
}) {
  const [localRev, setLocalRev] = useState(0);
  const [title, setTitle] = useState("");
  const [owner, setOwner] = useState("");
  const [dueUtc, setDueUtc] = useState("");
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const { value, error: loadError, refresh } = useRead<FollowUpsResponse>(
    `/incidents/${encodeURIComponent(incident.id)}/follow-ups`,
    revision + localRev,
  );

  const [nowMs] = useState(() => Date.now());
  const reviewState: ReviewState = value?.reviewState ?? incident.reviewState ?? "None";
  const items = value?.items ?? [];
  const summary = summarizeFollowUps(items, nowMs);
  const eligibleForReady = canMarkReadyForReview(incident.status, incident.resolution);

  async function transitionReview(nextState: ReviewState) {
    setError("");
    setNotice("");
    setBusyId("review");
    try {
      await request(`/incidents/${encodeURIComponent(incident.id)}/review-state`, "POST", { state: nextState });
      setNotice(`Post-incident review state updated to ${reviewStateLabel(nextState)}.`);
      setLocalRev(x => x + 1);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update review state.");
    } finally {
      setBusyId(null);
    }
  }

  async function createFollowUp(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const dueAt = dueUtc.trim() ? new Date(dueUtc.trim() + "Z").toISOString() : undefined;
      await request(`/incidents/${encodeURIComponent(incident.id)}/follow-ups`, "POST", {
        title: title.trim(),
        ownerUsername: owner.trim() || undefined,
        dueAt,
      });
      setTitle("");
      setOwner("");
      setDueUtc("");
      setNotice("Follow-up action created.");
      setLocalRev(x => x + 1);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create follow-up action.");
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(item: FollowUpItem, status: FollowUpStatus) {
    setBusyId(item.id);
    setError("");
    setNotice("");
    try {
      await request(`/incidents/${encodeURIComponent(incident.id)}/follow-ups/${item.id}`, "PATCH", {
        status,
        clearOwner: false,
        clearDueAt: false,
      });
      setLocalRev(x => x + 1);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update follow-up status.");
    } finally {
      setBusyId(null);
    }
  }

  async function removeFollowUp(item: FollowUpItem) {
    setBusyId(item.id);
    setError("");
    setNotice("");
    try {
      await request(`/incidents/${encodeURIComponent(incident.id)}/follow-ups/${item.id}`, "DELETE");
      setLocalRev(x => x + 1);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete follow-up.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Panel
      title="Post-Incident Review & Follow-Up Actions"
      action={
        <Pill tone={reviewState === "Reviewed" ? "healthy" : reviewState === "ReadyForReview" ? "medium" : "neutral"}>
          <ClipboardCheck size={12} aria-hidden="true" />{" "}
          {reviewStateLabel(reviewState)}
        </Pill>
      }
    >
      <div className="stack">
        {notice && <p className="muted" role="status">{notice}</p>}
        {error && <p className="error" role="alert">{error}</p>}

        <div className="health-grid" aria-label="Follow-up and review summary">
          <div>
            <span>Review lifecycle</span>
            <strong>{reviewStateLabel(reviewState)}</strong>
            <small>
              {value?.reviewedBy
                ? `Reviewed by ${value.reviewedBy} · ${date(value.reviewCompletedAt ?? undefined)}`
                : value?.reviewRequestedAt
                  ? `Requested ${date(value.reviewRequestedAt)}`
                  : "Separate from incident status"}
            </small>
          </div>
          <div>
            <span>Open / In progress</span>
            <strong>{summary.open + summary.inProgress}</strong>
            <small>{summary.overdue} overdue</small>
          </div>
          <div>
            <span>Completed</span>
            <strong>{summary.completed}</strong>
            <small>{summary.total} total actions</small>
          </div>
        </div>

        {canEdit && (
          <div className="actions" aria-label="Review lifecycle controls">
            {reviewState === "None" && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!eligibleForReady || busyId === "review"}
                onClick={() => void transitionReview("ReadyForReview")}
              >
                Mark ready for review
              </Button>
            )}
            {reviewState === "ReadyForReview" && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busyId === "review"}
                  onClick={() => void transitionReview("Reviewed")}
                >
                  <CheckCircle2 size={13} aria-hidden="true" />
                  Complete review
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busyId === "review"}
                  onClick={() => void transitionReview("None")}
                >
                  Reopen review
                </Button>
              </>
            )}
            {reviewState === "Reviewed" && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busyId === "review"}
                onClick={() => void transitionReview("None")}
              >
                Reopen review
              </Button>
            )}
            {!eligibleForReady && reviewState === "None" && (
              <span className="muted">Close the incident and save resolution notes to enable Ready for review.</span>
            )}
          </div>
        )}

        {!value ? (
          <State error={loadError} retry={refresh}>Loading follow-up actions…</State>
        ) : !items.length ? (
          <State>No follow-up actions assigned yet.</State>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Action</th>
                  <th scope="col">Owner</th>
                  <th scope="col">Due (UTC)</th>
                  <th scope="col">Status</th>
                  {canEdit && <th scope="col">Update</th>}
                </tr>
              </thead>
              <tbody>
                {items.map(item => {
                  const overdue = isFollowUpOverdue(item, nowMs);
                  return (
                    <tr key={item.id}>
                      <td>
                        <strong>{item.title}</strong>
                        <div className="muted">Created by {item.createdBy}</div>
                      </td>
                      <td>{item.ownerUsername || "Unassigned"}</td>
                      <td>
                        {item.dueAt ? (
                          <span className={overdue ? "error" : undefined}>
                            {date(item.dueAt)}{overdue ? " (Overdue)" : ""}
                          </span>
                        ) : "—"}
                      </td>
                      <td>
                        <Pill tone={item.status === "Completed" ? "healthy" : overdue ? "high" : item.status === "InProgress" ? "info" : "neutral"}>
                          {item.status}
                        </Pill>
                      </td>
                      {canEdit && (
                        <td>
                          <div className="actions">
                            <select
                              aria-label={`Status for ${item.title}`}
                              value={item.status}
                              disabled={busyId === item.id}
                              onChange={e => void changeStatus(item, e.target.value as FollowUpStatus)}
                            >
                              {FOLLOWUP_STATUSES.map(st => (
                                <option key={st} value={st}>{st}</option>
                              ))}
                            </select>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              aria-label={`Delete ${item.title}`}
                              disabled={busyId === item.id}
                              onClick={() => void removeFollowUp(item)}
                            >
                              <Trash2 size={12} aria-hidden="true" />
                            </Button>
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

        {canEdit && (
          <form className="filters" onSubmit={createFollowUp} aria-label="Add follow-up action">
            <label className="field">
              <span>Follow-up action</span>
              <Input
                name="followUpTitle"
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="e.g. Tighten Wazuh rule threshold"
                maxLength={200}
                required
              />
            </label>
            <label className="field">
              <span>Owner username</span>
              <Input
                name="followUpOwner"
                value={owner}
                onChange={e => setOwner(e.target.value)}
                placeholder="Optional username"
                maxLength={128}
              />
            </label>
            <label className="field">
              <span>Due (UTC)</span>
              <Input
                name="followUpDue"
                type="datetime-local"
                value={dueUtc}
                onChange={e => setDueUtc(e.target.value)}
              />
            </label>
            <Button type="submit" size="sm" disabled={saving}>
              <Plus size={13} aria-hidden="true" />
              {saving ? "Adding…" : "Add follow-up"}
            </Button>
          </form>
        )}
      </div>
    </Panel>
  );
}
