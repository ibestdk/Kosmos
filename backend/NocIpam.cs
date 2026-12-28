using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static partial class NocIpam
{
    [GeneratedRegex(@"\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b")]
    private static partial Regex Ipv4Regex();

    [GeneratedRegex(@"\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)/(?:[12]?\d|3[0-2])\b")]
    private static partial Regex CidrRegex();

    public static void Map(WebApplication app)
    {
        app.MapGet("/api/v1/noc/ipam/subnet-map", GetSubnetMap).RequireAuthorization();
    }

    private static bool TryParseIpv4Cidr(string? raw, out uint network, out int prefix, out uint totalHosts, out string normalized)
    {
        network = 0;
        prefix = 24;
        totalHosts = 256;
        normalized = "10.0.0.0/24";
        var text = string.IsNullOrWhiteSpace(raw) ? "10.0.0.0/24" : raw.Trim();
        var parts = text.Split('/');
        if (parts.Length != 2 || !IPAddress.TryParse(parts[0], out var ip) || ip.AddressFamily != AddressFamily.InterNetwork)
            return false;
        if (!int.TryParse(parts[1], out prefix) || prefix < 22 || prefix > 30)
            return false;

        var rawVal = ToUInt32(ip);
        var mask = prefix == 0 ? 0u : uint.MaxValue << (32 - prefix);
        network = rawVal & mask;
        totalHosts = 1u << (32 - prefix);
        normalized = $"{FromUInt32(network)}/{prefix}";
        return true;
    }

    private static uint ToUInt32(IPAddress ip)
    {
        var b = ip.GetAddressBytes();
        return ((uint)b[0] << 24) | ((uint)b[1] << 16) | ((uint)b[2] << 8) | b[3];
    }

    private static string FromUInt32(uint value) =>
        $"{(value >> 24) & 255}.{(value >> 16) & 255}.{(value >> 8) & 255}.{value & 255}";

    private static async Task<IResult> GetSubnetMap(
        HttpContext c,
        Store db,
        CancellationToken ct,
        string? cidr,
        string? site)
    {
        if (!TryParseIpv4Cidr(cidr, out var network, out var prefix, out var totalHosts, out var normalized))
            return Results.BadRequest(new { error = "CIDR must be a valid IPv4 subnet between /22 and /30 (e.g. 10.20.0.0/24)." });

        var operate = c.User.IsInRole("Admin") || c.User.IsInRole("Operator");
        var siteFilter = string.IsNullOrWhiteSpace(site) ? null : site.Trim();
        var broadcast = network + totalHosts - 1;
        var mask = uint.MaxValue << (32 - prefix);
        var usableCount = totalHosts > 2 ? totalHosts - 2 : 0;
        var displayCount = (int)Math.Min(totalHosts, 256u);

        var nocQ = db.NocRecords.AsNoTracking()
            .Where(r => r.Domain == "ipam-subnet" || r.Domain == "ipam-lease" || r.Domain == "vpn-peer" || r.Domain == "infra-item");
        if (siteFilter is not null) nocQ = nocQ.Where(r => r.Site == siteFilter || r.Site == "");
        var nocRows = await nocQ
            .Select(r => new { r.Id, r.Domain, r.Title, r.Site, r.Status, r.Reference, r.MetadataJson })
            .Take(400)
            .ToListAsync(ct);

        var savedSubnets = new List<object>();
        var allocatedByIp = new Dictionary<uint, List<string>>();
        var gatewayIps = new HashSet<uint>();

        foreach (var row in nocRows)
        {
            if (row.Domain == "ipam-subnet")
            {
                var foundCidr = CidrRegex().Match($"{row.Reference} {row.Title} {row.MetadataJson}");
                if (foundCidr.Success)
                {
                    savedSubnets.Add(new { id = row.Id, title = row.Title, site = row.Site, cidr = foundCidr.Value, status = row.Status });
                }
            }

            var blob = $"{row.Reference} {row.MetadataJson}";
            foreach (Match m in Ipv4Regex().Matches(blob))
            {
                if (!IPAddress.TryParse(m.Value, out var parsed) || parsed.AddressFamily != AddressFamily.InterNetwork) continue;
                var val = ToUInt32(parsed);
                if (val < network || val > broadcast) continue;
                if (row.Domain == "ipam-subnet" && val == network) continue; // ignore network base of subnet record itself

                if (row.Domain == "ipam-subnet" && blob.Contains("gateway", StringComparison.OrdinalIgnoreCase))
                {
                    gatewayIps.Add(val);
                    continue;
                }

                if (!allocatedByIp.TryGetValue(val, out var list))
                {
                    list = [];
                    allocatedByIp[val] = list;
                }
                var label = $"{row.Domain}: {row.Title}";
                if (!list.Contains(label, StringComparer.Ordinal)) list.Add(label);
            }
        }

        // Live observed IPs from Alerts (7d) and FirewallEvents (24h, Operate only)
        var observedByIp = new Dictionary<uint, List<string>>();
        var sinceAlerts = DateTimeOffset.UtcNow.AddDays(-7);
        var alertIps = await db.Alerts.AsNoTracking()
            .Where(a => a.LastSeen >= sinceAlerts && (a.SourceIp != null || a.DestinationIp != null) && (siteFilter == null || a.Site == siteFilter))
            .Select(a => new { a.SourceIp, a.DestinationIp, a.Source })
            .Take(1000)
            .ToListAsync(ct);

        void RecordObserved(string? ipText, string tag)
        {
            if (string.IsNullOrWhiteSpace(ipText) || !IPAddress.TryParse(ipText, out var parsed) || parsed.AddressFamily != AddressFamily.InterNetwork) return;
            var val = ToUInt32(parsed);
            if (val < network || val > broadcast) return;
            if (!observedByIp.TryGetValue(val, out var list))
            {
                list = [];
                observedByIp[val] = list;
            }
            if (!list.Contains(tag, StringComparer.Ordinal)) list.Add(tag);
        }

        foreach (var a in alertIps)
        {
            RecordObserved(a.SourceIp, $"alert:{a.Source}");
            RecordObserved(a.DestinationIp, $"alert:{a.Source}");
        }

        if (operate)
        {
            var sinceFw = DateTimeOffset.UtcNow.AddHours(-24);
            var fwIps = await db.FirewallEvents.AsNoTracking()
                .Where(f => f.ReceivedAt >= sinceFw)
                .Select(f => new { f.SourceIp, f.DestinationIp, f.Kind })
                .Take(1500)
                .ToListAsync(ct);
            foreach (var f in fwIps)
            {
                RecordObserved(f.SourceIp, $"fw:{f.Kind}");
                RecordObserved(f.DestinationIp, $"fw:{f.Kind}");
            }
        }

        var slots = new List<object>(displayCount);
        int reservedCount = 0;
        int allocatedCount = 0;
        int observedCount = 0;
        int conflictCount = 0;
        int freeCount = 0;

        for (var i = 0; i < displayCount; i++)
        {
            var ipVal = network + (uint)i;
            var ipStr = FromUInt32(ipVal);
            var isBoundary = ipVal == network || ipVal == broadcast || gatewayIps.Contains(ipVal);
            allocatedByIp.TryGetValue(ipVal, out var allocs);
            observedByIp.TryGetValue(ipVal, out var obs);

            string state;
            if (allocs is { Count: >= 2 })
            {
                state = "conflict";
                conflictCount++;
            }
            else if (isBoundary)
            {
                state = "reserved";
                reservedCount++;
            }
            else if (allocs is { Count: 1 })
            {
                state = "allocated";
                allocatedCount++;
            }
            else if (obs is { Count: > 0 })
            {
                state = "observed";
                observedCount++;
            }
            else
            {
                state = "free";
                freeCount++;
            }

            slots.Add(new
            {
                offset = i,
                ip = ipStr,
                octet = (int)(ipVal & 255),
                state,
                role = ipVal == network ? "Network" : ipVal == broadcast ? "Broadcast" : gatewayIps.Contains(ipVal) ? "Gateway" : null,
                allocations = allocs ?? [],
                observations = obs ?? [],
            });
        }

        var usedHosts = allocatedCount + observedCount + conflictCount;
        var denom = Math.Max(1, displayCount - Math.Min(2, displayCount));
        var utilizationPct = Math.Round((double)usedHosts / denom * 100.0, 1);

        return Results.Ok(new
        {
            cidr = normalized,
            prefix,
            network = FromUInt32(network),
            broadcast = FromUInt32(broadcast),
            netmask = FromUInt32(mask),
            firstUsable = usableCount > 0 ? FromUInt32(network + 1) : FromUInt32(network),
            lastUsable = usableCount > 0 ? FromUInt32(broadcast - 1) : FromUInt32(broadcast),
            totalAddresses = totalHosts,
            usableCount,
            displayedSlots = displayCount,
            truncated = totalHosts > 256,
            utilizationPct,
            exhaustionWarning = utilizationPct >= 80.0,
            summary = new
            {
                reserved = reservedCount,
                allocated = allocatedCount,
                observed = observedCount,
                conflict = conflictCount,
                free = freeCount,
            },
            savedSubnets,
            slots,
        });
    }
}
