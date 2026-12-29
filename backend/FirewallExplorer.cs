using System.Data;
using System.Net;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class FirewallExplorer
{
    internal sealed record Filters(int? Hours, string? Kind, string? Action, string? Firewall, string? Interface,
        string? Direction, string? Protocol, string? SourceIp, string? DestinationIp, int? Port, string? Rule,
        int? Status, string? Backend, DateTimeOffset? Until, DateTimeOffset? Before, Guid? BeforeId, string? Signature,
        int? StatusFamily, DateTimeOffset? RangeFrom, DateTimeOffset? RangeUntil);

    public static async Task<IResult> Get([AsParameters] Filters filters, Store db, IConfiguration config, CancellationToken ct)
    {
        if (!Address(filters.SourceIp, out var sourceIp) || !Address(filters.DestinationIp, out var destinationIp) ||
            filters.Kind is not (null or "all" or "Firewall" or "Suricata" or "HAProxy" or "Audit" or "Gateway" or "Kernel" or "OpenVPN" or "Dns" or "Configd") ||
            filters.Action is not (null or "Blocked" or "Passed" or "Dropped" or "Detected" or "AuthFail" or "Login" or "ConfigChange"
                or "GatewayDown" or "GatewayAlarm" or "GatewayUp" or "CarpMaster" or "CarpBackup" or "CarpEvent" or "LinkDown" or "LinkUp"
                or "VpnConnect" or "VpnDisconnect" or "VpnAuthFail" or "DnsQuery" or "DnsBlocked" or "DnsError" or "ConfigReload" or "ConfigError") ||
            filters.Direction is not (null or "in" or "out") ||
            filters.Port is < 0 or > 65535 || filters.Status is < 100 or > 599 || filters.StatusFamily is < 1 or > 5 ||
            filters.Firewall?.Length > 200 || filters.Interface?.Length > 64 || filters.Protocol?.Length > 16 ||
            filters.Rule?.Length > 128 || filters.Backend?.Length > 128 || filters.Signature?.Length > 512 ||
            filters.RangeFrom.HasValue != filters.RangeUntil.HasValue ||
            filters.Before.HasValue != filters.BeforeId.HasValue || filters.Before.HasValue && !filters.Until.HasValue)
            return Results.BadRequest(new { error = "Check the IP addresses, event filters and time range." });

        var now = DateTimeOffset.UtcNow;
        var until = filters.RangeUntil?.ToUniversalTime() ?? filters.Until?.ToUniversalTime() ?? now;
        if (until > now || until < now.AddDays(-30) || filters.Before > until) return Results.BadRequest();
        var start = filters.RangeFrom?.ToUniversalTime() ?? until.AddHours(-Math.Clamp(filters.Hours ?? 24, 1, 720));
        if (start >= until || until - start > TimeSpan.FromDays(30)) return Results.BadRequest();
        var rows = db.FirewallEvents.AsNoTracking().Where(x => x.ReceivedAt >= start && x.ReceivedAt < until);
        if (filters.Kind is not (null or "all")) rows = rows.Where(x => x.Kind == filters.Kind);
        if (filters.Action is not null) rows = rows.Where(x => x.Action == filters.Action);
        if (filters.Firewall is not null) rows = rows.Where(x => x.Firewall == filters.Firewall);
        if (filters.Interface is not null) rows = rows.Where(x => x.Interface == filters.Interface);
        if (filters.Direction is not null) rows = rows.Where(x => x.Direction == filters.Direction);
        if (filters.Protocol is not null)
        {
            var protocol = filters.Protocol.ToUpperInvariant();
            rows = rows.Where(x => x.Protocol.ToUpper() == protocol);
        }
        if (sourceIp is not null) rows = rows.Where(x => x.SourceIp == sourceIp);
        if (destinationIp is not null) rows = rows.Where(x => x.DestinationIp == destinationIp);
        if (filters.Port is not null) rows = rows.Where(x => x.DestinationPort == filters.Port);
        if (filters.Rule is not null) rows = rows.Where(x => x.Rule == filters.Rule);
        if (filters.Status is not null) rows = rows.Where(x => x.HttpStatus == filters.Status);
        if (filters.StatusFamily is int family) rows = rows.Where(x => x.HttpStatus >= family * 100 && x.HttpStatus < (family + 1) * 100);
        if (filters.Backend is not null) rows = rows.Where(x => x.Backend == filters.Backend);
        if (filters.Signature is not null) rows = rows.Where(x => x.Signature == filters.Signature);

        await using var snapshot = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);
        var totals = await rows.GroupBy(x => new { x.Kind, x.Action })
            .Select(g => new { g.Key.Kind, g.Key.Action, Count = g.LongCount() }).ToListAsync(ct);
        if (filters.Before is DateTimeOffset before && filters.BeforeId is Guid beforeId)
        {
            var stamp = before.ToUniversalTime();
            rows = rows.Where(x => x.ReceivedAt < stamp || x.ReceivedAt == stamp && x.Id.CompareTo(beforeId) < 0);
        }
        const int size = 50;
        var items = await rows.OrderByDescending(x => x.ReceivedAt).ThenByDescending(x => x.Id).Take(size + 1).ToListAsync(ct);
        await snapshot.CommitAsync(ct);
        var next = items.Count > size ? new { before = items[size - 1].ReceivedAt, beforeId = items[size - 1].Id } : null;
        return Results.Ok(new { start, until, totals, items = items.Take(size), next,
            enabled = config.GetValue<bool>("OPNSENSE_SYSLOG_ENABLED") });
    }

    private static bool Address(string? input, out string? normalized)
    {
        normalized = null;
        if (input is null) return true;
        if (input.Length > 64 || input.Contains('%') || !IPAddress.TryParse(input, out var ip)) return false;
        normalized = ip.ToString();
        return true;
    }
}
