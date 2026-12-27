import type { Metrics } from "./api";

export type ChartPoint = { bucket: string | null; label: string; value: number };
export type MetricChartData = { start: string; end: string; step: number; rows: ChartPoint[] };

export type AssetMetricsSummary = {
  latest: Metrics | null;
  sampleCount: number;
  windowStart: string | null;
  windowEnd: string | null;
  utilization: MetricChartData | null;
  network: MetricChartData | null;
};

type TimedMetric = Metrics & { timeMs: number };

const MINUTE_MS = 60_000;

export function chooseMetricStepMinutes(spanMs: number): number {
  const spanMinutes = Math.max(1, spanMs / MINUTE_MS);
  if (spanMinutes <= 30) return 1;
  if (spanMinutes <= 120) return 5;
  if (spanMinutes <= 1_440) return 30;
  if (spanMinutes <= 4_320) return 120;
  if (spanMinutes <= 10_080) return 240;
  return Math.max(360, Math.ceil(spanMinutes / 60));
}

function round(value: number, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function buildAssetMetricCharts(samples: Metrics[]): AssetMetricsSummary {
  const timed: TimedMetric[] = [];
  for (const sample of samples) {
    const timeMs = Date.parse(sample.occurredAt);
    if (Number.isFinite(timeMs)) timed.push({ ...sample, timeMs });
  }
  if (!timed.length) {
    return { latest: null, sampleCount: 0, windowStart: null, windowEnd: null, utilization: null, network: null };
  }

  timed.sort((a, b) => a.timeMs - b.timeMs);
  const first = timed[0];
  const latest = timed[timed.length - 1];
  const step = chooseMetricStepMinutes(latest.timeMs - first.timeMs);
  const stepMs = step * MINUTE_MS;

  const firstBucket = Math.floor(first.timeMs / stepMs) * stepMs;
  const lastBucket = Math.floor(latest.timeMs / stepMs) * stepMs;
  // Ensure at least two buckets on the axis so TimeChart renders a valid horizontal scale for a single sample.
  const startMs = firstBucket === lastBucket ? lastBucket - stepMs : firstBucket;
  const endMs = lastBucket;

  const accumulators = new Map<string, { bucketIso: string; label: string; sum: number; count: number }>();
  const addPoint = (bucketMs: number, label: string, value: number | null | undefined) => {
    if (value == null || !Number.isFinite(value)) return;
    const bucketIso = new Date(bucketMs).toISOString();
    const key = bucketIso + "|" + label;
    const entry = accumulators.get(key) ?? { bucketIso, label, sum: 0, count: 0 };
    entry.sum += value;
    entry.count += 1;
    accumulators.set(key, entry);
  };

  for (const sample of timed) {
    const bucketMs = Math.floor(sample.timeMs / stepMs) * stepMs;
    addPoint(bucketMs, "CPU", sample.cpu);
    addPoint(bucketMs, "RAM", sample.ram);
    addPoint(bucketMs, "Disk", sample.disk);
    if (sample.networkBps != null && Number.isFinite(sample.networkBps)) {
      addPoint(bucketMs, "Network", sample.networkBps / 1_000_000);
    }
  }

  const utilizationRows: ChartPoint[] = [];
  const networkRows: ChartPoint[] = [];
  for (const entry of accumulators.values()) {
    const point: ChartPoint = {
      bucket: entry.bucketIso,
      label: entry.label,
      value: round(entry.sum / entry.count, 2),
    };
    if (entry.label === "Network") networkRows.push(point);
    else utilizationRows.push(point);
  }

  const start = new Date(startMs).toISOString();
  const end = new Date(endMs).toISOString();

  return {
    latest,
    sampleCount: timed.length,
    windowStart: first.occurredAt,
    windowEnd: latest.occurredAt,
    utilization: utilizationRows.length ? { start, end, step, rows: utilizationRows } : null,
    network: networkRows.length ? { start, end, step, rows: networkRows } : null,
  };
}
