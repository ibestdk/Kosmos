import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTelemetryCharts,
  buildTelemetryWindow,
  formatLatencyMs,
  formatPacketLossPct,
  seriesLabel,
  TELEMETRY_RANGES,
} from "../components/kosmos/latency-loss-model.ts";

test("all range presets stay strictly within 500 UTC buckets and 7 days", () => {
  const anchor = Date.parse("2026-12-26T16:03:00Z");
  for (const preset of TELEMETRY_RANGES) {
    assert.ok(preset.hours <= 168);
    const w = buildTelemetryWindow(preset, anchor);
    const buckets = (Date.parse(w.until) - Date.parse(w.from)) / (w.bucketMinutes * 60_000);
    assert.ok(buckets <= 500, `${preset.id} exceeded 500 buckets: ${buckets}`);
  }
});

test("formatters distinguish measured zero from absent and unavailable multi-window loss", () => {
  assert.equal(formatLatencyMs(0), "0.0 ms");
  assert.equal(formatLatencyMs(12.5), "12.5 ms");
  assert.equal(formatLatencyMs(null), "No sample");
  assert.equal(formatPacketLossPct(0, false), "0.0%");
  assert.equal(formatPacketLossPct(100, false), "100.0%");
  assert.equal(formatPacketLossPct(null, false), "No sample");
  assert.equal(formatPacketLossPct(null, true), "Unavailable (multiple windows)");
});

test("buildTelemetryCharts preserves measured 0% loss, omits absent gaps and multi-loss unavailable buckets, and keeps series separate", () => {
  const response = {
    asset: { id: "a1", name: "edge-bkk", site: "HQ", environment: "prod", status: "Healthy" },
    from: "2026-12-26T10:00:00Z",
    until: "2026-12-26T10:04:00Z",
    bucketMinutes: 1,
    bucketCount: 4,
    maxBuckets: 500,
    maxWindowDays: 7,
    latencyAggregation: "mean-of-window-averages",
    packetLossAggregation: "raw-single-sample-only",
    truncated: false,
    series: [
      {
        probe: "proxy-bkk",
        target: "192.0.2.10",
        sourceKeys: ["icmppingsec[192.0.2.10,4,1000,56,500,avg]", "icmppingloss[192.0.2.10,4,1000,56,500]"],
        latestLatencyMs: 12.5,
        latestLatencyAt: "2026-12-26T10:00:00Z",
        latestPacketLossPct: 100,
        latestPacketLossAt: "2026-12-26T10:01:00Z",
        totalLatencySamples: 1,
        totalPacketLossSamples: 4,
        buckets: [
          { start: "2026-12-26T10:00:00Z", end: "2026-12-26T10:01:00Z", latencyMs: 12.5, latencySamples: 1, packetLossPct: 0, packetLossSamples: 1, packetLossUnavailable: false },
          { start: "2026-12-26T10:01:00Z", end: "2026-12-26T10:02:00Z", latencyMs: null, latencySamples: 0, packetLossPct: 100, packetLossSamples: 1, packetLossUnavailable: false },
          { start: "2026-12-26T10:02:00Z", end: "2026-12-26T10:03:00Z", latencyMs: null, latencySamples: 0, packetLossPct: null, packetLossSamples: 0, packetLossUnavailable: false },
          { start: "2026-12-26T10:03:00Z", end: "2026-12-26T10:04:00Z", latencyMs: null, latencySamples: 0, packetLossPct: null, packetLossSamples: 2, packetLossUnavailable: true },
        ],
      },
    ],
  };

  const built = buildTelemetryCharts(response);
  assert.equal(seriesLabel(response.series[0]), "proxy-bkk · 192.0.2.10");
  assert.equal(built.latencyChart?.rows.length, 1);
  assert.equal(built.latencyChart?.rows[0].value, 12.5);
  assert.equal(built.packetLossChart?.rows.length, 2);
  assert.deepEqual(built.packetLossChart?.rows.map(r => r.value), [0, 100]);
  assert.equal(built.unavailableLossBuckets, 1);
  assert.equal(built.gapBuckets, 1);
});
