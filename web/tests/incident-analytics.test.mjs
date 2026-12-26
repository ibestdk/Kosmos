import assert from "node:assert/strict";
import test from "node:test";
import { computeIncidentReviewStats, formatHours } from "../components/kosmos/incident-analytics.ts";

test("computes MTTA, MTTR, resolution coverage, and AI review counts accurately", () => {
  const stats = computeIncidentReviewStats(
    [
      {
        id: "i1",
        title: "Database failover",
        status: "Closed",
        priority: 4,
        openedAt: "2026-12-26T10:00:00Z",
        acknowledgedAt: "2026-12-26T10:30:00Z",
        closedAt: "2026-12-26T12:00:00Z",
        resolution: "Failed over primary node and verified replication.",
        analysisDecision: "Approved",
        demo: false,
      },
      {
        id: "i2",
        title: "Firewall burst",
        status: "Closed",
        priority: 2,
        openedAt: "2026-12-26T12:00:00Z",
        acknowledgedAt: "2026-12-26T12:30:00Z",
        closedAt: "2026-12-26T16:00:00Z",
        resolution: "   ",
        analysisDecision: "Rejected",
        demo: false,
      },
    ],
    12,
  );

  assert.equal(stats.totalMatching, 12);
  assert.equal(stats.pageCount, 2);
  assert.equal(stats.completedCount, 2);
  assert.equal(stats.meanTimeToAcknowledgeHours, 0.5);
  assert.equal(stats.meanTimeToResolveHours, 3);
  assert.equal(stats.resolutionDocumentedCount, 1);
  assert.equal(stats.missingResolutionCount, 1);
  assert.equal(stats.resolutionCoveragePct, 50);
  assert.equal(stats.aiReviewedCount, 2);
  assert.equal(stats.aiApprovedCount, 1);
  assert.equal(stats.aiRejectedCount, 1);
  assert.equal(stats.highAndCriticalCount, 1);
  assert.equal(formatHours(0.5), "30 min");
  assert.equal(formatHours(3), "3.0 hours");
  assert.equal(formatHours(null), "No data");
});

test("handles empty incident list without NaN", () => {
  const stats = computeIncidentReviewStats([], 0);
  assert.equal(stats.meanTimeToAcknowledgeHours, null);
  assert.equal(stats.meanTimeToResolveHours, null);
  assert.equal(stats.resolutionCoveragePct, null);
});
