export type TelemetryBucket = {
  start: string;
  end: string;
  latencyMs: number | null;
  latencySamples: number;
  packetLossPct: number | null;
  packetLossSamples: number;
  packetLossUnavailable: boolean;
};

export type TelemetrySeries = {
  probe: string | null;
  target: string | null;
  sourceKeys: string[];
  latestLatencyMs: number | null;
  latestLatencyAt: string | null;
  latestPacketLossPct: number | null;
  latestPacketLossAt: string | null;
  totalLatencySamples: number;
  totalPacketLossSamples: number;
  buckets: TelemetryBucket[];
};

export type AssetTelemetryResponse = {
  asset: {
    id: string;
    name: string;
    site: string;
    environment: string;
    status: string;
  };
  from: string;
  until: string;
  bucketMinutes: number;
  bucketCount: number;
  maxBuckets: number;
  maxWindowDays: number;
  latencyAggregation: string;
  packetLossAggregation: string;
  truncated: boolean;
  series: TelemetrySeries[];
};

export type TimeChartPoint = { bucket: string | null; label: string; value: number };
export type TimeChartData = { rows: TimeChartPoint[]; start: string; end: string; step: number };

export type TelemetryRangeOption = {
  id: string;
  label: string;
  hours: number;
  bucketMinutes: number;
};

export const TELEMETRY_RANGES: TelemetryRangeOption[] = [
  { id: "1", label: "Last 1 hour", hours: 1, bucketMinutes: 1 },
  { id: "6", label: "Last 6 hours", hours: 6, bucketMinutes: 1 },
  { id: "24", label: "Last 24 hours", hours: 24, bucketMinutes: 5 },
  { id: "72", label: "Last 3 days", hours: 72, bucketMinutes: 15 },
  { id: "168", label: "Last 7 days", hours: 168, bucketMinutes: 30 },
];

export function resolveRange(hoursParam?: string): TelemetryRangeOption {
  return TELEMETRY_RANGES.find(item => item.id === hoursParam) ?? TELEMETRY_RANGES[2];
}

export function seriesKey(series: Pick<TelemetrySeries, "probe" | "target">): string {
  return `${series.probe ?? ""}::${series.target ?? ""}`;
}

export function seriesLabel(series: Pick<TelemetrySeries, "probe" | "target">): string {
  if (series.probe && series.target) return `${series.probe} · ${series.target}`;
  if (series.probe) return series.probe;
  if (series.target) return series.target;
  return "Default ICMP series";
}

export function formatLatencyMs(value: number | null | undefined): string {
  if (value == null) return "No sample";
  return `${value.toFixed(1)} ms`;
}

export function formatPacketLossPct(
  value: number | null | undefined,
  unavailable = false,
): string {
  if (unavailable) return "Unavailable (multiple windows)";
  if (value == null) return "No sample";
  return `${value.toFixed(1)}%`;
}

export function buildTelemetryWindow(range: TelemetryRangeOption, anchorMs: number): {
  from: string;
  until: string;
  bucketMinutes: number;
} {
  const stepMs = range.bucketMinutes * 60_000;
  const alignedUntilMs = Math.ceil(anchorMs / stepMs) * stepMs;
  const fromMs = alignedUntilMs - range.hours * 3_600_000;
  return {
    from: new Date(fromMs).toISOString(),
    until: new Date(alignedUntilMs).toISOString(),
    bucketMinutes: range.bucketMinutes,
  };
}

export function buildTelemetryCharts(
  response: AssetTelemetryResponse | undefined,
  selectedSeriesKey?: string,
): {
  latencyChart: TimeChartData | null;
  packetLossChart: TimeChartData | null;
  totalLatencySamples: number;
  totalPacketLossSamples: number;
  unavailableLossBuckets: number;
  gapBuckets: number;
  visibleSeries: TelemetrySeries[];
} {
  if (!response || !response.series.length) {
    return {
      latencyChart: null,
      packetLossChart: null,
      totalLatencySamples: 0,
      totalPacketLossSamples: 0,
      unavailableLossBuckets: 0,
      gapBuckets: 0,
      visibleSeries: [],
    };
  }

  const visibleSeries = selectedSeriesKey
    ? response.series.filter(item => seriesKey(item) === selectedSeriesKey)
    : response.series;
  const active = visibleSeries.length ? visibleSeries : response.series;

  const latencyRows: TimeChartPoint[] = [];
  const lossRows: TimeChartPoint[] = [];
  let totalLatencySamples = 0;
  let totalPacketLossSamples = 0;
  let unavailableLossBuckets = 0;
  let gapBuckets = 0;

  for (const series of active) {
    const label = seriesLabel(series);
    totalLatencySamples += series.totalLatencySamples;
    totalPacketLossSamples += series.totalPacketLossSamples;
    for (const bucket of series.buckets) {
      if (bucket.latencySamples > 0 && bucket.latencyMs != null) {
        latencyRows.push({ bucket: bucket.start, label, value: bucket.latencyMs });
      }
      if (bucket.packetLossUnavailable) {
        unavailableLossBuckets++;
      } else if (bucket.packetLossSamples === 1 && bucket.packetLossPct != null) {
        lossRows.push({ bucket: bucket.start, label, value: bucket.packetLossPct });
      }
      if (bucket.latencySamples === 0 && bucket.packetLossSamples === 0) {
        gapBuckets++;
      }
    }
  }

  const firstStart = active[0]?.buckets[0]?.start ?? response.from;
  const lastStart = active[0]?.buckets[active[0].buckets.length - 1]?.start ?? response.until;

  return {
    latencyChart: latencyRows.length
      ? { rows: latencyRows, start: firstStart, end: lastStart, step: response.bucketMinutes }
      : null,
    packetLossChart: lossRows.length
      ? { rows: lossRows, start: firstStart, end: lastStart, step: response.bucketMinutes }
      : null,
    totalLatencySamples,
    totalPacketLossSamples,
    unavailableLossBuckets,
    gapBuckets,
    visibleSeries: active,
  };
}
