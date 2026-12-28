using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class WanHeatmap
{
    private sealed record WanHourRow(
        Guid AssetId,
        DateTime HourUtc,
        int Samples,
        double? AvgLatency,
        double? MaxLatency,
        double? MinLatency,
        double? MaxLoss,
        double? AvgLoss);

    public static void Map(WebApplication app)
    {
        app.MapGet("/api/v1/noc/wan/heatmap", GetWanHeatmap).RequireAuthorization();
    }

    private static async Task<IResult> GetWanHeatmap(
        Store db,
        CancellationToken ct,
        int? hours,
        string? site)
    {
        var windowHours = Math.Clamp(hours ?? 24, 6, 72);
        var now = DateTimeOffset.UtcNow;
        var currentHour = new DateTimeOffset(now.Year, now.Month, now.Day, now.Hour, 0, 0, TimeSpan.Zero);
        var startHour = currentHour.AddHours(-(windowHours - 1));
        var siteFilter = string.IsNullOrWhiteSpace(site) ? null : site.Trim();

        var sites = await db.Assets.AsNoTracking()
            .Where(a => a.Site != "")
            .Select(a => a.Site)
            .Distinct()
            .OrderBy(s => s)
            .ToListAsync(ct);

        var assetsQ = db.Assets.AsNoTracking();
        if (siteFilter is not null) assetsQ = assetsQ.Where(a => a.Site == siteFilter);
        var assets = await assetsQ
            .OrderBy(a => a.Site)
            .ThenBy(a => a.Name)
            .Select(a => new { a.Id, a.Name, a.Site, a.Status, a.Group })
            .Take(80)
            .ToListAsync(ct);

        var assetIds = assets.Select(a => a.Id).ToList();
        var buckets = Enumerable.Range(0, windowHours)
            .Select(i => startHour.AddHours(i))
            .ToArray();

        var assetIdSet = assetIds.ToHashSet();
        var rawAgg = assetIds.Count == 0
            ? new List<WanHourRow>()
            : (await db.Database.SqlQuery<WanHourRow>($"""
                SELECT "AssetId",
                       date_trunc('hour', "OccurredAt" AT TIME ZONE 'UTC') AS "HourUtc",
                       COUNT(*)::int AS "Samples",
                       AVG("LatencyMs") AS "AvgLatency",
                       MAX("LatencyMs") AS "MaxLatency",
                       MIN("LatencyMs") AS "MinLatency",
                       MAX("PacketLossPct") AS "MaxLoss",
                       AVG("PacketLossPct") AS "AvgLoss"
                FROM "Metrics"
                WHERE "OccurredAt" >= {startHour}
                  AND ("LatencyMs" IS NOT NULL OR "PacketLossPct" IS NOT NULL)
                GROUP BY "AssetId", date_trunc('hour', "OccurredAt" AT TIME ZONE 'UTC')
                """).ToListAsync(ct))
                .Where(x => assetIdSet.Contains(x.AssetId))
                .ToList();

        var aggLookup = rawAgg.ToDictionary(
            x => (x.AssetId, new DateTimeOffset(DateTime.SpecifyKind(x.HourUtc, DateTimeKind.Utc))));

        static bool IsBackupName(string name) =>
            name.Contains("backup", StringComparison.OrdinalIgnoreCase)
            || name.Contains("secondary", StringComparison.OrdinalIgnoreCase)
            || name.Contains("failover", StringComparison.OrdinalIgnoreCase)
            || name.Contains("wan2", StringComparison.OrdinalIgnoreCase)
            || name.Contains("isp2", StringComparison.OrdinalIgnoreCase)
            || name.Contains("dr", StringComparison.OrdinalIgnoreCase);

        var siteRank = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var links = new List<object>();
        var siteLinks = new Dictionary<string, List<(string Name, string Role, string Health, double? AvgLat, double? MaxLoss)>>(StringComparer.OrdinalIgnoreCase);

        foreach (var a in assets)
        {
            var hasAny = rawAgg.Any(r => r.AssetId == a.Id);
            var looksWan = a.Name.Contains("wan", StringComparison.OrdinalIgnoreCase)
                || a.Name.Contains("isp", StringComparison.OrdinalIgnoreCase)
                || a.Name.Contains("fw", StringComparison.OrdinalIgnoreCase)
                || a.Name.Contains("gw", StringComparison.OrdinalIgnoreCase)
                || a.Name.Contains("router", StringComparison.OrdinalIgnoreCase)
                || (a.Group?.Contains("network", StringComparison.OrdinalIgnoreCase) ?? false);
            if (!hasAny && !looksWan && links.Count >= 12) continue;

            var idxInSite = siteRank.GetValueOrDefault(a.Site);
            siteRank[a.Site] = idxInSite + 1;
            var role = IsBackupName(a.Name) || idxInSite > 0 ? "Backup" : "Primary";

            var cells = new List<object>(windowHours);
            double? latestLat = null;
            double? latestLoss = null;
            double? peakLoss = null;
            var latValues = new List<double>();
            var jitterValues = new List<double>();

            foreach (var hr in buckets)
            {
                if (aggLookup.TryGetValue((a.Id, hr), out var st))
                {
                    var avgLat = st.AvgLatency.HasValue ? Math.Round(st.AvgLatency.Value, 1) : (double?)null;
                    var jitter = st.MaxLatency.HasValue && st.MinLatency.HasValue
                        ? Math.Round(Math.Max(0, st.MaxLatency.Value - st.MinLatency.Value), 1)
                        : (double?)null;
                    var maxLoss = st.MaxLoss.HasValue ? Math.Round(st.MaxLoss.Value, 2) : (double?)null;
                    if (avgLat.HasValue) { latestLat = avgLat; latValues.Add(avgLat.Value); }
                    if (jitter.HasValue) jitterValues.Add(jitter.Value);
                    if (maxLoss.HasValue)
                    {
                        latestLoss = maxLoss;
                        peakLoss = peakLoss.HasValue ? Math.Max(peakLoss.Value, maxLoss.Value) : maxLoss.Value;
                    }
                    cells.Add(new
                    {
                        hour = hr,
                        samples = st.Samples,
                        avgLatencyMs = avgLat,
                        jitterMs = jitter,
                        maxLossPct = maxLoss,
                    });
                }
                else
                {
                    cells.Add(new
                    {
                        hour = hr,
                        samples = 0,
                        avgLatencyMs = (double?)null,
                        jitterMs = (double?)null,
                        maxLossPct = (double?)null,
                    });
                }
            }

            var avgWindowLat = latValues.Count > 0 ? Math.Round(latValues.Average(), 1) : (double?)null;
            var avgJitter = jitterValues.Count > 0 ? Math.Round(jitterValues.Average(), 1) : (double?)null;
            var health = (latestLoss >= 5.0 || latestLat >= 150.0 || a.Status == "Problem") ? "Failover Recommended"
                : (latestLoss >= 1.0 || latestLat >= 70.0) ? "Degraded"
                : hasAny || a.Status == "Healthy" ? "Healthy" : "Idle";

            links.Add(new
            {
                assetId = a.Id,
                name = a.Name,
                site = a.Site,
                role,
                health,
                avgLatencyMs = avgWindowLat,
                avgJitterMs = avgJitter,
                latestLatencyMs = latestLat,
                peakLossPct = peakLoss,
                latestLossPct = latestLoss,
                cells,
            });

            if (!siteLinks.TryGetValue(a.Site, out var sl))
            {
                sl = [];
                siteLinks[a.Site] = sl;
            }
            sl.Add((a.Name, role, health, latestLat ?? avgWindowLat, latestLoss ?? peakLoss));
            if (links.Count >= 16) break;
        }

        var failoverSummary = siteLinks.OrderBy(kv => kv.Key, StringComparer.Ordinal).Select(kv =>
        {
            var primary = kv.Value.FirstOrDefault(x => x.Role == "Primary");
            var backup = kv.Value.FirstOrDefault(x => x.Role == "Backup");
            var shouldFailover = primary.Health == "Failover Recommended";
            return new
            {
                site = kv.Key,
                primaryName = primary.Name ?? "Primary ISP",
                primaryHealth = primary.Health ?? "Idle",
                primaryLatencyMs = primary.AvgLat,
                primaryLossPct = primary.MaxLoss,
                backupName = backup.Name ?? "Backup ISP (Standby)",
                backupHealth = backup.Health ?? "Standby",
                backupLatencyMs = backup.AvgLat,
                backupLossPct = backup.MaxLoss,
                activePath = shouldFailover ? "failover" : "primary",
                reason = shouldFailover
                    ? "Primary ISP breached SLA threshold (loss >= 5% or latency >= 150ms); backup path recommended."
                    : "Primary ISP within SLA threshold; backup path on warm standby.",
            };
        }).ToArray();

        return Results.Ok(new
        {
            generatedAt = now,
            hours = windowHours,
            site = siteFilter,
            sites,
            buckets,
            failover = failoverSummary,
            links,
        });
    }
}
