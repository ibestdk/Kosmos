import assert from "node:assert/strict";
import test from "node:test";
import { buildAssetMetricCharts, chooseMetricStepMinutes } from "../components/kosmos/asset-metrics-series.ts";

test("handles empty or invalid metric timestamps cleanly", () => {
  const empty = buildAssetMetricCharts([]);
  assert.equal(empty.latest, null);
  assert.equal(empty.sampleCount, 0);
  assert.equal(empty.utilization, null);
  assert.equal(empty.network, null);

  const invalid = buildAssetMetricCharts([{ occurredAt: "not-a-date", cpu: 50 }]);
  assert.equal(invalid.latest, null);
  assert.equal(invalid.sampleCount, 0);
});

test("buckets CPU, RAM, Disk and Network throughput and preserves missing fields as absent", () => {
  const summary = buildAssetMetricCharts([
    { occurredAt: "2026-12-26T15:30:00Z", cpu: 60, ram: 70, disk: 40, networkBps: 50_000_000 },
    { occurredAt: "2026-12-26T15:05:00Z", cpu: 40, ram: null, disk: 40, networkBps: 30_000_000 },
    { occurredAt: "2026-12-26T15:00:00Z", cpu: 20, ram: 50, disk: 40, networkBps: 10_000_000 },
  ]);

  assert.equal(summary.sampleCount, 3);
  assert.equal(summary.latest?.occurredAt, "2026-12-26T15:30:00Z");
  assert.ok(summary.utilization);
  assert.ok(summary.network);
  assert.equal(summary.utilization.step, 1);

  const ramAt1505 = summary.utilization.rows.find(r => r.bucket === "2026-12-26T15:05:00.000Z" && r.label === "RAM");
  assert.equal(ramAt1505, undefined);

  const netAt1530 = summary.network.rows.find(r => r.bucket === "2026-12-26T15:30:00.000Z");
  assert.equal(netAt1530?.value, 50);
});

test("expands window for a single sample so TimeChart renders a valid axis", () => {
  const summary = buildAssetMetricCharts([
    { occurredAt: "2026-12-26T15:00:00Z", cpu: 12.5, ram: 42, disk: 33, networkBps: null },
  ]);

  assert.equal(summary.sampleCount, 1);
  assert.ok(summary.utilization);
  assert.equal(summary.network, null);
  assert.ok(Date.parse(summary.utilization.start) < Date.parse(summary.utilization.end));
});

test("selects adaptive bucket step sizes across short and multi-week spans", () => {
  assert.equal(chooseMetricStepMinutes(10 * 60_000), 1);
  assert.equal(chooseMetricStepMinutes(90 * 60_000), 5);
  assert.equal(chooseMetricStepMinutes(12 * 3_600_000), 30);
  assert.equal(chooseMetricStepMinutes(48 * 3_600_000), 120);
  assert.equal(chooseMetricStepMinutes(5 * 86_400_000), 240);
  assert.ok(chooseMetricStepMinutes(30 * 86_400_000) >= 720);
});
