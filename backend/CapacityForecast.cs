using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class CapacityForecast
{
    private sealed record CapacityHourRow(
        Guid AssetId,
        DateTime HourUtc,
        int Samples,
        double? AvgCpu,
        double? AvgRam,
        double? AvgDisk);

    private sealed record MetricForecast(
        string Metric,
        int Points,
        double? CurrentPct,
        double? SlopePerDay,
        double? Projected7dPct,
        double? Projected30dPct,
        int? DaysTo90Pct,
        int? DaysTo100Pct,
        string Risk,
        List<ForecastPoint> Series);

    private sealed record ForecastPoint(double DayOffset, string At, double Value);

    public static void Map(WebApplication app)
    {
        app.MapGet("/api/v1/noc/capacity/forecast", GetForecast).RequireAuthorization();
    }

    private static async Task<IResult> GetForecast(
        Store db,
        CancellationToken ct,
        int? days,
        string? site)
    {
        var windowDays = Math.Clamp(days ?? 14, 3, 60);
        var now = DateTimeOffset.UtcNow;
        var since = now.AddDays(-windowDays);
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
            .Select(a => new { a.Id, a.Name, a.Site, a.Status })
            .Take(120)
            .ToListAsync(ct);

        var assetIdSet = assets.Select(a => a.Id).ToHashSet();
        var rawRows = assetIdSet.Count == 0
            ? new List<CapacityHourRow>()
            : (await db.Database.SqlQuery<CapacityHourRow>($"""
                SELECT "AssetId",
                       date_trunc('hour', "OccurredAt" AT TIME ZONE 'UTC') AS "HourUtc",
                       COUNT(*)::int AS "Samples",
                       AVG("Cpu") AS "AvgCpu",
                       AVG("Ram") AS "AvgRam",
                       AVG("Disk") AS "AvgDisk"
                FROM "Metrics"
                WHERE "OccurredAt" >= {since}
                  AND ("Cpu" IS NOT NULL OR "Ram" IS NOT NULL OR "Disk" IS NOT NULL)
                GROUP BY "AssetId", date_trunc('hour', "OccurredAt" AT TIME ZONE 'UTC')
                ORDER BY "AssetId", date_trunc('hour', "OccurredAt" AT TIME ZONE 'UTC')
                """).ToListAsync(ct))
                .Where(r => assetIdSet.Contains(r.AssetId))
                .ToList();

        var byAsset = rawRows.GroupBy(r => r.AssetId).ToDictionary(g => g.Key, g => g.ToList());

        var items = new List<(int RiskRank, int DaysSort, double CurSort, object Payload)>();
        int critical30d = 0, warning30d = 0, growingDisk = 0, growingRam = 0, growingCpu = 0;

        foreach (var asset in assets)
        {
            byAsset.TryGetValue(asset.Id, out var rows);
            rows ??= [];

            var cpu = ComputeMetric("cpu", rows, r => r.AvgCpu, since);
            var ram = ComputeMetric("ram", rows, r => r.AvgRam, since);
            var disk = ComputeMetric("disk", rows, r => r.AvgDisk, since);

            if ((disk.SlopePerDay ?? 0) > 0.1) growingDisk++;
            if ((ram.SlopePerDay ?? 0) > 0.1) growingRam++;
            if ((cpu.SlopePerDay ?? 0) > 0.1) growingCpu++;

            var all = new[] { disk, ram, cpu };
            var worst = all
                .OrderByDescending(m => RiskScore(m.Risk))
                .ThenBy(m => m.DaysTo90Pct ?? 9999)
                .ThenByDescending(m => m.CurrentPct ?? -1)
                .First();

            if (worst.Risk == "Critical") critical30d++;
            else if (worst.Risk == "Warning") warning30d++;

            items.Add((
                RiskScore(worst.Risk),
                worst.DaysTo90Pct ?? 9999,
                worst.CurrentPct ?? -1,
                new
                {
                    id = asset.Id,
                    name = asset.Name,
                    site = asset.Site,
                    status = asset.Status,
                    dominantMetric = worst.Metric,
                    risk = worst.Risk,
                    daysTo90Pct = worst.DaysTo90Pct,
                    daysTo100Pct = worst.DaysTo100Pct,
                    cpu,
                    ram,
                    disk,
                }));
        }

        var ordered = items
            .OrderByDescending(x => x.RiskRank)
            .ThenBy(x => x.DaysSort)
            .ThenByDescending(x => x.CurSort)
            .Select(x => x.Payload)
            .ToList();

        return Results.Ok(new
        {
            days = windowDays,
            site = siteFilter,
            sites,
            generatedAt = now,
            summary = new
            {
                totalAssets = assets.Count,
                critical30d,
                warning30d,
                growingDiskCount = growingDisk,
                growingRamCount = growingRam,
                growingCpuCount = growingCpu,
            },
            items = ordered,
        });
    }

    private static int RiskScore(string risk) => risk switch
    {
        "Critical" => 3,
        "Warning" => 2,
        "Stable" => 1,
        _ => 0,
    };

    private static MetricForecast ComputeMetric(
        string name,
        List<CapacityHourRow> rows,
        Func<CapacityHourRow, double?> selector,
        DateTimeOffset origin)
    {
        var pts = new List<(double X, DateTimeOffset At, double Y)>();
        foreach (var row in rows)
        {
            var val = selector(row);
            if (!val.HasValue || !double.IsFinite(val.Value)) continue;
            var at = new DateTimeOffset(DateTime.SpecifyKind(row.HourUtc, DateTimeKind.Utc));
            var x = (at - origin).TotalDays;
            pts.Add((x, at, Math.Clamp(val.Value, 0, 100)));
        }

        if (pts.Count == 0)
        {
            return new MetricForecast(name, 0, null, null, null, null, null, null, "Insufficient", []);
        }

        var last = pts[^1];
        var currentPct = Math.Round(last.Y, 1);

        // Downsample series to <= 24 evenly spaced points for lightweight UI charting
        var series = new List<ForecastPoint>();
        var step = Math.Max(1, pts.Count / 24);
        for (var i = 0; i < pts.Count; i += step)
        {
            var p = pts[i];
            series.Add(new ForecastPoint(Math.Round(p.X, 2), p.At.ToString("O"), Math.Round(p.Y, 1)));
        }
        if (series.Count == 0 || series[^1].At != last.At.ToString("O"))
        {
            series.Add(new ForecastPoint(Math.Round(last.X, 2), last.At.ToString("O"), currentPct));
        }

        if (pts.Count < 2)
        {
            var singleRisk = currentPct >= 90 ? "Critical" : currentPct >= 75 ? "Warning" : "Insufficient";
            return new MetricForecast(name, pts.Count, currentPct, 0, currentPct, currentPct,
                currentPct >= 90 ? 0 : null, currentPct >= 100 ? 0 : null, singleRisk, series);
        }

        var meanX = pts.Average(p => p.X);
        var meanY = pts.Average(p => p.Y);
        double num = 0, den = 0;
        foreach (var p in pts)
        {
            var dx = p.X - meanX;
            num += dx * (p.Y - meanY);
            den += dx * dx;
        }

        var slope = den > 1e-6 ? num / den : 0;
        var intercept = meanY - slope * meanX;
        var fittedNow = Math.Clamp(intercept + slope * last.X, 0, 100);
        var baseVal = (currentPct + fittedNow) / 2.0;

        var proj7 = Math.Round(Math.Clamp(baseVal + slope * 7.0, 0, 100), 1);
        var proj30 = Math.Round(Math.Clamp(baseVal + slope * 30.0, 0, 100), 1);

        int? daysTo90 = currentPct >= 90
            ? 0
            : slope > 0.05
                ? (int)Math.Ceiling((90.0 - currentPct) / slope)
                : null;
        if (daysTo90 > 365) daysTo90 = null;

        int? daysTo100 = currentPct >= 100
            ? 0
            : slope > 0.05
                ? (int)Math.Ceiling((100.0 - currentPct) / slope)
                : null;
        if (daysTo100 > 365) daysTo100 = null;

        var risk = currentPct >= 90 || (daysTo90.HasValue && daysTo90.Value <= 7)
            ? "Critical"
            : currentPct >= 75 || (daysTo90.HasValue && daysTo90.Value <= 30)
                ? "Warning"
                : "Stable";

        return new MetricForecast(
            name,
            pts.Count,
            currentPct,
            Math.Round(slope, 3),
            proj7,
            proj30,
            daysTo90,
            daysTo100,
            risk,
            series);
    }
}
