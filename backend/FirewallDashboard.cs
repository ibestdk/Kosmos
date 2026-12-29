using System.Data;
using System.Net;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class FirewallEvent
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public DateTimeOffset ReceivedAt { get; set; }
    public DateTimeOffset? OccurredAt { get; set; }
    public string Firewall { get; set; } = "";
    public string Kind { get; set; } = "";
    public string Action { get; set; } = "";
    public string SourceIp { get; set; } = "";
    public string DestinationIp { get; set; } = "";
    public int? DestinationPort { get; set; }
    public string Interface { get; set; } = "";
    public string Direction { get; set; } = "";
    public string Protocol { get; set; } = "";
    public string Rule { get; set; } = "";
    public string? Signature { get; set; }
    public string? RequestId { get; set; }
    public string? Frontend { get; set; }
    public string? Backend { get; set; }
    public string? BackendServer { get; set; }
    public int? HttpStatus { get; set; }
    public int? DurationMs { get; set; }
}

internal static class FirewallDashboard
{
    private sealed record KindActionCountRow(string Kind, string Action, long Count);
    private sealed record InboundIpRankRow(string Bucket, string Ip, long Count, long Blocked);
    private sealed record InboundDestRow(string Ip, long Count, long Passed, long Blocked);

    public static async Task<IResult> Get(Store db, GeoIp geo, IConfiguration config, QueryCache cache, FirewallRollupService rollups, int? hours, string? ip, CancellationToken ct)
    {
        if (ip is not null)
        {
            if (!IPAddress.TryParse(ip, out var address)) return Results.BadRequest();
            ip = address.ToString();
        }

        var windowHours = Math.Clamp(hours ?? 24, 1, 168);

        async Task<(object Payload, long TotalVolume)> BuildAsync(CancellationToken token)
        {
            var now = DateTimeOffset.UtcNow;
            var start = now.AddHours(-windowHours);
            var (useRollup, rollupStartHour, currentHour) = await rollups.ResolveHybridWindowAsync(db, windowHours, now, token);

            await using var snapshot = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, token);
            var events = db.FirewallEvents.AsNoTracking().Where(x => x.ReceivedAt >= start && x.Kind != "HAProxy");

            List<KindActionCountRow> totals;
            List<InboundIpRankRow> ipRanks;
            List<InboundDestRow> inboundDestCandidates;

            if (useRollup)
            {
                totals = await db.Database.SqlQuery<KindActionCountRow>($"""
                    WITH combined AS (
                        SELECT "Kind", "Action", "EventCount" AS cnt
                        FROM "FirewallHourlyRollups"
                        WHERE "Kind" <> 'HAProxy' AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT "Kind", "Action", COUNT(*)::bigint AS cnt
                        FROM "FirewallEvents"
                        WHERE "Kind" <> 'HAProxy' AND "ReceivedAt" >= {currentHour}
                        GROUP BY "Kind", "Action"
                    )
                    SELECT "Kind", "Action", SUM(cnt)::bigint AS "Count"
                    FROM combined
                    GROUP BY "Kind", "Action"
                    """).ToListAsync(token);

                ipRanks = await db.Database.SqlQuery<InboundIpRankRow>($"""
                    WITH combined AS (
                        SELECT "SourceIp" AS ip, "TotalCount" AS cnt, "BlockedCount" AS blk
                        FROM "FirewallSourceIpHourly"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in'
                          AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT "SourceIp" AS ip,
                               COUNT(*)::bigint AS cnt,
                               COUNT(*) FILTER (WHERE "Action" = 'Blocked')::bigint AS blk
                        FROM "FirewallEvents"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "ReceivedAt" >= {currentHour}
                        GROUP BY "SourceIp"
                    ),
                    inbound_ips AS (
                        SELECT ip AS "Ip", SUM(cnt)::bigint AS "Count", SUM(blk)::bigint AS "Blocked"
                        FROM combined
                        GROUP BY ip
                    ),
                    top_blocked AS (
                        SELECT 'blocked'::text AS "Bucket", "Ip", "Count", "Blocked"
                        FROM inbound_ips
                        WHERE "Blocked" > 0
                        ORDER BY "Blocked" DESC, "Ip" ASC
                        LIMIT 8
                    ),
                    top_repeated AS (
                        SELECT 'repeated'::text AS "Bucket", "Ip", "Count", "Blocked"
                        FROM inbound_ips
                        WHERE "Count" > 1
                        ORDER BY "Count" DESC, "Ip" ASC
                        LIMIT 8
                    )
                    SELECT * FROM top_blocked
                    UNION ALL
                    SELECT * FROM top_repeated
                    """).ToListAsync(token);

                inboundDestCandidates = await db.Database.SqlQuery<InboundDestRow>($"""
                    WITH combined AS (
                        SELECT "DestinationIp" AS ip, "TotalCount" AS cnt, "PassedCount" AS pass, "BlockedCount" AS blk
                        FROM "FirewallDestHourly"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "DestinationIp" <> ''
                          AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT "DestinationIp" AS ip,
                               COUNT(*)::bigint AS cnt,
                               COUNT(*) FILTER (WHERE "Action" = 'Passed')::bigint AS pass,
                               COUNT(*) FILTER (WHERE "Action" = 'Blocked')::bigint AS blk
                        FROM "FirewallEvents"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "DestinationIp" <> '' AND "ReceivedAt" >= {currentHour}
                        GROUP BY "DestinationIp"
                    )
                    SELECT ip AS "Ip", SUM(cnt)::bigint AS "Count", SUM(pass)::bigint AS "Passed", SUM(blk)::bigint AS "Blocked"
                    FROM combined
                    GROUP BY ip
                    ORDER BY SUM(cnt) DESC
                    LIMIT 24
                    """).ToListAsync(token);
            }
            else
            {
                totals = (await events.GroupBy(x => new { x.Kind, x.Action })
                    .Select(g => new { g.Key.Kind, g.Key.Action, Count = g.LongCount() }).ToListAsync(token))
                    .Select(x => new KindActionCountRow(x.Kind, x.Action, x.Count)).ToList();

                // Single-pass CTE for both Top Blocked and Top Repeated inbound IPs (avoids 2 full scans)
                ipRanks = await db.Database.SqlQuery<InboundIpRankRow>($"""
                    WITH inbound_ips AS (
                        SELECT "SourceIp" AS "Ip",
                               COUNT(*)::bigint AS "Count",
                               COUNT(*) FILTER (WHERE "Action" = 'Blocked')::bigint AS "Blocked"
                        FROM "FirewallEvents"
                        WHERE "ReceivedAt" >= {start} AND "Kind" = 'Firewall' AND "Direction" = 'in'
                        GROUP BY "SourceIp"
                    ),
                    top_blocked AS (
                        SELECT 'blocked'::text AS "Bucket", "Ip", "Count", "Blocked"
                        FROM inbound_ips
                        WHERE "Blocked" > 0
                        ORDER BY "Blocked" DESC, "Ip" ASC
                        LIMIT 8
                    ),
                    top_repeated AS (
                        SELECT 'repeated'::text AS "Bucket", "Ip", "Count", "Blocked"
                        FROM inbound_ips
                        WHERE "Count" > 1
                        ORDER BY "Count" DESC, "Ip" ASC
                        LIMIT 8
                    )
                    SELECT * FROM top_blocked
                    UNION ALL
                    SELECT * FROM top_repeated
                    """).ToListAsync(token);

                inboundDestCandidates = (await events
                    .Where(x => x.Kind == "Firewall" && x.Direction == "in" && x.DestinationIp != "")
                    .GroupBy(x => x.DestinationIp)
                    .Select(g => new
                    {
                        Ip = g.Key,
                        Count = g.LongCount(),
                        Passed = g.LongCount(x => x.Action == "Passed"),
                        Blocked = g.LongCount(x => x.Action == "Blocked"),
                    })
                    .OrderByDescending(x => x.Count)
                    .Take(24)
                    .ToListAsync(token))
                    .Select(x => new InboundDestRow(x.Ip, x.Count, x.Passed, x.Blocked))
                    .ToList();
            }

            var blocked = ipRanks.Where(x => x.Bucket == "blocked").ToList();
            var repeated = ipRanks.Where(x => x.Bucket == "repeated").ToList();

            var inboundPublicIps = inboundDestCandidates
                .Where(x => IPAddress.TryParse(x.Ip, out var parsed) && !IngressAgentRunner.IsPrivateOrLoopback(parsed))
                .Take(8)
                .ToList();
            var recentQuery = ip is not null ? events.Where(x => x.SourceIp == ip) : events;
            var recent = await recentQuery.OrderByDescending(x => x.ReceivedAt).ThenByDescending(x => x.Id).Take(25)
                .Select(x => new { x.Id, x.ReceivedAt, x.OccurredAt, x.Firewall, x.Kind, x.Action, x.SourceIp,
                    x.DestinationIp, x.DestinationPort, x.Interface, x.Direction, x.Protocol, x.Rule, x.Signature }).ToListAsync(token);
            await snapshot.CommitAsync(token);

            var totalVolume = totals.Sum(x => x.Count);
            object payload = new
            {
                enabled = config.GetValue<bool>("OPNSENSE_SYSLOG_ENABLED"),
                blockedCount = totals.Where(x => x.Kind == "Firewall" && x.Action == "Blocked").Sum(x => x.Count),
                idsCount = totals.Where(x => x.Kind == "Suricata").Sum(x => x.Count),
                telemetrySummary = new
                {
                    audit = totals.Where(x => x.Kind == "Audit").Sum(x => x.Count),
                    auditFail = totals.Where(x => x.Kind == "Audit" && x.Action == "AuthFail").Sum(x => x.Count),
                    gateway = totals.Where(x => x.Kind == "Gateway").Sum(x => x.Count),
                    gatewayAlarms = totals.Where(x => x.Kind == "Gateway" && x.Action is "GatewayDown" or "GatewayAlarm").Sum(x => x.Count),
                    kernel = totals.Where(x => x.Kind == "Kernel").Sum(x => x.Count),
                    openvpn = totals.Where(x => x.Kind == "OpenVPN").Sum(x => x.Count),
                    dns = totals.Where(x => x.Kind == "Dns").Sum(x => x.Count),
                    configd = totals.Where(x => x.Kind == "Configd").Sum(x => x.Count),
                },
                inboundPublicIps = inboundPublicIps.Select(x => new { x.Ip, x.Count, x.Passed, x.Blocked, country = TrafficEvidence.ResolveCountry(geo, x.Ip) }),
                blocked = blocked.Select(x => new { x.Ip, x.Count, x.Blocked, country = TrafficEvidence.ResolveCountry(geo, x.Ip) }),
                repeated = repeated.Select(x => new { x.Ip, x.Count, x.Blocked, country = TrafficEvidence.ResolveCountry(geo, x.Ip) }),
                recent = recent.Select(x => new { x.Id, x.ReceivedAt, x.OccurredAt, x.Firewall, x.Kind, x.Action, x.SourceIp,
                    x.DestinationIp, x.DestinationPort, x.Interface, x.Direction, x.Protocol, x.Rule, x.Signature,
                    sourceCountry = TrafficEvidence.ResolveCountry(geo, x.SourceIp),
                    destinationCountry = TrafficEvidence.ResolveCountry(geo, x.DestinationIp) })
            };
            return (payload, totalVolume);
        }

