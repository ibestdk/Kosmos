import assert from "node:assert/strict";
import { test } from "node:test";
import { planSync, reconcileIssueClosure, recordedReview, report, taskStatus } from "../scripts/check.mjs";

const text = ["Dependencies", "Blocker", "Branch", "Worktree", "Pull Request", "CI/CD", "Last Activity", "Next Action"];
const fields = [
  { name: "Status", id: "status", dataType: "SINGLE_SELECT", options: [{ name: "Ready", id: "ready" }] },
  { name: "Agent", id: "agent", dataType: "SINGLE_SELECT", options: [{ name: "Codex Plus", id: "plus" }] },
  { name: "Priority", id: "priority", dataType: "SINGLE_SELECT", options: [{ name: "P1", id: "p1" }] },
  ...text.map(name => ({ name, id: name, dataType: "TEXT" })),
];
const task = { id: "issue-node", fields: { Status: "Ready", Agent: "Codex Plus", Branch: "codex/example" } };
const persisted = (nodes, isArchived = false) => ({
  id: "board-item", content: { id: task.id }, isArchived, fieldValues: { nodes },
});

test("adds a GitHub content ID once and plans no writes after the same values are saved", () => {
  const first = planSync(fields, [], [task, task]);
  assert.equal(first.length, 1);
  assert.equal(first[0].contentId, task.id);
  assert.equal(first[0].itemId, undefined);
  const saved = first[0].writes.map(([id, type, value]) => ({ field: { id }, [type === "text" ? "text" : "optionId"]: value }));
  assert.deepEqual(planSync(fields, [persisted(saved)], [task]), []);
});

test("updates or clears only managed fields and leaves archived items unchanged", () => {
  const old = persisted([
    { field: { id: "status" }, optionId: "ready" },
    { field: { id: "agent" }, optionId: "plus" },
    { field: { id: "Branch" }, text: "obsolete" },
    { field: { id: "Target Date" }, date: "2027-01-05" },
    { field: { id: "Worktree" }, text: "manually recorded worktree" },
  ]);
  const row = { ...task, fields: { ...task.fields, Branch: "" } };
  assert.deepEqual(planSync(fields, [old], [row]), [{
    contentId: task.id, itemId: old.id, writes: [["Branch", "text", ""]],
  }]);
  assert.deepEqual(planSync(fields, [{ ...old, isArchived: true }], [row]), []);
});

test("rejects an invalid project field type or missing choice before application", () => {
  assert.throws(() => planSync(fields.filter(field => field.name !== "Worktree"), [], [task]), /Worktree/);
  assert.throws(() => planSync(fields, [], [{ ...task, fields: { Status: "Unknown" } }]), /Unknown/);
});

test("blocked or failed checks never appear ready to merge", () => {
  const open = { state: "OPEN" };
  const approved = { state: "OPEN", isDraft: false, review: { decision: "APPROVED" }, mergeStateStatus: "CLEAN" };
  assert.equal(taskStatus(open, [], {}, [], [{ ...approved, evidence: { ci: "Passed" } }]), "Ready to Merge");
  assert.equal(taskStatus(open, [], {}, [], [{ ...approved, evidence: { ci: "Failed (failure)" } }]), "In Review");
  assert.equal(taskStatus(open, [], {}, ["blocked-by"], [{ ...approved, evidence: { ci: "Passed" } }]), "Blocked");
  assert.equal(taskStatus(open, [], {}, [], [{ ...approved, isDraft: true, evidence: { ci: "Passed" } }]), "In Progress");
});

const head = "a".repeat(40);
const nextHead = "b".repeat(40);
const reviewNote = (commit, status, authorAssociation = "OWNER") => ({
  authorAssociation,
  body: `Lead review\r\n\r\n<!-- kosmos-review -->\r\nHead: ${commit}\r\nStatus: ${status}\r\n<!-- /kosmos-review -->`,
});
const issue = { state: "OPEN" };
const cleanPr = { state: "OPEN", isDraft: false, mergeStateStatus: "CLEAN", evidence: { ci: "Passed" } };

test("preserves a current-head change request and drops it when the head changes", () => {
  const comments = [
    reviewNote(head, "Changes Requested"),
    reviewNote(head, "In Review", "NONE"),
    reviewNote(nextHead, "In Review"),
  ];
  const current = { ...cleanPr, review: { recorded: recordedReview(head, comments) } };
  const updated = { ...cleanPr, review: { recorded: recordedReview(nextHead, comments) } };
  assert.equal(taskStatus(issue, [], {}, [], [current]), "Changes Requested");
  assert.equal(taskStatus(issue, [], {}, [], [updated]), "In Review");
  assert.equal(recordedReview("c".repeat(40), comments), undefined);
  assert.equal(recordedReview(head, [...comments, reviewNote(head, "In Review")]), "In Review");
});

