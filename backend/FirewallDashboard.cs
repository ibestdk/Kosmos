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
}

internal static class FirewallDashboard
{
    public static async Task<IResult> Get(Store db, IConfiguration config, int? hours, string? ip, CancellationToken ct)
    {
        if (ip is not null)
        {
            if (!IPAddress.TryParse(ip, out var address)) return Results.BadRequest();
            ip = address.ToString();
        }

        var start = DateTimeOffset.UtcNow.AddHours(-Math.Clamp(hours ?? 24, 1, 168));
        var events = db.FirewallEvents.AsNoTracking().Where(x => x.ReceivedAt >= start);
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
        if (ip is not null) events = events.Where(x => x.SourceIp == ip);
        var recent = await events.OrderByDescending(x => x.ReceivedAt).ThenByDescending(x => x.Id).Take(25)
            .ToListAsync(ct);
        return Results.Ok(new
        {
            enabled = config.GetValue<bool>("OPNSENSE_SYSLOG_ENABLED"),
            blockedCount = totals.Where(x => x.Kind == "Firewall" && x.Action == "Blocked").Sum(x => x.Count),
            idsCount = totals.Where(x => x.Kind == "Suricata").Sum(x => x.Count),
            blocked, repeated, recent
        });
    }
}
