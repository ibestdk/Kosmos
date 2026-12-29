using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

/// <summary>
/// Tracks which completed UTC hours have been materialized into the firewall hourly rollup tables.
/// </summary>
public sealed class FirewallRollupHour
{
    public DateTimeOffset BucketHour { get; set; }
    public DateTimeOffset ComputedAt { get; set; }
    public long EventCount { get; set; }
}

/// <summary>
/// Pre-aggregated hourly summary of FirewallEvents by Firewall, Kind, Action, and Direction,
/// including HAProxy HTTP outcome & duration accumulators.
/// </summary>
public sealed class FirewallHourlyRollup
{
    public DateTimeOffset BucketHour { get; set; }
    public string Firewall { get; set; } = "";
    public string Kind { get; set; } = "";
    public string Action { get; set; } = "";
    public string Direction { get; set; } = "";
    public long EventCount { get; set; }
    public long Http4xxCount { get; set; }
    public long Http5xxCount { get; set; }
    public long HttpOkCount { get; set; }
    public long DurationSumMs { get; set; }
    public long DurationCount { get; set; }
}

/// <summary>
/// Pre-aggregated hourly source IP counts for World Map, Traffic by Country, Top Blocked/Repeated IPs,
/// and OPNsense Connection Insights across 24h / 3d / 7d / 30d windows.
/// </summary>
public sealed class FirewallSourceIpHourly
{
    public DateTimeOffset BucketHour { get; set; }
    public string Kind { get; set; } = "";
    public string Direction { get; set; } = "";
    public string SourceIp { get; set; } = "";
    public long TotalCount { get; set; }
    public long PassedCount { get; set; }
    public long BlockedCount { get; set; }
    public DateTimeOffset LastSeenAt { get; set; }
}

/// <summary>
/// Pre-aggregated hourly inbound Firewall destination IP, destination port, and protocol counts
/// for Inbound WAN IPs, Top Destination Ports, Top Destination Hosts, and Blocked Port widgets.
/// </summary>
public sealed class FirewallDestHourly
{
    public DateTimeOffset BucketHour { get; set; }
    public string Kind { get; set; } = "";
    public string Direction { get; set; } = "";
    public string DestinationIp { get; set; } = "";
    public int DestinationPort { get; set; }
    public string Protocol { get; set; } = "";
    public long TotalCount { get; set; }
    public long PassedCount { get; set; }
    public long BlockedCount { get; set; }
}

public sealed partial class Store
{
    public DbSet<FirewallRollupHour> FirewallRollupHours => Set<FirewallRollupHour>();
    public DbSet<FirewallHourlyRollup> FirewallHourlyRollups => Set<FirewallHourlyRollup>();
    public DbSet<FirewallSourceIpHourly> FirewallSourceIpHourly => Set<FirewallSourceIpHourly>();
    public DbSet<FirewallDestHourly> FirewallDestHourly => Set<FirewallDestHourly>();

    private static void ConfigureRollups(ModelBuilder b)
    {
        b.Entity<FirewallRollupHour>().HasKey(x => x.BucketHour);

        b.Entity<FirewallHourlyRollup>().HasKey(x => new { x.BucketHour, x.Firewall, x.Kind, x.Action, x.Direction });
        b.Entity<FirewallHourlyRollup>().HasIndex(x => new { x.Kind, x.BucketHour });

        b.Entity<FirewallSourceIpHourly>().HasKey(x => new { x.BucketHour, x.Kind, x.Direction, x.SourceIp });
        b.Entity<FirewallSourceIpHourly>().HasIndex(x => new { x.Kind, x.Direction, x.BucketHour });

        b.Entity<FirewallDestHourly>().HasKey(x => new { x.BucketHour, x.Kind, x.Direction, x.DestinationIp, x.DestinationPort, x.Protocol });
        b.Entity<FirewallDestHourly>().HasIndex(x => new { x.Kind, x.Direction, x.BucketHour });
    }
}

