using System.Net;
using System.Net.Sockets;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class ThreatIndicator
{
    public Guid Id { get; set; }
    public string Ip { get; set; } = "";
    public string Label { get; set; } = "";
    public string Source { get; set; } = "";
    public DateTimeOffset AddedAt { get; set; }
}

internal static class ThreatIntelligence
{
    private const int Limit = 1000;
    private const string RegistryLock = "SELECT pg_advisory_xact_lock(712904031)";
    private sealed record ImportInput(string? Addresses, string? Label, string? Source);
    private sealed record Match(Guid Id, string Ip, string Label, string Source, DateTimeOffset AddedAt,
        long Firewall, long Suricata, long HAProxy, long Wazuh, DateTimeOffset? LastSeen);

    public static void Map(RouteGroupBuilder api)
    {
        var group = api.MapGroup("/threat-intelligence").RequireAuthorization("Operate");
        group.MapGet("", Read);
        group.MapPost("/indicators", Import).RequireAuthorization("Admin");
        group.MapDelete("/indicators/{id:guid}", Remove).RequireAuthorization("Admin");
    }

    private static async Task<IResult> Read(Store db, GeoIp geo, int? hours, CancellationToken ct)
    {
        var until = DateTimeOffset.UtcNow;
        var start = until.AddHours(-Math.Clamp(hours ?? 24, 1, 168));
        var rows = await db.Database.SqlQuery<Match>($"""
            WITH network AS (
                SELECT i."Id", f."Kind", f."ReceivedAt" AS "At"
                FROM "ThreatIndicators" i JOIN "FirewallEvents" f ON f."SourceIp" = i."Ip"
                WHERE f."ReceivedAt" BETWEEN {start} AND {until}
                  AND ((f."Kind" = 'Firewall' AND f."Direction" = 'in') OR f."Kind" IN ('Suricata', 'HAProxy'))
                UNION ALL
                SELECT i."Id", 'Wazuh', a."LastSeen"
                FROM "Alerts" a JOIN "ThreatIndicators" i ON i."Ip"::inet = CASE
                    WHEN strpos(a."SourceIp", '/') = 0 AND pg_input_is_valid(a."SourceIp", 'inet')
                    THEN a."SourceIp"::inet END
                WHERE a."Source" = 'wazuh' AND NOT a."Demo" AND a."LastSeen" BETWEEN {start} AND {until}
            )
            SELECT i."Id", i."Ip", i."Label", i."Source", i."AddedAt",
                count(*) FILTER (WHERE n."Kind" = 'Firewall') AS "Firewall",
                count(*) FILTER (WHERE n."Kind" = 'Suricata') AS "Suricata",
                count(*) FILTER (WHERE n."Kind" = 'HAProxy') AS "HAProxy",
                count(*) FILTER (WHERE n."Kind" = 'Wazuh') AS "Wazuh",
                max(n."At") AS "LastSeen"
            FROM "ThreatIndicators" i LEFT JOIN network n ON i."Id" = n."Id"
            GROUP BY i."Id"
            ORDER BY "LastSeen" DESC NULLS LAST, i."Ip"
            """).ToListAsync(ct);
        return Results.Ok(new
        {
            limit = Limit, geoIpConfigured = geo.HasCountryDatabase, maxMindAttribution = geo.UsesMaxMind, dbIpAttribution = geo.CountryUsesDbIp,
            indicators = rows.Select(row => new
            {
                row.Id, row.Ip, row.Label, row.Source, row.AddedAt, row.LastSeen,
                row.Firewall, row.Suricata, haProxy = row.HAProxy, row.Wazuh,
                country = geo.CountryCode(IPAddress.Parse(row.Ip))
            })
        });
    }

    private static async Task<IResult> Import(ImportInput input, Store db, HttpContext http, CancellationToken ct)
    {
        var label = Text(input.Label);
        var source = Text(input.Source);
        if (label is null || source is null || input.Addresses is not { Length: > 0 and <= 10_000 })
            return Results.BadRequest(new { error = "Enter a label, an intelligence source and up to 100 IP addresses." });
        var entries = input.Addresses.Split([',', '\r', '\n', ' ', '\t'], StringSplitOptions.RemoveEmptyEntries);
        if (entries.Length is 0 or > 100)
            return Results.BadRequest(new { error = "Enter between 1 and 100 IP addresses per import." });
        var ips = new HashSet<string>(StringComparer.Ordinal);
        foreach (var entry in entries)
        {
            if (entry.Length > 45 || entry.Contains('%') || !IPAddress.TryParse(entry, out var ip) ||
                ip.AddressFamily == AddressFamily.InterNetwork && ip.ToString() != entry)
                return Results.BadRequest(new { error = "Use exact IPv4 or IPv6 addresses. Check every entry before importing." });
            ips.Add(ip.ToString());
        }
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(RegistryLock, ct);
        var existing = await db.ThreatIndicators.Where(x => ips.Contains(x.Ip)).Select(x => x.Ip).ToListAsync(ct);
        ips.ExceptWith(existing);
        if (await db.ThreatIndicators.CountAsync(ct) + ips.Count > Limit)
            return Results.Conflict(new { error = $"The watchlist can hold up to {Limit} IP addresses." });
        var now = DateTimeOffset.UtcNow;
        foreach (var ip in ips)
        {
            var item = new ThreatIndicator { Id = Guid.NewGuid(), Ip = ip, Label = label, Source = source, AddedAt = now };
            db.ThreatIndicators.Add(item);
            Operations.Record(db, http, "ThreatIndicator", item.Id, "Indicator imported", $"{ip} · {label} · {source}");
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Ok(new { added = ips.Count, duplicates = entries.Length - ips.Count });
    }

    private static async Task<IResult> Remove(Guid id, Store db, HttpContext http, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(RegistryLock, ct);
        var item = await db.ThreatIndicators.FindAsync([id], ct);
        if (item is null) return Results.NoContent();
        db.ThreatIndicators.Remove(item);
        Operations.Record(db, http, "ThreatIndicator", id, "Indicator removed", item.Ip);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static string? Text(string? value) => value?.Trim() is { Length: > 0 and <= 160 } trimmed &&
        !trimmed.Any(char.IsControl) ? SafeData.Text(trimmed) : null;
}
