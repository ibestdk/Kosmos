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
    public static async Task<IResult> Get(Store db, GeoIp geo, IConfiguration config, int? hours, string? ip, CancellationToken ct)
    {
        if (ip is not null)
        {
            if (!IPAddress.TryParse(ip, out var address)) return Results.BadRequest();
            ip = address.ToString();
        }

        var start = DateTimeOffset.UtcNow.AddHours(-Math.Clamp(hours ?? 24, 1, 168));
        await using var snapshot = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);
        var events = db.FirewallEvents.AsNoTracking().Where(x => x.ReceivedAt >= start && x.Kind != "HAProxy");
        var totals = await events.GroupBy(x => new { x.Kind, x.Action })
            .Select(g => new { g.Key.Kind, g.Key.Action, Count = g.LongCount() }).ToListAsync(ct);
        var inbound = events.Where(x => x.Kind == "Firewall" && x.Direction == "in");
        var groups = inbound.GroupBy(x => x.SourceIp).Select(g => new
        {
            Ip = g.Key,
            Count = g.LongCount(),
            Blocked = g.LongCount(x => x.Action == "Blocked")
        });
        var blocked = await groups.Where(x => x.Blocked > 0).OrderByDescending(x => x.Blocked)
            .ThenBy(x => x.Ip).Take(8).ToListAsync(ct);
        var repeated = await groups.Where(x => x.Count > 1).OrderByDescending(x => x.Count)
            .ThenBy(x => x.Ip).Take(8).ToListAsync(ct);
        var inboundDestCandidates = await inbound
            .Where(x => x.DestinationIp != "")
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
            .ToListAsync(ct);
        var inboundPublicIps = inboundDestCandidates
            .Where(x => IPAddress.TryParse(x.Ip, out var parsed) && !IngressAgentRunner.IsPrivateOrLoopback(parsed))
            .Take(8)
            .ToList();
        if (ip is not null) events = events.Where(x => x.SourceIp == ip);
        var recent = await events.OrderByDescending(x => x.ReceivedAt).ThenByDescending(x => x.Id).Take(25)
            .Select(x => new { x.Id, x.ReceivedAt, x.OccurredAt, x.Firewall, x.Kind, x.Action, x.SourceIp,
                x.DestinationIp, x.DestinationPort, x.Interface, x.Direction, x.Protocol, x.Rule, x.Signature }).ToListAsync(ct);
        await snapshot.CommitAsync(ct);
        return Results.Ok(new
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
            inboundPublicIps = inboundPublicIps.Select(x => new { x.Ip, x.Count, x.Passed, x.Blocked }),
            blocked = blocked.Select(x => new { x.Ip, x.Count, x.Blocked, country = TrafficEvidence.ResolveCountry(geo, x.Ip) }),
            repeated = repeated.Select(x => new { x.Ip, x.Count, x.Blocked, country = TrafficEvidence.ResolveCountry(geo, x.Ip) }),
            recent = recent.Select(x => new { x.Id, x.ReceivedAt, x.OccurredAt, x.Firewall, x.Kind, x.Action, x.SourceIp,
                x.DestinationIp, x.DestinationPort, x.Interface, x.Direction, x.Protocol, x.Rule, x.Signature,
                sourceCountry = TrafficEvidence.ResolveCountry(geo, x.SourceIp),
                destinationCountry = TrafficEvidence.ResolveCountry(geo, x.DestinationIp) })
        });
    }

    private sealed record ProxySummary(long Requests, long ClientErrors, long ServerErrors, int? P95Ms);
    private sealed record BackendSummary(string Backend, long Requests, long ServerErrors, int? P95Ms);

    public static async Task<IResult> GetProxy(Store db, GeoIp geo, int? hours, string? backend, CancellationToken ct)
    {
        if (backend is { Length: > 128 }) return Results.BadRequest();
        var start = DateTimeOffset.UtcNow.AddHours(-Math.Clamp(hours ?? 24, 1, 168));
        await using var snapshot = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);
        var summary = await db.Database.SqlQuery<ProxySummary>($"""
            SELECT COUNT(*) AS "Requests",
                COUNT(*) FILTER (WHERE "HttpStatus" BETWEEN 400 AND 499) AS "ClientErrors",
                COUNT(*) FILTER (WHERE "HttpStatus" BETWEEN 500 AND 599) AS "ServerErrors",
                percentile_disc(0.95) WITHIN GROUP (ORDER BY "DurationMs") AS "P95Ms"
            FROM "FirewallEvents" WHERE "Kind" = 'HAProxy' AND "ReceivedAt" >= {start}
            """).SingleAsync(ct);
        var backends = await db.Database.SqlQuery<BackendSummary>($"""
            SELECT "Backend", COUNT(*) AS "Requests",
                COUNT(*) FILTER (WHERE "HttpStatus" BETWEEN 500 AND 599) AS "ServerErrors",
                percentile_disc(0.95) WITHIN GROUP (ORDER BY "DurationMs") AS "P95Ms"
            FROM "FirewallEvents" WHERE "Kind" = 'HAProxy' AND "ReceivedAt" >= {start} AND "Backend" IS NOT NULL
            GROUP BY "Backend" ORDER BY "ServerErrors" DESC, "Requests" DESC, "Backend" LIMIT 12
            """).ToListAsync(ct);
        var events = db.FirewallEvents.AsNoTracking().Where(x => x.Kind == "HAProxy" && x.ReceivedAt >= start);
        if (!string.IsNullOrEmpty(backend)) events = events.Where(x => x.Backend == backend);
        var recent = await events
            .OrderByDescending(x => x.ReceivedAt).ThenByDescending(x => x.Id).Take(20)
            .Select(x => new { x.Id, x.ReceivedAt, x.OccurredAt, x.SourceIp, x.Frontend, x.Backend,
                x.BackendServer, x.HttpStatus, x.DurationMs, x.RequestId }).ToListAsync(ct);
        await snapshot.CommitAsync(ct);
        return Results.Ok(new { summary, backends, recent = recent.Select(x => new { x.Id, x.ReceivedAt, x.OccurredAt, x.SourceIp,
            x.Frontend, x.Backend, x.BackendServer, x.HttpStatus, x.DurationMs, x.RequestId,
            sourceCountry = TrafficEvidence.ResolveCountry(geo, x.SourceIp) }) });
    }
}