/// <summary>
/// Coordinates Lambda Hybrid queries: finalized closed hours (&lt; currentUtcHour) are served from
/// compact hourly rollup tables while the current partial hour (&gt;= currentUtcHour) is queried
/// live from FirewallEvents (hot in RAM) for real-time accuracy with zero double-counting.
/// </summary>
public sealed class FirewallRollupService
{
    private readonly ConcurrentDictionary<string, (bool Covered, long ExpiresAtMs)> _coverageCache = new(StringComparer.Ordinal);

    public static DateTimeOffset TruncateToHour(DateTimeOffset utc)
    {
        var u = utc.ToUniversalTime();
        return new DateTimeOffset(u.Year, u.Month, u.Day, u.Hour, 0, 0, TimeSpan.Zero);
    }

    public void InvalidateCoverageCache() => _coverageCache.Clear();

    /// <summary>
    /// Returns true if every completed UTC hour in [startHour, currentHour) is finalized in FirewallRollupHours.
    /// Cached in memory for 15 seconds to avoid repeated metadata checks.
    /// </summary>
    public async Task<bool> IsWindowCoveredAsync(
        Store db,
        DateTimeOffset startHour,
        DateTimeOffset currentHour,
        CancellationToken ct)
    {
        var expectedHours = (int)Math.Round((currentHour - startHour).TotalHours);
        if (expectedHours <= 0) return false;

        var key = $"{startHour.ToUnixTimeSeconds()}:{currentHour.ToUnixTimeSeconds()}";
        var nowMs = Environment.TickCount64;
        if (_coverageCache.TryGetValue(key, out var cached) && nowMs < cached.ExpiresAtMs)
            return cached.Covered;

        var actual = await db.Database
            .SqlQuery<int>($"""
                SELECT COUNT(*)::int AS "Value"
                FROM "FirewallRollupHours"
                WHERE "BucketHour" >= {startHour} AND "BucketHour" < {currentHour}
                """)
            .SingleAsync(ct);

        var covered = actual >= expectedHours;
        _coverageCache[key] = (covered, nowMs + 15_000);
        if (_coverageCache.Count > 256) _coverageCache.Clear();
        return covered;
    }

    /// <summary>
    /// Computes the hybrid split boundaries for a requested window.
    /// For windows &lt; 4 hours (such as live 1h triage &amp; short verification runs), returns UseRollup = false
    /// so raw FirewallEvents provides exact second-level boundaries.
    /// </summary>
    public async Task<(bool UseRollup, DateTimeOffset StartHour, DateTimeOffset CurrentHour)> ResolveHybridWindowAsync(
        Store db,
        int windowHours,
        DateTimeOffset nowUtc,
        CancellationToken ct)
    {
        if (windowHours < 4)
            return (false, default, default);

        var currentHour = TruncateToHour(nowUtc);
        var startHour = TruncateToHour(nowUtc.AddHours(-windowHours));
        var covered = await IsWindowCoveredAsync(db, startHour, currentHour, ct);
        return (covered, startHour, currentHour);
    }
}

