"use client";

import { useMemo, useState } from "react";
import { Check, ClipboardCopy, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, levels, useRead, type Incident, type Page } from "./api";
import { Fields, Panel, Pill, State } from "./shared";
import type { ViewProps } from "./views";
import {
  formatHandoverMarkdown,
  summarizeHandover,
  type DutySlot,
  type HandoverNotice,
  type PipelineHealthSummary,
} from "./shift-handover-model";
import { NocShiftHandoverBoard } from "./noc-shift-handover-board";

const formatHour = (hour: number) => `${String(hour).padStart(2, "0")}:00 UTC`;

export function ShiftHandoverView({ navigate, revision, user, title }: ViewProps) {
  const canOperate = user.role !== "Viewer";
  const duty = useRead<DutySlot[]>("/operations/duty", revision);
  const openIncidents = useRead<Page<Incident>>("/incidents?status=Open", revision);
  const notices = useRead<HandoverNotice[]>(canOperate ? "/operations/notices" : null, revision);
  const health = useRead<PipelineHealthSummary>(canOperate ? "/operations/health" : null, revision);
  const [copied, setCopied] = useState(false);

  const nowHourUtc = new Date().getUTCHours();
  const incidentItems = useMemo(() => openIncidents.value?.items ?? [], [openIncidents.value]);
  const noticeItems = useMemo(() => (canOperate ? notices.value ?? [] : []), [canOperate, notices.value]);

  const summary = useMemo(
    () =>
      summarizeHandover({
        duty: duty.value ?? [],
        incidents: incidentItems,
        totalOpen: openIncidents.value?.total ?? 0,
        notices: noticeItems,
        health: canOperate ? health.value ?? null : null,
        nowHourUtc,
      }),
    [duty.value, incidentItems, openIncidents.value?.total, noticeItems, canOperate, health.value, nowHourUtc],
  );

  function refreshAll() {
    duty.refresh();
    openIncidents.refresh();
    if (canOperate) {
      notices.refresh();
      health.refresh();
    }
  }

  async function copyBrief() {
    const markdown = formatHandoverMarkdown(summary, incidentItems, noticeItems, {
      generatedAtIso: new Date().toISOString(),
      generatedBy: user.username,
      includeOperatorDetails: canOperate,
    });
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(markdown);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const area = document.createElement("textarea");
        area.value = markdown;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        ok = document.execCommand("copy");
        document.body.removeChild(area);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    }
  }

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || "Shift Handover"}</h1>
          <p>
            {title === "Daily Checklist"
              ? "Review active on-call coverage, open incident checklists, and pipeline readiness."
              : "Consolidate on-call transition, open incident checklists, and operational notices for shift handover."}
          </p>
        </div>
        <div className="actions">
          <Button type="button" size="sm" variant="outline" onClick={() => void copyBrief()}>
            {copied ? <Check size={14} aria-hidden="true" /> : <ClipboardCopy size={14} aria-hidden="true" />}
            {copied ? "Handover brief copied" : "Copy handover brief"}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={refreshAll}>
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      <div className="health-grid" aria-label="Shift handover summary">
        <div>
          <span>On call now</span>
          <strong>{summary.currentDuty?.primary || "Unassigned"}</strong>
          <small>
            {summary.nextDuty
              ? `Next (${formatHour(summary.nextDuty.hour)}): ${summary.nextDuty.primary || "Unassigned"}`
              : "No next UTC slot configured"}
          </small>
        </div>
        <div>
          <span>Open incidents</span>
          <strong>{summary.openTotal.toLocaleString()}</strong>
          <small>
            {summary.unacknowledgedCount} unacknowledged · {summary.highPriorityCount} high/critical
          </small>
        </div>
        <div>
          <span>Checklist pending</span>
          <strong>{summary.incidentsWithoutChecklistCount.toLocaleString()}</strong>
          <small>Open incidents without recorded checklist steps (this page)</small>
        </div>
        <div>
          <span>Pipeline &amp; notices</span>
          <strong>
            {canOperate
              ? summary.pipelineIssueCount === null
                ? "Loading…"
                : summary.pipelineIssueCount === 0
                  ? "Healthy"
                  : `${summary.pipelineIssueCount} issue${summary.pipelineIssueCount === 1 ? "" : "s"}`
              : "Operator view"}
          </strong>
          <small>
            {canOperate
              ? `${summary.noticeCount} active notice${summary.noticeCount === 1 ? "" : "s"}`
              : "Pipeline diagnostics require Operator role"}
          </small>
        </div>
      </div>

      <NocShiftHandoverBoard user={user} revision={revision} navigate={navigate} />

      <div className="detail-grid">
        <Panel
          title="Open incidents & checklist readiness"
          action={
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("incidents", { status: "Open" })}>
              All open incidents
            </Button>
          }
        >
          {!openIncidents.value ? (
            <State error={openIncidents.error} retry={openIncidents.refresh}>
              Loading open incidents…
            </State>
          ) : !incidentItems.length ? (
            <State>No open incidents requiring shift handover.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Incident</th>
                    <th>Priority</th>
                    <th>Acknowledgement</th>
                    <th>Checklist</th>
                    <th>Opened</th>
                  </tr>
                </thead>
                <tbody>
                  {incidentItems.map(item => {
                    const steps = item.checklist?.length ?? 0;
                    return (
                      <tr key={item.id}>
                        <td>
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => navigate("incident", { id: item.id })}
                          >
                            {item.title}
                          </button>
                          <div className="muted">{item.owner || "Unassigned"}</div>
                        </td>
                        <td>
                          <Pill tone={item.priority >= 3 ? "high" : undefined}>{levels[item.priority] || `P${item.priority}`}</Pill>
                        </td>
                        <td>
                          {item.acknowledgedAt ? (
                            <span>{item.acknowledgedBy || "Acknowledged"}</span>
                          ) : (
                            <Pill tone="medium">Unacknowledged</Pill>
                          )}
                        </td>
                        <td>
                          {steps > 0 ? (
                            <Pill tone="healthy">{steps} done</Pill>
                          ) : (
                            <Pill tone="medium">No steps done</Pill>
                          )}
                        </td>
                        <td>{date(item.openedAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <div className="stack">
          <Panel
            title="On-call transition"
            action={
              <Button type="button" size="sm" variant="outline" onClick={() => navigate("operations", { tab: "On call" })}>
                Full schedule
              </Button>
            }
          >
            {!duty.value ? (
              <State error={duty.error} retry={duty.refresh}>
                Loading on-call schedule…
              </State>
            ) : !duty.value.length ? (
              <State>No on-call coverage hours are configured.</State>
            ) : (
              <Fields
                entries={[
                  [
                    "Current shift",
                    summary.currentDuty
                      ? `${formatHour(summary.currentDuty.hour)} · ${summary.currentDuty.primary || "Unassigned"}`
                      : "No slot for current UTC hour",
                  ],
                  ["Escalation contact", summary.currentDuty?.escalation || "None"],
                  [
                    "Next shift",
                    summary.nextDuty
                      ? `${formatHour(summary.nextDuty.hour)} · ${summary.nextDuty.primary || "Unassigned"}`
                      : "No slot for next UTC hour",
                  ],
                ]}
              />
            )}
          </Panel>

          {canOperate && (
            <Panel
              title="Pipeline & notices"
              action={
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => navigate("operations", { tab: "Pipeline health" })}
                >
                  Pipeline health
                </Button>
              }
            >
              {!health.value ? (
                <State error={health.error} retry={health.refresh}>
                  Loading pipeline health…
                </State>
              ) : (
                <div className="stack">
                  <Fields
                    entries={[
                      ["Active pipeline issues", String(health.value.issues.length)],
                      ["Last verified restore", date(health.value.lastRestore)],
                      ["Operations notices", String(noticeItems.length)],
                    ]}
                  />
                  {noticeItems.length > 0 ? (
                    <div className="ops-list">
                      {noticeItems.slice(0, 5).map(notice => (
                        <article key={notice.key}>
                          <h3>
                            {notice.kind} {notice.severity != null && <Pill>{levels[notice.severity]}</Pill>}
                          </h3>
                          <p>{notice.message}</p>
                          <small>{date(notice.at)}</small>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <State>No active operations notices.</State>
                  )}
                </div>
              )}
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
