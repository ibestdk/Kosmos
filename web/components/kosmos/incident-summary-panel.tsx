"use client";

import { useMemo } from "react";
import type { Incident } from "./api";
import { Panel } from "./shared";
import { computeIncidentReviewStats, formatHours } from "./incident-analytics";

export function IncidentSummaryPanel({
  items,
  total,
  mode,
}: {
  items: Incident[];
  total: number;
  mode: "report" | "review" | "analysis";
}) {
  const stats = useMemo(() => computeIncidentReviewStats(items, total), [items, total]);
  const title =
    mode === "review"
      ? "Post-incident review summary"
      : mode === "analysis"
        ? "Investigation readiness"
        : "Incident report summary";

  return (
    <Panel title={title} action={<span className="muted">Metrics use this page only ({stats.pageCount} of {stats.totalMatching})</span>}>
      <div className="health-grid" aria-label={title}>
        <div>
          <span>Matching incidents</span>
          <strong>{stats.totalMatching.toLocaleString()}</strong>
          <small>Total across pages · {stats.highAndCriticalCount} high / critical on this page</small>
        </div>
        <div>
          <span>Mean time to acknowledge</span>
          <strong>{formatHours(stats.meanTimeToAcknowledgeHours)}</strong>
          <small>{stats.acknowledgedCount} acknowledged on page</small>
        </div>
        <div>
          <span>Mean time to resolve</span>
          <strong>{formatHours(stats.meanTimeToResolveHours)}</strong>
          <small>{stats.completedCount} completed on page</small>
        </div>
        <div>
          <span>Resolution documented</span>
          <strong>
            {stats.resolutionCoveragePct === null ? "No completed" : `${stats.resolutionCoveragePct.toFixed(0)}%`}
          </strong>
          <small>
            {stats.completedCount
              ? `${stats.resolutionDocumentedCount} / ${stats.completedCount}${stats.missingResolutionCount > 0 ? ` · ${stats.missingResolutionCount} missing` : ""}`
              : "Close incidents to track"}
          </small>
        </div>
        <div>
          <span>AI triage reviewed</span>
          <strong>{stats.aiReviewedCount}</strong>
          <small>
            {stats.aiReviewedCount
              ? `${stats.aiApprovedCount} approved · ${stats.aiRejectedCount} rejected`
              : "No reviewed AI analyses on page"}
          </small>
        </div>
      </div>
    </Panel>
  );
}
