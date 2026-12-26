import assert from "node:assert/strict";
import { test } from "node:test";
import { planSync, taskStatus } from "../scripts/check.mjs";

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
  const approved = { state: "OPEN", isDraft: false, reviewDecision: "APPROVED", mergeStateStatus: "CLEAN" };
  assert.equal(taskStatus(open, [], {}, [], [{ ...approved, evidence: { ci: "Passed" } }]), "Ready to Merge");
  assert.equal(taskStatus(open, [], {}, [], [{ ...approved, evidence: { ci: "Failed (failure)" } }]), "In Review");
  assert.equal(taskStatus(open, [], {}, ["blocked-by"], [{ ...approved, evidence: { ci: "Passed" } }]), "Blocked");
  assert.equal(taskStatus(open, [], {}, [], [{ ...approved, isDraft: true, evidence: { ci: "Passed" } }]), "In Progress");
});
