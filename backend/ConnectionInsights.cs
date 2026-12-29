using System.Net;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class ConnectionInsights
{
    private sealed record IpCountRow(string Ip, long Count);
    private sealed record PortCountRow(int? Port, long Count);
    private sealed record HostCountRow(string Key, long Count);

    public static void Map(RouteGroupBuilder api)
    {
        api.MapGet("/overview/connections/opnsense", Get).RequireAuthorization("Operate");
    }

    private static async Task<IResult> Get(Store db, GeoIp geo, IConfiguration config, QueryCache cache, FirewallRollupService rollups, string? action, string? category,
        int? hours, DateTimeOffset? policyAt, CancellationToken ct)
    {
        if (action is not (null or "all" or "Passed" or "Blocked") ||
            category is not (null or "all" or "geoip" or "ioc")) return Results.BadRequest();
        var windowHours = Math.Clamp(hours ?? 24, 1, 168);
        var span = TimeSpan.FromHours(windowHours);
        if (policyAt is { } checkInstant)
        {
            var nowCheck = DateTimeOffset.UtcNow;
            var pointCheck = checkInstant.ToUniversalTime();
            if (pointCheck > nowCheck || pointCheck < nowCheck.AddDays(-30) || pointCheck - span < nowCheck.AddDays(-30))
                return Results.BadRequest();
        }

        async Task<(object Payload, long Total)> BuildAsync(CancellationToken token)
        {
            var now = DateTimeOffset.UtcNow;
            var start = now - span;
            var rules = (config["OPNSENSE_GEOIP_RULE_IDS"] ?? "").Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
                .Where(x => x.Length <= 128).Take(100).ToArray();

            var canUseRollup = (category is null or "all") && !policyAt.HasValue;
            var (useRollup, rollupStartHour, currentHour) = canUseRollup
                ? await rollups.ResolveHybridWindowAsync(db, windowHours, now, token)
                : (false, default, default);

            long total = 0, unique = 0;
            var countries = new Dictionary<string, long>(StringComparer.Ordinal);
            List<PortCountRow> ports;
            List<HostCountRow> hosts;

            if (useRollup)
            {
                var filterPassed = action == "Passed";
                var filterBlocked = action == "Blocked";

                var ipStream = db.Database.SqlQuery<IpCountRow>($"""
                    WITH combined AS (
                        SELECT "SourceIp" AS ip,
                               CASE WHEN {filterPassed} THEN "PassedCount"
                                    WHEN {filterBlocked} THEN "BlockedCount"
                                    ELSE "TotalCount" END AS cnt
                        FROM "FirewallSourceIpHourly"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in'
                          AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT "SourceIp" AS ip, COUNT(*)::bigint AS cnt
                        FROM "FirewallEvents"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in'
                          AND "ReceivedAt" >= {currentHour} AND "ReceivedAt" <= {now}
                          AND (NOT {filterPassed} OR "Action" = 'Passed')
                          AND (NOT {filterBlocked} OR "Action" = 'Blocked')
                        GROUP BY "SourceIp"
                    )
                    SELECT ip AS "Ip", SUM(cnt)::bigint AS "Count"
                    FROM combined
                    GROUP BY ip
                    HAVING SUM(cnt) > 0
                    ORDER BY SUM(cnt) DESC, ip ASC
                    """).AsAsyncEnumerable();

                await foreach (var item in ipStream.WithCancellation(token))
                {
                    total += item.Count;
                    unique++;
                    if (unique <= 1000 && IPAddress.TryParse(item.Ip, out var address) && geo.CountryCode(address) is { } code)
                        countries[code] = countries.GetValueOrDefault(code) + item.Count;
                }

                ports = await db.Database.SqlQuery<PortCountRow>($"""
                    WITH combined AS (
                        SELECT "DestinationPort" AS port,
                               CASE WHEN {filterPassed} THEN "PassedCount"
                                    WHEN {filterBlocked} THEN "BlockedCount"
                                    ELSE "TotalCount" END AS cnt
                        FROM "FirewallDestHourly"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "DestinationPort" >= 0
                          AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT "DestinationPort" AS port, COUNT(*)::bigint AS cnt
                        FROM "FirewallEvents"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "DestinationPort" IS NOT NULL
                          AND "ReceivedAt" >= {currentHour} AND "ReceivedAt" <= {now}
                          AND (NOT {filterPassed} OR "Action" = 'Passed')
                          AND (NOT {filterBlocked} OR "Action" = 'Blocked')
                        GROUP BY "DestinationPort"
                    )
                    SELECT port AS "Port", SUM(cnt)::bigint AS "Count"
                    FROM combined
                    GROUP BY port
                    HAVING SUM(cnt) > 0
                    ORDER BY SUM(cnt) DESC, port ASC
                    LIMIT 10
                    """).ToListAsync(token);

                hosts = await db.Database.SqlQuery<HostCountRow>($"""
                    WITH combined AS (
                        SELECT "DestinationIp" AS host,
                               CASE WHEN {filterPassed} THEN "PassedCount"
                                    WHEN {filterBlocked} THEN "BlockedCount"
                                    ELSE "TotalCount" END AS cnt
                        FROM "FirewallDestHourly"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "DestinationIp" <> ''
                          AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT "DestinationIp" AS host, COUNT(*)::bigint AS cnt
                        FROM "FirewallEvents"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "DestinationIp" <> ''
                          AND "ReceivedAt" >= {currentHour} AND "ReceivedAt" <= {now}
                          AND (NOT {filterPassed} OR "Action" = 'Passed')
                          AND (NOT {filterBlocked} OR "Action" = 'Blocked')
                        GROUP BY "DestinationIp"
                    )
                    SELECT host AS "Key", SUM(cnt)::bigint AS "Count"
                    FROM combined
                    GROUP BY host
                    HAVING SUM(cnt) > 0
                    ORDER BY SUM(cnt) DESC, host ASC
                    LIMIT 10
                    """).ToListAsync(token);
            }
            else
            {
                var rows = db.FirewallEvents.AsNoTracking().Where(x => x.Kind == "Firewall" && x.Direction == "in" && x.ReceivedAt >= start && x.ReceivedAt <= now);
                if (action is "Passed" or "Blocked") rows = rows.Where(x => x.Action == action);
                if (category == "geoip") rows = rows.Where(x => x.Action == "Blocked" && rules.Contains(x.Rule));
                if (category == "ioc") rows = rows.Where(x => x.Action == "Blocked" && db.ThreatIndicators.Any(i => i.Ip == x.SourceIp));

                var grouped = rows.GroupBy(x => x.SourceIp).Select(g => new { Ip = g.Key, Count = g.LongCount() });
                await foreach (var item in grouped.OrderByDescending(x => x.Count).ThenBy(x => x.Ip).AsAsyncEnumerable().WithCancellation(token))
                {
                    total += item.Count;
                    unique++;
                    if (unique <= 1000 && IPAddress.TryParse(item.Ip, out var address) && geo.CountryCode(address) is { } code)
                        countries[code] = countries.GetValueOrDefault(code) + item.Count;
                }
                ports = (await rows.Where(x => x.DestinationPort != null).GroupBy(x => x.DestinationPort)
                    .Select(g => new { Port = g.Key, Count = g.LongCount() }).OrderByDescending(x => x.Count).ThenBy(x => x.Port).Take(10).ToListAsync(token))
                    .Select(x => new PortCountRow(x.Port, x.Count)).ToList();
                hosts = (await rows.Where(x => x.DestinationIp != "").GroupBy(x => x.DestinationIp)
                    .Select(g => new { Key = g.Key, Count = g.LongCount() }).OrderByDescending(x => x.Count).ThenBy(x => x.Key).Take(10).ToListAsync(token))
                    .Select(x => new HostCountRow(x.Key, x.Count)).ToList();
            }

            object? comparison = null;
            if (policyAt is { } instant)
            {
                var point = instant.ToUniversalTime();
                var before = await db.FirewallEvents.AsNoTracking().Where(x => x.Kind == "Firewall" && x.Direction == "in" &&
                    x.ReceivedAt >= point - span && x.ReceivedAt < point).GroupBy(x => x.Action)
                    .Select(g => new { action = g.Key, count = g.LongCount() }).ToListAsync(token);
                var afterEnd = point + span < now ? point + span : now;
                var after = await db.FirewallEvents.AsNoTracking().Where(x => x.Kind == "Firewall" && x.Direction == "in" &&
                    x.ReceivedAt >= point && x.ReceivedAt < afterEnd).GroupBy(x => x.Action)
                    .Select(g => new { action = g.Key, count = g.LongCount() }).ToListAsync(token);
                comparison = new { policyAt = point, beforeFrom = point - span, beforeUntil = point,
                    afterFrom = point, afterUntil = afterEnd, before, after };
            }
            object payload = new { total, unique, countries = countries.OrderByDescending(x => x.Value).Select(x => new { country = x.Key, count = x.Value }),
                unknown = total - countries.Sum(x => x.Value), mappedAddressLimit = 1000, geoIpConfigured = geo.HasCountryDatabase,
                dbIpAttribution = geo.CountryUsesDbIp, maxMindAttribution = geo.UsesMaxMind, geoRulesConfigured = rules.Length > 0,
                iocMeaning = "Blocked sources found in the current KOSMOS threat indicator list",
                ports = ports.Select(x => new { port = x.Port, count = x.Count }),
                hosts = hosts.Select(x => new { x.Key, x.Count, country = TrafficEvidence.ResolveCountry(geo, x.Key) }), comparison };
            return (payload, total);
        }

        if (policyAt.HasValue)
        {
            var (direct, _) = await BuildAsync(ct);
            return Results.Ok(direct);
        }

        var (cached, _) = await cache.GetOrCreateAsync(
            $"overview:connections-opnsense:{action ?? "all"}:{category ?? "all"}:{windowHours}",
            BuildAsync,
            shouldCache: r => r.Total >= 50,
            ct: ct);
        return Results.Ok(cached);
    }
}
