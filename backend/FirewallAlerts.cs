using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class FirewallAlerts
{
    private sealed record Signal(string Interface, string? Ip, long Count);

    public static async Task Queue(Store db, IConfiguration config, DateTimeOffset now, bool managedBlocks, bool managedPorts, CancellationToken ct)
    {
        if (!config.GetValue<bool>("OPNSENSE_BURST_ALERTS") || managedBlocks && managedPorts) return;
        var end = DateTimeOffset.FromUnixTimeSeconds(now.ToUnixTimeSeconds() / 300 * 300);
        var start = end.AddMinutes(-5);
        var prefix = $"firewall:{start.ToUnixTimeSeconds()}:";
        var ports = Math.Clamp(config.GetValue("OPNSENSE_SCAN_PORTS", 10), 2, 65535);
        var threshold = Math.Clamp(config.GetValue("OPNSENSE_BLOCK_THRESHOLD", 300), 2, 1_000_000);
        var interfaces = (config["OPNSENSE_ALERT_INTERFACES"] ?? "").Split(',',
            StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        var signals = await db.Database.SqlQuery<Signal>($"""
            WITH observed AS (
                SELECT "Interface", "SourceIp", "DestinationPort", "Action"
                FROM "FirewallEvents"
                WHERE "Kind" = 'Firewall' AND "Direction" = 'in'
                    AND "ReceivedAt" >= {start} AND "ReceivedAt" < {end}
                    AND ({interfaces.Length} = 0 OR "Interface" = ANY({interfaces}))
                    AND NOT ("SourceIp"::inet <<= 'fe80::/10'::inet OR "SourceIp"::inet <<= '169.254.0.0/16'::inet)
            )
            SELECT * FROM (
                SELECT "Interface", "SourceIp" AS "Ip", COUNT(DISTINCT "DestinationPort") AS "Count"
                FROM observed WHERE NOT {managedPorts} AND "Action" = 'Blocked'
                GROUP BY "Interface", "SourceIp" HAVING COUNT(DISTINCT "DestinationPort") >= {ports}
                ORDER BY "Count" DESC, "Interface", "Ip" LIMIT 12
            ) ports
            UNION ALL
            SELECT * FROM (
                SELECT "Interface", NULL::text AS "Ip", COUNT(*) AS "Count"
                FROM observed WHERE NOT {managedBlocks} AND "Action" = 'Blocked'
                GROUP BY "Interface" HAVING COUNT(*) >= {threshold}
                ORDER BY "Count" DESC, "Interface" LIMIT 12
            ) blocks
            """).ToListAsync(ct);
        if (signals.Count == 0) return;
        var seen = await db.OperationsNotices.Where(x => x.Key.StartsWith(prefix)).Select(x => x.Key).ToHashSetAsync(ct);
        foreach (var signal in signals)
        {
            var key = signal.Ip is null ? $"{prefix}burst:{signal.Interface}" : $"{prefix}ports:{signal.Interface}:{signal.Ip}";
            if (!seen.Add(key)) continue;
            db.OperationsNotices.Add(new OperationsNotice
            {
                Key = key,
                At = now,
                Kind = signal.Ip is null ? "Firewall block burst" : "Firewall multi-port blocks",
                Message = signal.Ip is null
                    ? $"{signal.Count} inbound blocks on {signal.Interface} between {start:HH:mm} and {end:HH:mm} UTC."
                    : $"{signal.Ip} was blocked on {signal.Count} distinct destination ports on {signal.Interface} between {start:HH:mm} and {end:HH:mm} UTC."
            });
        }
    }
}