test("review comments never confer approval and cannot clear formal changes requested", () => {
  assert.equal(recordedReview(head, [reviewNote(head, "Ready to Merge")]), undefined);
  assert.equal(taskStatus(issue, [], {}, [], [{ ...cleanPr, reviewDecision: "APPROVED" }]), "In Review");
  assert.equal(taskStatus(issue, [], {}, [], [{
    ...cleanPr, review: { decision: "CHANGES_REQUESTED", recorded: "In Review" },
  }]), "Changes Requested");
  assert.equal(taskStatus(issue, [], {}, [], [{
    ...cleanPr, isDraft: true, review: { recorded: "Changes Requested" },
  }]), "Changes Requested");
});

test("an integration-only dependency allows work but blocks readiness", () => {
  const progress = { Status: "In Progress", "Dependency gate": "Integration" };
  assert.equal(taskStatus(issue, [], progress, ["upstream"], []), "In Progress");
  const approved = { ...cleanPr, review: { decision: "APPROVED" } };
  assert.equal(taskStatus(issue, [], progress, ["upstream"], [approved]), "In Review");
  assert.equal(taskStatus(issue, [], progress, [], [approved]), "Ready to Merge");
  assert.equal(taskStatus(issue, ["status:blocked"], progress, ["upstream"], [approved]), "Blocked");
});

test("repeated sync leaves a saved current-head review status intact", () => {
  const schema = fields.map(field => field.name === "Status"
    ? { ...field, options: [...field.options, { name: "Changes Requested", id: "changes" }] } : field);
  const pr = { ...cleanPr, review: { recorded: recordedReview(head, [reviewNote(head, "Changes Requested")]) } };
  const row = { ...task, fields: { Status: taskStatus(issue, [], {}, [], [pr]) } };
  const saved = persisted([{ field: { id: "status" }, optionId: "changes" }]);
  assert.deepEqual(planSync(schema, [saved], [row, row]), []);
  assert.deepEqual(planSync(schema, [saved], [row]), []);
});

test("reads canonical and Markdown progress fields only from trusted reports", () => {
  const parsed = report({
    authorAssociation: "OWNER",
    body: "<!-- kosmos-status -->\nStatus: Ready\nWorktree: Existing\n<!-- /kosmos-status -->",
    comments: { nodes: [
      { authorAssociation: "MEMBER", body: [
        "<!-- kosmos-status -->", "- **Status:** In Progress", "- **Branch**: feature/noc-example",
        "* Next Action: Recheck the fixture", "+ Dependency gate: Integration",
        "- Agent: Ignored", "- Prefix status: Blocked", "<!-- /kosmos-status -->",
      ].join("\r\n") },
      { authorAssociation: "NONE", body: "<!-- kosmos-status -->\n- Status: Blocked\n<!-- /kosmos-status -->" },
    ] },
  });
  assert.deepEqual(parsed, {
    Status: "In Progress", Worktree: "Existing", Branch: "feature/noc-example",
    "Next action": "Recheck the fixture", "Dependency gate": "Integration",
  });
});

const beforeMerge = { id: "issue-node", state: "OPEN", updatedAt: "2026-12-27T16:31:00Z" };
const closingPr = {
  state: "MERGED", baseRefName: "main", mergedAt: "2026-12-27T16:33:31Z",
  closingIssuesReferences: { nodes: [{ id: beforeMerge.id }] },
};

test("an interleaved merge preserves the existing review status until closure is visible", () => {
  const first = reconcileIssueClosure(beforeMerge, [closingPr], id => {
    assert.equal(id, beforeMerge.id);
    return beforeMerge;
  });
  assert.equal(first.pending, true);
  const schema = fields.map(field => field.name === "Status"
    ? { ...field, options: [...field.options, { name: "In Review", id: "review" }, { name: "Done", id: "done" }] } : field);
  const saved = persisted([{ field: { id: "status" }, optionId: "review" }]);
  assert.deepEqual(planSync(schema, [saved], [{ ...task, fields: {} }]), []);

  const after = reconcileIssueClosure(beforeMerge, [closingPr],
    () => ({ state: "CLOSED", updatedAt: closingPr.mergedAt }));
  assert.equal(after.pending, false);
  const row = { ...task, fields: { Status: taskStatus(after.issue, [], {}, [], [closingPr]) } };
  assert.deepEqual(planSync(schema, [saved], [row])[0].writes, [["status", "singleSelectOptionId", "done"]]);
  assert.deepEqual(planSync(schema, [persisted([{ field: { id: "status" }, optionId: "done" }])], [row]), []);
});

test("a tracking link, non-main merge, or later reopened issue leaves the issue state authoritative", () => {
  const check = (issue, pr) => {
    const result = reconcileIssueClosure(issue, [pr], () => assert.fail("Unexpected issue refresh"));
    assert.deepEqual(result, { issue, pending: false });
  };
  check(beforeMerge, { ...closingPr, closingIssuesReferences: { nodes: [] } });
  check(beforeMerge, { ...closingPr, baseRefName: "preview" });
  check({ ...beforeMerge, updatedAt: "2026-12-27T16:35:00Z" }, closingPr);
});
