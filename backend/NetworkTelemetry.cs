using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class NetworkTelemetry
{
    private const int MaxWindowDays = 7;
    private const int MaxBuckets = 500;
    private const int MaxRawSamples = 50_000;
    private static readonly int[] AutoBucketSteps = [1, 5, 15, 30, 60, 120, 360];

    private sealed record TelemetryRow(
        DateTimeOffset OccurredAt,
        double? LatencyMs,
        double? PacketLossPct,
        string? Probe,
        string? Target,
        string? SourceKey);

    private sealed class BucketAccumulator
    {
        public double LatencySum;
        public int LatencySamples;
        public double? SinglePacketLossPct;
        public int PacketLossSamples;
    }

    public static void Map(RouteGroupBuilder api)
    {
        api.MapGet("/assets/{id:guid}/telemetry", GetHistory);
    }

    private static async Task<IResult> GetHistory(
        Guid id,
        Store db,
        CancellationToken ct,
        DateTimeOffset? from,
        DateTimeOffset? until,
        int? bucketMinutes,
        string? site)
    {
        var untilUtc = (until ?? DateTimeOffset.UtcNow).ToUniversalTime();
        var fromUtc = (from ?? untilUtc.AddHours(-24)).ToUniversalTime();
        var span = untilUtc - fromUtc;
        if (span <= TimeSpan.Zero || span > TimeSpan.FromDays(MaxWindowDays))
            return Results.BadRequest(new { error = "The UTC [from, until) window must be positive and at most 7 days." });

        int stepMinutes;
        if (bucketMinutes.HasValue)
        {
            if (bucketMinutes.Value < 1 || bucketMinutes.Value > 1440)
                return Results.BadRequest(new { error = "bucketMinutes must be between 1 and 1440." });
            stepMinutes = bucketMinutes.Value;
        }
        else
        {
            stepMinutes = AutoBucketSteps.FirstOrDefault(step => CountAlignedBuckets(fromUtc, untilUtc, step) <= MaxBuckets);
            if (stepMinutes == 0) stepMinutes = 360;
        }

        var bucketCount = CountAlignedBuckets(fromUtc, untilUtc, stepMinutes);
        if (bucketCount > MaxBuckets)
            return Results.BadRequest(new { error = $"Requested range and bucket size exceed the {MaxBuckets}-bucket limit." });

        var asset = await db.Assets.AsNoTracking()
            .Where(x => x.Id == id)
            .Select(x => new { x.Id, x.Name, x.Site, x.Environment, x.Status })
            .SingleOrDefaultAsync(ct);
        if (asset is null) return Results.NotFound();
        if (!string.IsNullOrWhiteSpace(site) && !string.Equals(asset.Site, site.Trim(), StringComparison.Ordinal))
            return Results.NotFound();

        var rows = await db.Metrics.AsNoTracking()
            .Where(x => x.AssetId == id
                && x.OccurredAt >= fromUtc
                && x.OccurredAt < untilUtc
                && (x.LatencyMs != null || x.PacketLossPct != null))
            .OrderBy(x => x.OccurredAt)
            .ThenBy(x => x.Id)
            .Take(MaxRawSamples + 1)
            .Select(x => new TelemetryRow(x.OccurredAt, x.LatencyMs, x.PacketLossPct, x.Probe, x.Target, x.SourceKey))
            .ToListAsync(ct);

        var truncated = rows.Count > MaxRawSamples;
        if (truncated) rows.RemoveAt(rows.Count - 1);

        var bucketTicks = TimeSpan.FromMinutes(stepMinutes).Ticks;
        var firstBucketTicks = AlignDown(fromUtc.UtcTicks, bucketTicks);
        var lastBucketTicks = AlignDown(untilUtc.UtcTicks - 1, bucketTicks);

        var series = rows
            .GroupBy(row => (Probe: row.Probe ?? "", Target: row.Target ?? ""))
            .OrderBy(group => group.Key.Probe, StringComparer.Ordinal)
            .ThenBy(group => group.Key.Target, StringComparer.Ordinal)
            .Select(group =>
            {
                var map = new Dictionary<long, BucketAccumulator>();
                var sourceKeys = new SortedSet<string>(StringComparer.Ordinal);
                double? latestLatencyMs = null;
                DateTimeOffset? latestLatencyAt = null;
                double? latestPacketLossPct = null;
                DateTimeOffset? latestPacketLossAt = null;
                var totalLatencySamples = 0;
                var totalPacketLossSamples = 0;

                foreach (var row in group)
                {
                    if (!string.IsNullOrEmpty(row.SourceKey)) sourceKeys.Add(row.SourceKey);
                    var key = AlignDown(row.OccurredAt.ToUniversalTime().UtcTicks, bucketTicks);
                    if (!map.TryGetValue(key, out var acc))
                    {
                        acc = new BucketAccumulator();
                        map[key] = acc;
                    }
                    if (row.LatencyMs.HasValue)
                    {
                        acc.LatencySum += row.LatencyMs.Value;
                        acc.LatencySamples++;
                        totalLatencySamples++;
                        latestLatencyMs = row.LatencyMs.Value;
                        latestLatencyAt = row.OccurredAt.ToUniversalTime();
                    }
                    if (row.PacketLossPct.HasValue)
                    {
                        if (acc.PacketLossSamples == 0) acc.SinglePacketLossPct = row.PacketLossPct.Value;
                        acc.PacketLossSamples++;
                        totalPacketLossSamples++;
                        latestPacketLossPct = row.PacketLossPct.Value;
                        latestPacketLossAt = row.OccurredAt.ToUniversalTime();
                    }
                }

                var buckets = new List<object>(bucketCount);
                for (var tick = firstBucketTicks; tick <= lastBucketTicks; tick += bucketTicks)
                {
                    var start = new DateTimeOffset(tick, TimeSpan.Zero);
                    var end = new DateTimeOffset(tick + bucketTicks, TimeSpan.Zero);
                    if (map.TryGetValue(tick, out var acc))
                    {
                        var latencyMs = acc.LatencySamples > 0
                            ? Math.Round(acc.LatencySum / acc.LatencySamples, 3)
                            : (double?)null;
                        var lossUnavailable = acc.PacketLossSamples > 1;
                        var packetLossPct = acc.PacketLossSamples == 1 ? acc.SinglePacketLossPct : null;
                        buckets.Add(new
                        {
                            start,
                            end,
                            latencyMs,
                            latencySamples = acc.LatencySamples,
                            packetLossPct,
                            packetLossSamples = acc.PacketLossSamples,
                            packetLossUnavailable = lossUnavailable
                        });
                    }
                    else
                    {
                        buckets.Add(new
                        {
                            start,
                            end,
                            latencyMs = (double?)null,
                            latencySamples = 0,
                            packetLossPct = (double?)null,
                            packetLossSamples = 0,
                            packetLossUnavailable = false
                        });
                    }
                }

                return new
                {
                    probe = string.IsNullOrEmpty(group.Key.Probe) ? null : group.Key.Probe,
                    target = string.IsNullOrEmpty(group.Key.Target) ? null : group.Key.Target,
                    sourceKeys = sourceKeys.ToArray(),
                    latestLatencyMs,
                    latestLatencyAt,
                    latestPacketLossPct,
                    latestPacketLossAt,
                    totalLatencySamples,
                    totalPacketLossSamples,
                    buckets
                };
            })
            .ToArray();

        return Results.Ok(new
        {
            asset,
            from = fromUtc,
            until = untilUtc,
            bucketMinutes = stepMinutes,
            bucketCount,
            maxBuckets = MaxBuckets,
            maxWindowDays = MaxWindowDays,
            latencyAggregation = "mean-of-window-averages",
            packetLossAggregation = "raw-single-sample-only",
            truncated,
            series
        });
    }

    private static long AlignDown(long utcTicks, long bucketTicks) => (utcTicks / bucketTicks) * bucketTicks;

    private static int CountAlignedBuckets(DateTimeOffset fromUtc, DateTimeOffset untilUtc, int stepMinutes)
    {
        var bucketTicks = TimeSpan.FromMinutes(stepMinutes).Ticks;
        var first = AlignDown(fromUtc.UtcTicks, bucketTicks);
        var last = AlignDown(untilUtc.UtcTicks - 1, bucketTicks);
        return (int)(((last - first) / bucketTicks) + 1);
    }
}
