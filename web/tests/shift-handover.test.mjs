import test from "node:test";
import assert from "node:assert/strict";
import {
  findDutyCoverage,
  formatHandoverMarkdown,
  summarizeHandover,
} from "../components/kosmos/shift-handover-model.ts";

test("findDutyCoverage resolves current and next UTC slots including midnight wraparound", () => {
  const slots = [
    { hour: 23, primary: "alice", escalation: "bob", escalateAfter: 15 },
    { hour: 0, primary: "charlie", escalation: "dana", escalateAfter: 10 },
  ];
  const midnight = findDutyCoverage(slots, 23);
  assert.equal(midnight.current?.primary, "alice");
  assert.equal(midnight.next?.primary, "charlie");

  const empty = findDutyCoverage(slots, 12);
  assert.equal(empty.current, null);
  assert.equal(empty.next, null);
});

test("summarizeHandover computes unacknowledged, high-priority, checklist-pending, and pipeline counts", () => {
  const summary = summarizeHandover({
    duty: [{ hour: 8, primary: "ops-a", escalation: "lead-a", escalateAfter: 15 }],
    incidents: [
      { id: "1", title: "Core switch flapping", status: "Open", priority: 4, openedAt: "2026-12-26T08:00:00Z", checklist: [] },
      { id: "2", title: "Disk warning", status: "Open", priority: 2, openedAt: "2026-12-26T08:10:00Z", acknowledgedAt: "2026-12-26T08:15:00Z", acknowledgedBy: "ops-a", checklist: ["Triage evidence"] },
      { id: "3", title: "Resolved item", status: "Closed", priority: 4, openedAt: "2026-12-26T07:00:00Z" },
    ],
    totalOpen: 5,
    notices: [{ key: "n1", kind: "Incident awaiting acknowledgement", message: "Core switch flapping", at: "2026-12-26T08:05:00Z" }],
    health: { issues: [{ key: "i1", kind: "Stale feed", message: "Zabbix delayed" }], lastRestore: "2026-12-25T10:00:00Z", auditForwarding: true, notificationForwarding: true, autoTriage: false },
    nowHourUtc: 8,
  });

  assert.equal(summary.openTotal, 5);
  assert.equal(summary.pageOpenCount, 2);
  assert.equal(summary.unacknowledgedCount, 1);
  assert.equal(summary.highPriorityCount, 1);
  assert.equal(summary.incidentsWithoutChecklistCount, 1);
  assert.equal(summary.noticeCount, 1);
  assert.equal(summary.pipelineIssueCount, 1);
  assert.equal(summary.lastRestore, "2026-12-25T10:00:00Z");

  const md = formatHandoverMarkdown(
    summary,
    [{ id: "1", title: "Core switch flapping", status: "Open", priority: 4, openedAt: "2026-12-26T08:00:00Z", checklist: [] }],
    [{ key: "n1", kind: "Incident awaiting acknowledgement", message: "Core switch flapping", at: "2026-12-26T08:05:00Z" }],
    { generatedAtIso: "2026-12-26T08:30:00Z", generatedBy: "ops-a", includeOperatorDetails: true },
  );
  assert.match(md, /# KOSMOS Shift Handover/);
  assert.match(md, /Primary ops-a/);
  assert.match(md, /\[P4\] Core switch flapping/);
  assert.match(md, /Active pipeline issues: 1/);
});
