import test from "node:test";
import assert from "node:assert/strict";
import {
  canMarkReadyForReview,
  isFollowUpOverdue,
  reviewStateLabel,
  summarizeFollowUps,
} from "../components/kosmos/soc-incident-followups-model.ts";

test("canMarkReadyForReview requires Closed status and non-empty resolution", () => {
  assert.equal(canMarkReadyForReview("Open", "Fixed"), false);
  assert.equal(canMarkReadyForReview("Closed", "   "), false);
  assert.equal(canMarkReadyForReview("Closed", "Root cause mitigated"), true);
  assert.equal(reviewStateLabel("ReadyForReview"), "Ready for review");
  assert.equal(reviewStateLabel("Reviewed"), "Reviewed");
  assert.equal(reviewStateLabel("None"), "Not started");
});

test("summarizeFollowUps counts open, in-progress, completed, and overdue items accurately", () => {
  const now = Date.parse("2026-12-28T12:00:00Z");
  const items = [
    { id: "1", incidentId: "i1", title: "Overdue open", status: "Open", dueAt: "2026-12-28T09:00:00Z", createdBy: "op", createdAt: "2026-12-27T00:00:00Z", updatedAt: "2026-12-27T00:00:00Z" },
    { id: "2", incidentId: "i1", title: "Active future", status: "InProgress", dueAt: "2026-12-29T00:00:00Z", createdBy: "op", createdAt: "2026-12-27T00:00:00Z", updatedAt: "2026-12-27T00:00:00Z" },
    { id: "3", incidentId: "i1", title: "Done past due", status: "Completed", dueAt: "2026-12-27T00:00:00Z", createdBy: "op", createdAt: "2026-12-27T00:00:00Z", updatedAt: "2026-12-28T00:00:00Z" },
  ];
  assert.equal(isFollowUpOverdue(items[0], now), true);
  assert.equal(isFollowUpOverdue(items[1], now), false);
  assert.equal(isFollowUpOverdue(items[2], now), false);
  assert.deepEqual(summarizeFollowUps(items, now), { total: 3, open: 1, inProgress: 1, completed: 1, overdue: 1 });
});
