import test from "node:test";
import assert from "node:assert/strict";
import { buildSideBySideRows, computeLineDiff } from "../components/kosmos/noc-config-diff-model.ts";

test("computeLineDiff detects added, removed, and unchanged lines accurately", () => {
  const before = "hostname core-sw-01\ninterface eth0\n switchport vlan 100\nend";
  const after = "hostname core-sw-01\ninterface eth0\n switchport vlan 200\n spanning-tree portfast\nend";
  const diff = computeLineDiff(before, after);
  assert.equal(diff.identical, false);
  assert.equal(diff.unchanged, 3);
  assert.equal(diff.removed, 1);
  assert.equal(diff.added, 2);
  assert(diff.rows.some(r => r.kind === "remove" && r.text.includes("vlan 100")));
  assert(diff.rows.some(r => r.kind === "add" && r.text.includes("vlan 200")));
  assert(diff.rows.some(r => r.kind === "add" && r.text.includes("portfast")));

  const split = buildSideBySideRows(diff.rows);
  assert(split.some(r => r.leftKind === "remove" && r.rightKind === "add"));
});

test("computeLineDiff reports identical configs with zero drift", () => {
  const cfg = "hostname gw-01\nip route 0.0.0.0/0 10.0.0.1";
  const diff = computeLineDiff(cfg, cfg);
  assert.equal(diff.identical, true);
  assert.equal(diff.added, 0);
  assert.equal(diff.removed, 0);
  assert.equal(diff.unchanged, 2);
});