        if (ip is not null)
        {
            var (direct, _) = await BuildAsync(ct);
            return Results.Ok(direct);
        }

        var (cached, _) = await cache.GetOrCreateAsync(
            $"overview:firewall:{windowHours}",
            BuildAsync,
            shouldCache: r => r.TotalVolume >= 50,
            ct: ct);
        return Results.Ok(cached);
    }

    private sealed record ProxySummary(long Requests, long ClientErrors, long ServerErrors, int? P95Ms);
    private sealed record BackendSummary(string Backend, long Requests, long ServerErrors, int? P95Ms);

    public static async Task<IResult> GetProxy(Store db, GeoIp geo, QueryCache cache, int? hours, string? backend, CancellationToken ct)
    {
        if (backend is { Length: > 128 }) return Results.BadRequest();
        var windowHours = Math.Clamp(hours ?? 24, 1, 168);

        async Task<(object Payload, long TotalRequests)> BuildAsync(CancellationToken token)
        {
            var start = DateTimeOffset.UtcNow.AddHours(-windowHours);
            await using var snapshot = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, token);
            var summary = await db.Database.SqlQuery<ProxySummary>($"""
                SELECT COUNT(*) AS "Requests",
                    COUNT(*) FILTER (WHERE "HttpStatus" BETWEEN 400 AND 499) AS "ClientErrors",
                    COUNT(*) FILTER (WHERE "HttpStatus" BETWEEN 500 AND 599) AS "ServerErrors",
                    percentile_disc(0.95) WITHIN GROUP (ORDER BY "DurationMs") AS "P95Ms"
                FROM "FirewallEvents" WHERE "Kind" = 'HAProxy' AND "ReceivedAt" >= {start}
                """).SingleAsync(token);
            var backends = await db.Database.SqlQuery<BackendSummary>($"""
                SELECT "Backend", COUNT(*) AS "Requests",
                    COUNT(*) FILTER (WHERE "HttpStatus" BETWEEN 500 AND 599) AS "ServerErrors",
                    percentile_disc(0.95) WITHIN GROUP (ORDER BY "DurationMs") AS "P95Ms"
                FROM "FirewallEvents" WHERE "Kind" = 'HAProxy' AND "ReceivedAt" >= {start} AND "Backend" IS NOT NULL
                GROUP BY "Backend" ORDER BY "ServerErrors" DESC, "Requests" DESC, "Backend" LIMIT 12
                """).ToListAsync(token);
            var events = db.FirewallEvents.AsNoTracking().Where(x => x.Kind == "HAProxy" && x.ReceivedAt >= start);
            if (!string.IsNullOrEmpty(backend)) events = events.Where(x => x.Backend == backend);
            var recent = await events
                .OrderByDescending(x => x.ReceivedAt).ThenByDescending(x => x.Id).Take(20)
                .Select(x => new { x.Id, x.ReceivedAt, x.OccurredAt, x.SourceIp, x.Frontend, x.Backend,
                    x.BackendServer, x.HttpStatus, x.DurationMs, x.RequestId }).ToListAsync(token);
            await snapshot.CommitAsync(token);
            object payload = new { summary, backends, recent = recent.Select(x => new { x.Id, x.ReceivedAt, x.OccurredAt, x.SourceIp,
                x.Frontend, x.Backend, x.BackendServer, x.HttpStatus, x.DurationMs, x.RequestId,
                sourceCountry = TrafficEvidence.ResolveCountry(geo, x.SourceIp) }) };
            return (payload, summary.Requests);
        }

        if (!string.IsNullOrEmpty(backend))
        {
            var (direct, _) = await BuildAsync(ct);
            return Results.Ok(direct);
        }

        var (cached, _) = await cache.GetOrCreateAsync(
            $"overview:haproxy:{windowHours}",
            BuildAsync,
            shouldCache: r => r.TotalRequests >= 50,
            ct: ct);
        return Results.Ok(cached);
    }
}
