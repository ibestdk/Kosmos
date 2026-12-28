import test from "node:test";
import assert from "node:assert/strict";
import { fitLinearRegression, formatDaysToFull } from "../components/kosmos/noc-capacity-forecast-model.ts";

test("fitLinearRegression predicts positive slope, days-to-90%, and critical risk", () => {
  const pts = [
    { x: 0, y: 60 },
    { x: 2, y: 66 },
    { x: 4, y: 72 },
    { x: 6, y: 78 },
  ];
  const res = fitLinearRegression(pts);
  assert.equal(res.slopePerDay, 3);
  assert.equal(res.daysTo90, 4);
  assert.equal(res.daysTo100, 8);
  assert.equal(res.projected7d, 99);
  assert.equal(res.projected30d, 100);
  assert.equal(res.risk, "Critical");
});

test("fitLinearRegression marks flat or declining utilization as Stable with null daysTo90", () => {
  const pts = [
    { x: 0, y: 45 },
    { x: 5, y: 44 },
    { x: 10, y: 42 },
  ];
  const res = fitLinearRegression(pts);
  assert.equal(res.daysTo90, null);
  assert.equal(res.daysTo100, null);
  assert.equal(res.risk, "Stable");
  assert.equal(formatDaysToFull(res.daysTo90), "Stable (>1y)");
  assert.equal(formatDaysToFull(0), "At threshold");
  assert.equal(formatDaysToFull(12), "12d");
});
