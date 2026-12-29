using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class DashboardPreference
{
    public string UserId { get; set; } = "";
    public string Layout { get; set; } = "";
}

internal static class Dashboard
{
    private const int MaximumRows = 600;
    private const int MaxOriginAddresses = 1000;
    private static readonly HashSet<string> WidgetIds = new(new[]
    {
        "incidents", "active-alerts", "assets", "availability", "security-alerts", "map",
        "map-wazuh", "map-opnsense", "map-haproxy", "map-suricata", "map-sign-ins", "map-other", "ingress-flow",
        "trend", "severity", "health", "affected-assets", "recent-incidents", "integrations", "ai", "firewall", "haproxy",
        "firewall-ports", "ids-signatures", "proxy-errors", "proxy-latency", "wazuh-rules", "zabbix-sites",
        "incident-queue", "sign-in-outcomes", "kosmos-host-health", "iso27001-readiness",
        "host-cpu", "host-ram", "host-disk", "host-io", "host-network",
        "log-write-rate", "disk-forecast", "firewall-peak-traffic", "ingress-traffic-rank"
    }.Concat(ChartWidgets.Ids).Concat(DashboardGraphs.WidgetIds), StringComparer.Ordinal);

    internal sealed record Widget(string Id, int X, int Y, int W, int H);
    internal sealed record Layout(Widget[] Desktop, Widget[] Mobile);
    private sealed record AddressCount(string? Ip, long Count, long Total);
    private sealed record AddressDetail(string? Ip, long Count, long Blocked, long Errors, DateTimeOffset LastSeen);
    private sealed record CountryCount(string Country, long Count);

    public static void Map(RouteGroupBuilder api)
    {
        api.MapGet("/overview/layout", GetLayout);
        api.MapPut("/overview/layout", SaveLayout);
        api.MapDelete("/overview/layout", ResetLayout);
        api.MapGet("/overview/connections", GetConnections);
        api.MapGet("/overview/connections/country-ips", GetCountryIps);
        ConnectionInsights.Map(api);
        api.MapGet("/overview/firewall", FirewallDashboard.Get).RequireAuthorization("Operate");
        api.MapGet("/overview/haproxy", FirewallDashboard.GetProxy).RequireAuthorization("Operate");
        api.MapGet("/overview/source-widgets/{widget}", SourceWidgets.Get);
        api.MapGet("/overview/charts/{widget}", ChartWidgets.Get);
        api.MapGet("/overview/graphs/summary", DashboardGraphs.GetSummary);
        api.MapGet("/firewall/events", FirewallExplorer.Get).RequireAuthorization("Operate");
    }

    private static async Task<IResult> GetLayout(HttpContext c, Store db, CancellationToken ct)
    {
        var user = c.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (user is null) return Results.Unauthorized();
        var layout = await db.DashboardPreferences.Where(x => x.UserId == user).Select(x => x.Layout).SingleOrDefaultAsync(ct);
        return Results.Content(layout ?? "null", "application/json");
    }

