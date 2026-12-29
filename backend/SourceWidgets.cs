using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class SourceWidgets
{
    private sealed record Row(string Label, long Value, string? Detail = null, string? Key = null);
    private sealed record ProtoPortCountRow(string Protocol, int Port, long Count);

    public static async Task<IResult> Get(string widget, int? hours, Store db, QueryCache cache, FirewallRollupService rollups, HttpContext http, CancellationToken ct)
    {
        if (widget is "firewall-ports" or "ids-signatures" or "proxy-errors" or "proxy-latency" &&
            !http.User.IsInRole("Admin") && !http.User.IsInRole("Operator"))
            return Results.Forbid();
        if (widget == "sign-in-outcomes" && !http.User.IsInRole("Admin")) return Results.Forbid();

        var windowHours = Math.Clamp(hours ?? 24, 1, 168);
        if (widget is not ("firewall-ports" or "ids-signatures" or "proxy-errors" or "proxy-latency"
            or "wazuh-rules" or "zabbix-sites" or "incident-queue" or "sign-in-outcomes"))
            return Results.NotFound();

        var (payload, _) = await cache.GetOrCreateAsync(
            $"overview:source-widget:{widget}:{windowHours}",
            async token =>
            {
                var now = DateTimeOffset.UtcNow;
                var start = now.AddHours(-windowHours);
                var network = db.FirewallEvents.AsNoTracking().Where(x => x.ReceivedAt >= start);
                switch (widget)
                {
                    case "firewall-ports":
                    {
                        var (useRollup, rollupStartHour, currentHour) = await rollups.ResolveHybridWindowAsync(db, windowHours, now, token);
                        if (useRollup)
                        {
                            var ports = await db.Database.SqlQuery<ProtoPortCountRow>($"""
                                WITH combined AS (
                                    SELECT "Protocol" AS proto, "DestinationPort" AS port, "BlockedCount" AS cnt
                                    FROM "FirewallDestHourly"
                                    WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "DestinationPort" >= 0 AND "BlockedCount" > 0
                                      AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                                    UNION ALL
                                    SELECT "Protocol" AS proto, "DestinationPort" AS port, COUNT(*)::bigint AS cnt
                                    FROM "FirewallEvents"
                                    WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "Action" = 'Blocked' AND "DestinationPort" IS NOT NULL
                                      AND "ReceivedAt" >= {currentHour}
                                    GROUP BY "Protocol", "DestinationPort"
                                )
                                SELECT proto AS "Protocol", port AS "Port", SUM(cnt)::bigint AS "Count"
                                FROM combined
                                GROUP BY proto, port
                                ORDER BY SUM(cnt) DESC, port ASC, proto ASC
                                LIMIT 10
                                """).ToListAsync(token);
                            var rows = ports.Select(x => new Row($"{x.Protocol.ToUpperInvariant()} {x.Port}", x.Count)).ToArray();
                            return ((object)rows, rows.Sum(r => r.Value));
                        }
                        else
                        {
                            var ports = await network.Where(x => x.Kind == "Firewall" && x.Direction == "in" &&
                                x.Action == "Blocked" && x.DestinationPort != null)
                                .GroupBy(x => new { x.Protocol, x.DestinationPort })
                                .Select(g => new { g.Key.Protocol, Port = g.Key.DestinationPort, Count = g.LongCount() })
                                .OrderByDescending(x => x.Count).ThenBy(x => x.Port).ThenBy(x => x.Protocol).Take(10).ToListAsync(token);
                            var rows = ports.Select(x => new Row($"{x.Protocol.ToUpperInvariant()} {x.Port}", x.Count)).ToArray();
                            return ((object)rows, rows.Sum(r => r.Value));
                        }
                    }
                    case "ids-signatures":
                    {
                        var signatures = await network.Where(x => x.Kind == "Suricata" && x.Signature != null)
                            .GroupBy(x => x.Signature!).Select(g => new { Name = g.Key, Count = g.LongCount() })
                            .OrderByDescending(x => x.Count).ThenBy(x => x.Name).Take(10).ToListAsync(token);
                        var rows = signatures.Select(x => new Row(x.Name, x.Count)).ToArray();
                        return ((object)rows, rows.Sum(r => r.Value));
                    }
                    case "proxy-errors":
                    {
                        var errors = await network.Where(x => x.Kind == "HAProxy" && x.Backend != null && x.HttpStatus >= 400 && x.HttpStatus < 600)
                            .GroupBy(x => x.Backend!).Select(g => new { Name = g.Key, Count = g.LongCount(),
                                Server = g.LongCount(x => x.HttpStatus >= 500) })
                            .OrderByDescending(x => x.Count).ThenBy(x => x.Name).Take(10).ToListAsync(token);
                        var rows = errors.Select(x => new Row(x.Name, x.Count, $"{x.Server} HTTP 5xx")).ToArray();
                        return ((object)rows, rows.Sum(r => r.Value));
                    }
                    case "proxy-latency":
                    {
                        var rows = await db.Database.SqlQuery<Row>($"""
                            SELECT "Backend" AS "Label", percentile_disc(0.95) WITHIN GROUP (ORDER BY "DurationMs")::bigint AS "Value",
                                COUNT(*)::text || ' requests' AS "Detail", NULL::text AS "Key"
                            FROM "FirewallEvents"
                            WHERE "Kind" = 'HAProxy' AND "ReceivedAt" >= {start} AND "Backend" IS NOT NULL AND "DurationMs" IS NOT NULL
                            GROUP BY "Backend" ORDER BY "Value" DESC, "Label" LIMIT 10
                            """).ToListAsync(token);
                        return ((object)rows, rows.Count >= 5 ? 100L : 0L);
                    }
                    case "wazuh-rules":
                    {
                        var rules = await db.Alerts.Where(x => x.Source == "wazuh" && x.LastSeen >= start && x.RuleId != null)
                            .GroupBy(x => x.RuleId!).Select(g => new
                            {
                                Rule = g.Key, Count = g.LongCount(), LastSeen = g.Max(x => x.LastSeen),
                                Title = g.OrderByDescending(x => x.LastSeen).ThenBy(x => x.Id).Select(x => x.Title).First()
                            }).OrderByDescending(x => x.Count).ThenBy(x => x.Rule).Take(10).ToListAsync(token);
                        var rows = rules.Select(x => new
                        {
                            Label = x.Title, Value = x.Count, Detail = $"Rule {x.Rule} · alert groups", Key = x.Rule, x.LastSeen
                        }).ToArray();
                        return ((object)rows, rules.Sum(r => r.Count));
                    }
                    case "zabbix-sites":
                    {
                        var sites = await db.Alerts.Where(x => x.Source == "zabbix" && x.SourceStatus == "Active")
                            .GroupBy(x => x.Site).Select(g => new { Site = g.Key, Count = g.LongCount() })
                            .OrderByDescending(x => x.Count).ThenBy(x => x.Site).Take(10).ToListAsync(token);
                        var rows = sites.Select(x => new Row(x.Site, x.Count, Key: x.Site)).ToArray();
                        return ((object)rows, rows.Sum(r => r.Value));
                    }
                    case "incident-queue":
                    {
                        var queue = await db.Incidents.Where(x => x.ClosedAt == null)
                            .GroupBy(x => x.Status).Select(g => new { Status = g.Key, Count = g.LongCount() })
                            .OrderByDescending(x => x.Count).ThenBy(x => x.Status).ToListAsync(token);
                        var rows = queue.Select(x => new Row(x.Status, x.Count, Key: x.Status)).ToArray();
                        return ((object)rows, rows.Sum(r => r.Value));
                    }
                    case "sign-in-outcomes":
                    {
                        var outcomes = await db.Activities.Where(x => x.Entity == "Authentication" && x.Action == "Login" && x.At >= start)
                            .GroupBy(x => new { x.AuthenticationMethod, x.Outcome })
                            .Select(g => new { g.Key.AuthenticationMethod, g.Key.Outcome, Count = g.LongCount() })
                            .OrderByDescending(x => x.Count).Take(10).ToListAsync(token);
                        var rows = outcomes.Select(x => new Row(x.AuthenticationMethod ?? "Unknown", x.Count, x.Outcome)).ToArray();
                        return ((object)rows, rows.Sum(r => r.Value));
                    }
                    default:
                        return ((object)Array.Empty<Row>(), 0L);
                }
            },
            shouldCache: r => r.Item2 >= 50,
            ct: ct);

        return Results.Ok(payload);
    }
}
