import type { Incident } from "./api";

export type IncidentReviewStats = {
  totalMatching: number;
  pageCount: number;
  completedCount: number;
  acknowledgedCount: number;
  meanTimeToAcknowledgeHours: number | null;
  meanTimeToResolveHours: number | null;
  resolutionDocumentedCount: number;
  resolutionCoveragePct: number | null;
  missingResolutionCount: number;
  aiReviewedCount: number;
  aiApprovedCount: number;
  aiRejectedCount: number;
  highAndCriticalCount: number;
};

const HOUR_MS = 3_600_000;

function validDurationHours(start?: string | null, end?: string | null): number | null {
  if (!start || !end) return null;
  const s = Date.parse(start);
  const e = Date.parse(end);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return null;
  return (e - s) / HOUR_MS;
}

export function computeIncidentReviewStats(items: Incident[], totalMatching: number): IncidentReviewStats {
  const ackHours: number[] = [];
  const resolveHours: number[] = [];
  let completedCount = 0;
  let resolutionDocumentedCount = 0;
  let missingResolutionCount = 0;
  let aiReviewedCount = 0;
  let aiApprovedCount = 0;
  let aiRejectedCount = 0;
  let highAndCriticalCount = 0;

  for (const item of items) {
    if (item.priority >= 3) highAndCriticalCount++;

    const ack = validDurationHours(item.openedAt, item.acknowledgedAt);
    if (ack !== null) ackHours.push(ack);

    if (item.closedAt) {
      completedCount++;
      const res = validDurationHours(item.openedAt, item.closedAt);
      if (res !== null) resolveHours.push(res);
      if (item.resolution?.trim()) resolutionDocumentedCount++;
      else missingResolutionCount++;
    }

    if (item.analysisDecision) {
      aiReviewedCount++;
      if (item.analysisDecision === "Approved") aiApprovedCount++;
      else if (item.analysisDecision === "Rejected") aiRejectedCount++;
    }
  }

  const avg = (values: number[]) =>
    values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

  return {
    totalMatching,
    pageCount: items.length,
    completedCount,
    acknowledgedCount: ackHours.length,
    meanTimeToAcknowledgeHours: avg(ackHours),
    meanTimeToResolveHours: avg(resolveHours),
    resolutionDocumentedCount,
    resolutionCoveragePct: completedCount ? (100 * resolutionDocumentedCount) / completedCount : null,
    missingResolutionCount,
    aiReviewedCount,
    aiApprovedCount,
    aiRejectedCount,
    highAndCriticalCount,
  };
}

export function formatHours(value: number | null): string {
  if (value === null) return "No data";
  if (value < 1) return `${Math.round(value * 60)} min`;
  return `${value.toFixed(1)} hours`;
}
