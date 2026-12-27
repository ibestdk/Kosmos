import test from "node:test";
import assert from "node:assert/strict";
import { nocGroups, nocPages } from "../components/kosmos/noc-routes.ts";

test("all 101 NOC menu entries have live destinations with zero Planned placeholders", () => {
  assert.equal(nocGroups.length, 17);
  assert.equal(nocPages.length, 101);
  const planned = nocPages.filter(page => !page.destination);
  assert.deepEqual(planned.map(p => p.title), [], "Expected zero Planned NOC routes remaining");
  const uniquePaths = new Set(nocPages.map(p => p.path));
  assert.equal(uniquePaths.size, nocPages.length, "Every NOC page must have a unique route path");
});
