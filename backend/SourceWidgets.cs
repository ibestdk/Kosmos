using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class SourceWidgets
{
    private sealed record Row(string Label, long Value, string? Detail = null, string? Key = null);

    public static async Task<IResult> Get(string widget, int? hours, Store db, HttpContext http, CancellationToken ct)
    {
        var start = DateTimeOffset.UtcNow.AddHours(-Math.Clamp(hours ?? 24, 1, 168));
        var network = db.FirewallEvents.AsNoTracking().Where(x => x.ReceivedAt >= start);
        if (widget is "firewall-ports" or "ids-signatures" or "proxy-errors" or "proxy-latency" &&
            !http.User.IsInRole("Admin") && !http.User.IsInRole("Operator"))
            return Results.Forbid();
        if (widget == "sign-in-outcomes" && !http.User.IsInRole("Admin")) return Results.Forbid();

        switch (widget)
        {
            case "firewall-ports":
                var ports = await network.Where(x => x.Kind == "Firewall" && x.Direction == "in" &&
                    x.Action == "Blocked" && x.DestinationPort != null)
                    .GroupBy(x => new { x.Protocol, x.DestinationPort })
                    .Select(g => new { g.Key.Protocol, Port = g.Key.DestinationPort, Count = g.LongCount() })
                    .OrderByDescending(x => x.Count).ThenBy(x => x.Port).ThenBy(x => x.Protocol).Take(10).ToListAsync(ct);
                return Results.Ok(ports.Select(x => new Row($"{x.Protocol.ToUpperInvariant()} {x.Port}", x.Count)));
            case "ids-signatures":
                var signatures = await network.Where(x => x.Kind == "Suricata" && x.Signature != null)
                    .GroupBy(x => x.Signature!).Select(g => new { Name = g.Key, Count = g.LongCount() })
                    .OrderByDescending(x => x.Count).ThenBy(x => x.Name).Take(10).ToListAsync(ct);
                return Results.Ok(signatures.Select(x => new Row(x.Name, x.Count)));
            case "proxy-errors":
                var errors = await network.Where(x => x.Kind == "HAProxy" && x.Backend != null && x.HttpStatus >= 400 && x.HttpStatus < 600)
                    .GroupBy(x => x.Backend!).Select(g => new { Name = g.Key, Count = g.LongCount(),
                        Server = g.LongCount(x => x.HttpStatus >= 500) })
                    .OrderByDescending(x => x.Count).ThenBy(x => x.Name).Take(10).ToListAsync(ct);
                return Results.Ok(errors.Select(x => new Row(x.Name, x.Count, $"{x.Server} HTTP 5xx")));
            case "proxy-latency":
                return Results.Ok(await db.Database.SqlQuery<Row>($"""
                    SELECT "Backend" AS "Label", percentile_disc(0.95) WITHIN GROUP (ORDER BY "DurationMs")::bigint AS "Value",
                        COUNT(*)::text || ' requests' AS "Detail", NULL::text AS "Key"
                    FROM "FirewallEvents"
                    WHERE "Kind" = 'HAProxy' AND "ReceivedAt" >= {start} AND "Backend" IS NOT NULL AND "DurationMs" IS NOT NULL
                    GROUP BY "Backend" ORDER BY "Value" DESC, "Label" LIMIT 10
                    """).ToListAsync(ct));
            case "wazuh-rules":
                var rules = await db.Alerts.Where(x => x.Source == "wazuh" && x.LastSeen >= start && x.RuleId != null)
                    .GroupBy(x => x.RuleId!).Select(g => new
                    {
                        Rule = g.Key, Count = g.LongCount(), LastSeen = g.Max(x => x.LastSeen),
                        Title = g.OrderByDescending(x => x.LastSeen).ThenBy(x => x.Id).Select(x => x.Title).First()
                    }).OrderByDescending(x => x.Count).ThenBy(x => x.Rule).Take(10).ToListAsync(ct);
                return Results.Ok(rules.Select(x => new
                {
                    Label = x.Title, Value = x.Count, Detail = $"Rule {x.Rule} · alert groups", Key = x.Rule, x.LastSeen
                }));
            case "zabbix-sites":
                var sites = await db.Alerts.Where(x => x.Source == "zabbix" && x.SourceStatus == "Active")
                    .GroupBy(x => x.Site).Select(g => new { Site = g.Key, Count = g.LongCount() })
                    .OrderByDescending(x => x.Count).ThenBy(x => x.Site).Take(10).ToListAsync(ct);
                return Results.Ok(sites.Select(x => new Row(x.Site, x.Count, Key: x.Site)));
            case "incident-queue":
                var queue = await db.Incidents.Where(x => x.ClosedAt == null)
                    .GroupBy(x => x.Status).Select(g => new { Status = g.Key, Count = g.LongCount() })
                    .OrderByDescending(x => x.Count).ThenBy(x => x.Status).ToListAsync(ct);
                return Results.Ok(queue.Select(x => new Row(x.Status, x.Count, Key: x.Status)));
            case "sign-in-outcomes":
                var outcomes = await db.Activities.Where(x => x.Entity == "Authentication" && x.Action == "Login" && x.At >= start)
                    .GroupBy(x => new { x.AuthenticationMethod, x.Outcome })
                    .Select(g => new { g.Key.AuthenticationMethod, g.Key.Outcome, Count = g.LongCount() })
                    .OrderByDescending(x => x.Count).Take(10).ToListAsync(ct);
                return Results.Ok(outcomes.Select(x => new Row(x.AuthenticationMethod ?? "Unknown", x.Count, x.Outcome)));
            default:
                return Results.NotFound();
        }
    }
}