    private static async Task<IResult> SaveLayout(Layout input, HttpContext c, Store db, CancellationToken ct)
    {
        var user = c.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (user is null) return Results.Unauthorized();
        if (!Valid(input.Desktop, 24) || !Valid(input.Mobile, 12) ||
            !input.Desktop.Select(x => x.Id).ToHashSet(StringComparer.Ordinal).SetEquals(input.Mobile.Select(x => x.Id)))
            return Results.BadRequest(new { error = "The dashboard positions or sizes are invalid." });

        var json = JsonSerializer.Serialize(input, Ingestion.Json);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "DashboardPreferences" ("UserId", "Layout")
            VALUES ({user}, {json})
            ON CONFLICT ("UserId") DO UPDATE SET "Layout" = EXCLUDED."Layout"
            """, ct);
        return Results.NoContent();
    }

    private static async Task<IResult> ResetLayout(HttpContext c, Store db, CancellationToken ct)
    {
        var user = c.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (user is null) return Results.Unauthorized();
        await db.DashboardPreferences.Where(x => x.UserId == user).ExecuteDeleteAsync(ct);
        return Results.NoContent();
    }

    private static bool Valid(Widget[]? widgets, int columns)
    {
        if (widgets is null || widgets.Length > WidgetIds.Count) return false;
        var ids = new HashSet<string>(StringComparer.Ordinal);
        for (var i = 0; i < widgets.Length; i++)
        {
            var w = widgets[i];
            if (w is null || w.Id is null || !WidgetIds.Contains(w.Id) || !ids.Add(w.Id) ||
                w.W < 1 || w.W > columns || w.H < 1 || w.H > 60 ||
                w.X < 0 || w.X > columns - w.W || w.Y < 0 || w.Y > MaximumRows - w.H)
                return false;
            var (minWidth, minHeight) = w.Id switch
            {
                "map" or "map-wazuh" or "map-opnsense" or "map-haproxy" or "map-suricata" or "map-sign-ins" or "map-other" => (6, 10),
                "graph-neural-topology" => (8, 10),
                "incidents" or "active-alerts" or "assets" or "availability" or "security-alerts" => (3, 3),
                _ => (5, 5)
            };
            if (w.W < minWidth || w.H < minHeight) return false;
            for (var j = 0; j < i; j++)
            {
                var p = widgets[j];
                if (w.X < p.X + p.W && w.X + w.W > p.X && w.Y < p.Y + p.H && w.Y + w.H > p.Y) return false;
            }
        }
        return true;
    }

    private static async Task<IResult> GetConnections(string? source, int? hours, HttpContext c, Store db, GeoIp geo, QueryCache cache, FirewallRollupService rollups, CancellationToken ct)
    {
        var windowHours = Math.Clamp(hours ?? 24, 1, 168);
        if (source == "sign-ins")
        {
            if (!c.User.IsInRole("Admin")) return Results.Forbid();
            var (signInRes, _) = await cache.GetOrCreateAsync(
                $"overview:connections:sign-ins:{windowHours}",
                async token =>
                {
                    var start = DateTimeOffset.UtcNow.AddHours(-windowHours);
                    var loginStats = await db.Activities.AsNoTracking()
                        .Where(x => x.Entity == "Authentication" && x.Action == "Login" && x.At >= start)
                        .GroupBy(x => x.Country)
                        .Select(g => new { Country = g.Key, Count = g.LongCount() })
                        .ToListAsync(token);
                    var countries = new Dictionary<string, long>(StringComparer.Ordinal);
                    foreach (var group in loginStats) Add(countries, group.Country, group.Count);
                    var total = loginStats.Sum(x => x.Count);
                    return (MapResult(countries, total, geo), total);
                },
                shouldCache: r => r.total >= 50,
                ct: ct);
            return signInRes;
        }

        var normalized = string.IsNullOrWhiteSpace(source) ? "wazuh" : source;
        if (normalized is not ("wazuh" or "opnsense" or "haproxy" or "suricata" or "other")) return Results.BadRequest();
        var operate = c.User.IsInRole("Admin") || c.User.IsInRole("Operator");
        if (normalized is "opnsense" or "haproxy" or "suricata" && !operate) return Results.Forbid();

        var isWazuh = normalized == "wazuh";
        var isOpnsense = normalized == "opnsense";
        var isHaproxy = normalized == "haproxy";
        var isSuricata = normalized == "suricata";
        var isOther = normalized == "other";
        var includeFirewallOther = isOther && operate;

        var (result, _) = await cache.GetOrCreateAsync(
            $"overview:connections:{normalized}:{windowHours}:{includeFirewallOther}",
            async token =>
            {
                var now = DateTimeOffset.UtcNow;
                var start = now.AddHours(-windowHours);
                var (useRollup, rollupStartHour, currentHour) = isWazuh
                    ? (false, default, default)
                    : await rollups.ResolveHybridWindowAsync(db, windowHours, now, token);

                List<AddressCount> origins;
                if (useRollup)
                {
                    origins = await db.Database.SqlQuery<AddressCount>($"""
                        WITH raw_origins AS (
                            SELECT "SourceIp" AS "Ip", SUM("TotalCount")::bigint AS "Count"
                            FROM "FirewallSourceIpHourly"
                            WHERE {isOpnsense} AND "Kind" = 'Firewall' AND "Direction" = 'in'
                              AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                            FROM "FirewallEvents"
                            WHERE {isOpnsense} AND "Kind" = 'Firewall' AND "Direction" = 'in' AND "ReceivedAt" >= {currentHour}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", SUM("TotalCount")::bigint AS "Count"
                            FROM "FirewallSourceIpHourly"
                            WHERE {isHaproxy} AND "Kind" = 'HAProxy'
                              AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                            FROM "FirewallEvents"
                            WHERE {isHaproxy} AND "Kind" = 'HAProxy' AND "ReceivedAt" >= {currentHour}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", SUM("TotalCount")::bigint AS "Count"
                            FROM "FirewallSourceIpHourly"
                            WHERE {isSuricata} AND "Kind" = 'Suricata'
                              AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                            FROM "FirewallEvents"
                            WHERE {isSuricata} AND "Kind" = 'Suricata' AND "ReceivedAt" >= {currentHour}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                            FROM "Alerts"
                            WHERE {isOther} AND "Source" <> 'wazuh' AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "LastSeen" >= {start}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", SUM("TotalCount")::bigint AS "Count"
                            FROM "FirewallSourceIpHourly"
                            WHERE {includeFirewallOther} AND "Kind" NOT IN ('Firewall', 'HAProxy', 'Suricata')
                              AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                            FROM "FirewallEvents"
                            WHERE {includeFirewallOther} AND "Kind" NOT IN ('Firewall', 'HAProxy', 'Suricata') AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "ReceivedAt" >= {currentHour}
                            GROUP BY "SourceIp"
                        ),
                        origins AS (
                            SELECT "Ip", SUM("Count")::bigint AS "Count"
                            FROM raw_origins
                            GROUP BY "Ip"
                        )
                        SELECT "Ip", "Count", SUM("Count") OVER ()::bigint AS "Total"
                        FROM origins ORDER BY "Count" DESC, "Ip" NULLS LAST LIMIT {MaxOriginAddresses}
                        """).ToListAsync(token);
                }
                else
                {
                    origins = await db.Database.SqlQuery<AddressCount>($"""
                        WITH raw_origins AS (
                            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                            FROM "Alerts"
                            WHERE {isWazuh} AND "Source" = 'wazuh' AND "LastSeen" >= {start}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                            FROM "FirewallEvents"
                            WHERE {isOpnsense} AND "Kind" = 'Firewall' AND "Direction" = 'in' AND "ReceivedAt" >= {start}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                            FROM "FirewallEvents"
                            WHERE {isHaproxy} AND "Kind" = 'HAProxy' AND "ReceivedAt" >= {start}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                            FROM "FirewallEvents"
                            WHERE {isSuricata} AND "Kind" = 'Suricata' AND "ReceivedAt" >= {start}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                            FROM "Alerts"
                            WHERE {isOther} AND "Source" <> 'wazuh' AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "LastSeen" >= {start}
                            GROUP BY "SourceIp"
                            UNION ALL
                            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                            FROM "FirewallEvents"
                            WHERE {includeFirewallOther} AND "Kind" NOT IN ('Firewall', 'HAProxy', 'Suricata') AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "ReceivedAt" >= {start}
                            GROUP BY "SourceIp"
                        ),
                        origins AS (
                            SELECT "Ip", SUM("Count")::bigint AS "Count"
                            FROM raw_origins
                            GROUP BY "Ip"
                        )
                        SELECT "Ip", "Count", SUM("Count") OVER ()::bigint AS "Total"
                        FROM origins ORDER BY "Count" DESC, "Ip" NULLS LAST LIMIT {MaxOriginAddresses}
                        """).ToListAsync(token);
                }

                var sourceCountries = new Dictionary<string, long>(StringComparer.Ordinal);
                foreach (var row in origins)
                {
                    if (IPAddress.TryParse(row.Ip, out var address))
                        Add(sourceCountries, geo.CountryCode(address), row.Count);
                }
                var total = origins.FirstOrDefault()?.Total ?? 0;
                return (MapResult(sourceCountries, total, geo), total);
            },
            shouldCache: r => r.total >= 50,
            ct: ct);
        return result;
    }

    private static async Task<IResult> GetCountryIps(
        string? source,
        string? country,
        int? hours,
        int? limit,
        HttpContext c,
        Store db,
        GeoIp geo,
        CancellationToken ct)
    {
        var code = country?.Trim().ToUpperInvariant();
        if (code is not { Length: 2 } || !code.All(char.IsAsciiLetterUpper))
            return Results.BadRequest(new { error = "Country must be a valid 2-letter ISO code." });

        var windowHours = Math.Clamp(hours ?? 24, 1, 168);
        var maxItems = Math.Clamp(limit ?? 10, 1, 50);
        var start = DateTimeOffset.UtcNow.AddHours(-windowHours);
        var normalized = string.IsNullOrWhiteSpace(source) ? "wazuh" : source.Trim().ToLowerInvariant();

        if (normalized == "sign-ins")
        {
            if (!c.User.IsInRole("Admin")) return Results.Forbid();
            var logins = await db.Activities.AsNoTracking()
                .Where(x => x.Entity == "Authentication" && x.Action == "Login" && x.Country == code && x.IpAddress != null && x.IpAddress != "" && x.At >= start)
                .GroupBy(x => x.IpAddress!)
                .Select(g => new
                {
                    ip = g.Key,
                    count = g.LongCount(),
                    blocked = g.LongCount(x => x.Outcome == "Failed" || x.Outcome == "Denied"),
                    errors = 0L,
                    lastSeen = g.Max(x => x.At),
                })
                .OrderByDescending(x => x.count)
                .ThenByDescending(x => x.lastSeen)
                .Take(maxItems)
                .ToListAsync(ct);

            return Results.Ok(new
            {
                source = normalized,
                country = code,
                hours = windowHours,
                totalMatchedIps = logins.Count,
                items = logins,
            });
        }

        if (normalized is not ("wazuh" or "opnsense" or "haproxy" or "suricata" or "other"))
            return Results.BadRequest(new { error = "Unsupported connection source." });

        var operate = c.User.IsInRole("Admin") || c.User.IsInRole("Operator");
        if (normalized is "opnsense" or "haproxy" or "suricata" && !operate)
            return Results.Forbid();

        var isWazuh = normalized == "wazuh";
        var isOpnsense = normalized == "opnsense";
        var isHaproxy = normalized == "haproxy";
        var isSuricata = normalized == "suricata";
        var isOther = normalized == "other";
        var includeFirewallOther = isOther && operate;

        var candidates = await db.Database.SqlQuery<AddressDetail>($"""
            WITH raw_ips AS (
                SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count",
                       0::bigint AS "Blocked",
                       SUM(CASE WHEN "Severity" >= 3 THEN 1 ELSE 0 END)::bigint AS "Errors",
                       MAX("LastSeen") AS "LastSeen"
                FROM "Alerts"
                WHERE {isWazuh} AND "Source" = 'wazuh' AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "LastSeen" >= {start}
                GROUP BY "SourceIp"
                UNION ALL
                SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count",
                       SUM(CASE WHEN "Action" = 'Blocked' THEN 1 ELSE 0 END)::bigint AS "Blocked",
                       0::bigint AS "Errors",
                       MAX("ReceivedAt") AS "LastSeen"
                FROM "FirewallEvents"
                WHERE {isOpnsense} AND "Kind" = 'Firewall' AND "Direction" = 'in' AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "ReceivedAt" >= {start}
                GROUP BY "SourceIp"
                UNION ALL
                SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count",
                       0::bigint AS "Blocked",
                       SUM(CASE WHEN "HttpStatus" >= 500 THEN 1 ELSE 0 END)::bigint AS "Errors",
                       MAX("ReceivedAt") AS "LastSeen"
                FROM "FirewallEvents"
                WHERE {isHaproxy} AND "Kind" = 'HAProxy' AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "ReceivedAt" >= {start}
                GROUP BY "SourceIp"
                UNION ALL
                SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count",
                       SUM(CASE WHEN "Action" = 'Blocked' THEN 1 ELSE 0 END)::bigint AS "Blocked",
                       COUNT(*)::bigint AS "Errors",
                       MAX("ReceivedAt") AS "LastSeen"
                FROM "FirewallEvents"
                WHERE {isSuricata} AND "Kind" = 'Suricata' AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "ReceivedAt" >= {start}
                GROUP BY "SourceIp"
                UNION ALL
                SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count",
                       0::bigint AS "Blocked",
                       SUM(CASE WHEN "Severity" >= 3 THEN 1 ELSE 0 END)::bigint AS "Errors",
                       MAX("LastSeen") AS "LastSeen"
                FROM "Alerts"
                WHERE {isOther} AND "Source" <> 'wazuh' AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "LastSeen" >= {start}
                GROUP BY "SourceIp"
                UNION ALL
                SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count",
                       SUM(CASE WHEN "Action" = 'Blocked' THEN 1 ELSE 0 END)::bigint AS "Blocked",
                       SUM(CASE WHEN "HttpStatus" >= 500 THEN 1 ELSE 0 END)::bigint AS "Errors",
                       MAX("ReceivedAt") AS "LastSeen"
                FROM "FirewallEvents"
                WHERE {includeFirewallOther} AND "Kind" NOT IN ('Firewall', 'HAProxy', 'Suricata') AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "ReceivedAt" >= {start}
                GROUP BY "SourceIp"
            )
            SELECT "Ip",
                   SUM("Count")::bigint AS "Count",
                   SUM("Blocked")::bigint AS "Blocked",
                   SUM("Errors")::bigint AS "Errors",
                   MAX("LastSeen") AS "LastSeen"
            FROM raw_ips
            GROUP BY "Ip"
            ORDER BY SUM("Count") DESC, "Ip" ASC
            LIMIT {MaxOriginAddresses}
            """).ToListAsync(ct);

        var matched = new List<object>(maxItems);
        var totalMatched = 0;
        foreach (var row in candidates)
        {
            if (!IPAddress.TryParse(row.Ip, out var address)) continue;
            if (!string.Equals(geo.CountryCode(address), code, StringComparison.Ordinal)) continue;
            totalMatched++;
            if (matched.Count < maxItems)
            {
                matched.Add(new
                {
                    ip = address.ToString(),
                    count = row.Count,
                    blocked = row.Blocked,
                    errors = row.Errors,
                    lastSeen = row.LastSeen,
                });
            }
        }

        return Results.Ok(new
        {
            source = normalized,
            country = code,
            hours = windowHours,
            totalMatchedIps = totalMatched,
            items = matched,
        });
    }

    private static void Add(Dictionary<string, long> countries, string? country, long count)
    {
        if (country is { Length: 2 } && country.All(char.IsAsciiLetterUpper))
            countries[country] = countries.GetValueOrDefault(country) + count;
    }

    private static IResult MapResult(Dictionary<string, long> countries, long total, GeoIp geo)
    {
        var mapped = countries.Select(x => new CountryCount(x.Key, x.Value))
            .OrderByDescending(x => x.Count).ThenBy(x => x.Country).ToArray();
        return Results.Ok(new { countries = mapped, total, unknown = total - mapped.Sum(x => x.Count),
            geoIpConfigured = geo.HasCountryDatabase, maxMindAttribution = geo.UsesMaxMind, dbIpAttribution = geo.CountryUsesDbIp });
    }
}
