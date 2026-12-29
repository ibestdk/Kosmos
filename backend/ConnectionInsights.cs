using System.Net;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class ConnectionInsights
{
    public static void Map(RouteGroupBuilder api)
    {
        api.MapGet("/overview/connections/opnsense", Get).RequireAuthorization("Operate");
    }

    private static async Task<IResult> Get(Store db, GeoIp geo, IConfiguration config, QueryCache cache, string? action, string? category,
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
            var rows = db.FirewallEvents.AsNoTracking().Where(x => x.Kind == "Firewall" && x.Direction == "in" && x.ReceivedAt >= start && x.ReceivedAt <= now);
            if (action is "Passed" or "Blocked") rows = rows.Where(x => x.Action == action);
            if (category == "geoip") rows = rows.Where(x => x.Action == "Blocked" && rules.Contains(x.Rule));
            if (category == "ioc") rows = rows.Where(x => x.Action == "Blocked" && db.ThreatIndicators.Any(i => i.Ip == x.SourceIp));

            var grouped = rows.GroupBy(x => x.SourceIp).Select(g => new { Ip = g.Key, Count = g.LongCount() });
            long total = 0, unique = 0;
            var countries = new Dictionary<string, long>(StringComparer.Ordinal);
            await foreach (var item in grouped.OrderByDescending(x => x.Count).ThenBy(x => x.Ip).AsAsyncEnumerable().WithCancellation(token))
            {
                total += item.Count;
                unique++;
                if (unique <= 1000 && IPAddress.TryParse(item.Ip, out var address) && geo.CountryCode(address) is { } code)
                    countries[code] = countries.GetValueOrDefault(code) + item.Count;
            }
            var ports = await rows.Where(x => x.DestinationPort != null).GroupBy(x => x.DestinationPort)
                .Select(g => new { port = g.Key, count = g.LongCount() }).OrderByDescending(x => x.count).ThenBy(x => x.port).Take(10).ToListAsync(token);
            var hosts = await rows.Where(x => x.DestinationIp != "").GroupBy(x => x.DestinationIp)
                .Select(g => new { Key = g.Key, Count = g.LongCount() }).OrderByDescending(x => x.Count).ThenBy(x => x.Key).Take(10).ToListAsync(token);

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
                iocMeaning = "Blocked sources found in the current KOSMOS threat indicator list", ports,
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