/// <summary>
/// Background worker that materializes completed UTC hours of FirewallEvents into compact hourly rollup tables.
/// Backfills newest-first up to FIREWALL_ROLLUP_BACKFILL_DAYS (default 7 days) smoothly with 1.5s pacing
/// between hourly slices so production PostgreSQL CPU and I/O remain calm.
/// </summary>
public sealed class FirewallRollupWorker(
    IServiceScopeFactory scopes,
    FirewallRollupService rollups,
    ILogger<FirewallRollupWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        // Let startup migrations, health checks, and initial traffic settle first.
        await Task.Delay(TimeSpan.FromSeconds(20), ct);

        var backfillDays = Math.Clamp(
            int.TryParse(Environment.GetEnvironmentVariable("FIREWALL_ROLLUP_BACKFILL_DAYS"), out var envDays) ? envDays : 7,
            1, 30);

        while (!ct.IsCancellationRequested)
        {
            var processedAny = false;
            try
            {
                var now = DateTimeOffset.UtcNow;
                var currentHour = FirewallRollupService.TruncateToHour(now);
                // Wait 15s after the hour boundary so any in-flight 250ms syslog batch for the closed hour has landed.
                var latestFinalizableHour = (now - currentHour) >= TimeSpan.FromSeconds(15)
                    ? currentHour.AddHours(-1)
                    : currentHour.AddHours(-2);
                var oldestTargetHour = currentHour.AddDays(-backfillDays);

                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<Store>();
                db.Database.SetCommandTimeout(TimeSpan.FromMinutes(3));

                var existingHours = (await db.FirewallRollupHours.AsNoTracking()
                    .Where(x => x.BucketHour >= oldestTargetHour && x.BucketHour <= latestFinalizableHour)
                    .Select(x => x.BucketHour)
                    .ToListAsync(ct))
                    .ToHashSet();

                // Process newest closed hours first so 24h -> 3d -> 7d rollups activate progressively.
                var missing = new List<DateTimeOffset>();
                for (var h = latestFinalizableHour; h >= oldestTargetHour; h = h.AddHours(-1))
                {
                    if (!existingHours.Contains(h))
                        missing.Add(h);
                }

                if (missing.Count > 0)
                {
                    // Process up to 12 hours per cycle before re-checking newer hours and yielding cleanly.
                    var slice = missing.Take(12).ToList();
                    foreach (var hour in slice)
                    {
                        if (ct.IsCancellationRequested) break;
                        var rows = await MaterializeHourAsync(db, hour, ct);
                        rollups.InvalidateCoverageCache();
                        processedAny = true;
                        if (rows > 0)
                        {
                            log.LogInformation("Materialized FirewallEvents rollup for {Hour:yyyy-MM-dd HH:00}Z ({Events:N0} events, {Remaining}h remaining)",
                                hour, rows, Math.Max(0, missing.Count - slice.IndexOf(hour) - 1));
                        }
                        await Task.Delay(TimeSpan.FromMilliseconds(1500), ct);
                    }
                }
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogWarning("Firewall rollup materialization error ({Type}): {Message}", ex.GetType().Name, ex.Message);
            }

            await Task.Delay(processedAny ? TimeSpan.FromSeconds(5) : TimeSpan.FromMinutes(2), ct);
        }
    }

    internal static async Task<long> MaterializeHourAsync(Store db, DateTimeOffset hour, CancellationToken ct)
    {
        var nextHour = hour.AddHours(1);
        var now = DateTimeOffset.UtcNow;

        await using var tx = await db.Database.BeginTransactionAsync(ct);

        var hasRows = await db.Database
            .SqlQuery<bool>($"""
                SELECT EXISTS(
                    SELECT 1 FROM "FirewallEvents"
                    WHERE "ReceivedAt" >= {hour} AND "ReceivedAt" < {nextHour}
                ) AS "Value"
                """)
            .SingleAsync(ct);

        long totalEvents = 0;
        if (hasRows)
        {
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "FirewallHourlyRollups" (
                    "BucketHour", "Firewall", "Kind", "Action", "Direction",
                    "EventCount", "Http4xxCount", "Http5xxCount", "HttpOkCount", "DurationSumMs", "DurationCount"
                )
                SELECT
                    {hour},
                    "Firewall",
                    "Kind",
                    "Action",
                    "Direction",
                    COUNT(*)::bigint,
                    COUNT(*) FILTER (WHERE "HttpStatus" BETWEEN 400 AND 499)::bigint,
                    COUNT(*) FILTER (WHERE "HttpStatus" BETWEEN 500 AND 599)::bigint,
                    COUNT(*) FILTER (WHERE "HttpStatus" BETWEEN 200 AND 399)::bigint,
                    COALESCE(SUM("DurationMs") FILTER (WHERE "DurationMs" IS NOT NULL), 0)::bigint,
                    COUNT(*) FILTER (WHERE "DurationMs" IS NOT NULL)::bigint
                FROM "FirewallEvents"
                WHERE "ReceivedAt" >= {hour} AND "ReceivedAt" < {nextHour}
                GROUP BY "Firewall", "Kind", "Action", "Direction"
                ON CONFLICT ("BucketHour", "Firewall", "Kind", "Action", "Direction") DO UPDATE SET
                    "EventCount" = EXCLUDED."EventCount",
                    "Http4xxCount" = EXCLUDED."Http4xxCount",
                    "Http5xxCount" = EXCLUDED."Http5xxCount",
                    "HttpOkCount" = EXCLUDED."HttpOkCount",
                    "DurationSumMs" = EXCLUDED."DurationSumMs",
                    "DurationCount" = EXCLUDED."DurationCount"
                """, ct);

            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "FirewallSourceIpHourly" (
                    "BucketHour", "Kind", "Direction", "SourceIp",
                    "TotalCount", "PassedCount", "BlockedCount", "LastSeenAt"
                )
                SELECT
                    {hour},
                    "Kind",
                    "Direction",
                    "SourceIp",
                    COUNT(*)::bigint,
                    COUNT(*) FILTER (WHERE "Action" = 'Passed')::bigint,
                    COUNT(*) FILTER (WHERE "Action" = 'Blocked')::bigint,
                    MAX("ReceivedAt")
                FROM "FirewallEvents"
                WHERE "ReceivedAt" >= {hour} AND "ReceivedAt" < {nextHour}
                  AND "SourceIp" <> ''
                GROUP BY "Kind", "Direction", "SourceIp"
                ON CONFLICT ("BucketHour", "Kind", "Direction", "SourceIp") DO UPDATE SET
                    "TotalCount" = EXCLUDED."TotalCount",
                    "PassedCount" = EXCLUDED."PassedCount",
                    "BlockedCount" = EXCLUDED."BlockedCount",
                    "LastSeenAt" = EXCLUDED."LastSeenAt"
                """, ct);

            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "FirewallDestHourly" (
                    "BucketHour", "Kind", "Direction", "DestinationIp", "DestinationPort", "Protocol",
                    "TotalCount", "PassedCount", "BlockedCount"
                )
                SELECT
                    {hour},
                    "Kind",
                    "Direction",
                    "DestinationIp",
                    COALESCE("DestinationPort", -1),
                    "Protocol",
                    COUNT(*)::bigint,
                    COUNT(*) FILTER (WHERE "Action" = 'Passed')::bigint,
                    COUNT(*) FILTER (WHERE "Action" = 'Blocked')::bigint
                FROM "FirewallEvents"
                WHERE "ReceivedAt" >= {hour} AND "ReceivedAt" < {nextHour}
                  AND "Kind" = 'Firewall' AND "Direction" = 'in'
                GROUP BY "Kind", "Direction", "DestinationIp", COALESCE("DestinationPort", -1), "Protocol"
                ON CONFLICT ("BucketHour", "Kind", "Direction", "DestinationIp", "DestinationPort", "Protocol") DO UPDATE SET
                    "TotalCount" = EXCLUDED."TotalCount",
                    "PassedCount" = EXCLUDED."PassedCount",
                    "BlockedCount" = EXCLUDED."BlockedCount"
                """, ct);

            totalEvents = await db.Database
                .SqlQuery<long>($"""
                    SELECT COALESCE(SUM("EventCount"), 0)::bigint AS "Value"
                    FROM "FirewallHourlyRollups"
                    WHERE "BucketHour" = {hour}
                    """)
                .SingleAsync(ct);
        }

        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "FirewallRollupHours" ("BucketHour", "ComputedAt", "EventCount")
            VALUES ({hour}, {now}, {totalEvents})
            ON CONFLICT ("BucketHour") DO UPDATE SET
                "ComputedAt" = EXCLUDED."ComputedAt",
                "EventCount" = EXCLUDED."EventCount"
            """, ct);

        await tx.CommitAsync(ct);
        return totalEvents;
    }
}
