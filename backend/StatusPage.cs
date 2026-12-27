using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class StatusPage
{
    public static void Map(WebApplication app)
    {
        app.MapGet("/api/v1/noc/status-page", GetStatusPage).RequireAuthorization();
    }

    private sealed record ServiceDayRow(Guid ServiceId, DateTime DayUtc, long Total, long Healthy);
    private sealed record DayBucket(string Date, string State, double? UptimePct);
    private sealed record StatusComponent(
        string Id,
        string Name,
        string Site,
        string Status,
        double? Uptime30d,
        string Detail,
        DayBucket[] Days);

    private static async Task<IResult> GetStatusPage(Store db, CancellationToken ct, string? site)
    {
        var now = DateTimeOffset.UtcNow;
        var todayUtc = new DateTimeOffset(now.Year, now.Month, now.Day, 0, 0, 0, TimeSpan.Zero);
        var since30d = todayUtc.AddDays(-29);
        var siteFilter = string.IsNullOrWhiteSpace(site) ? null : site.Trim();

        var assetSites = await db.Assets.AsNoTracking().Where(a => a.Site != "").Select(a => a.Site).Distinct().ToListAsync(ct);
        var svcSites = await db.MonitoredServices.AsNoTracking().Where(s => s.Site != "").Select(s => s.Site).Distinct().ToListAsync(ct);
        var sites = assetSites.Concat(svcSites)
            .Where(s => !string.IsNullOrWhiteSpace(s))
            .Distinct(StringComparer.Ordinal)
            .OrderBy(s => s, StringComparer.Ordinal)
            .ToList();

        var dayKeys = Enumerable.Range(0, 30)
            .Select(offset => since30d.AddDays(offset).ToString("yyyy-MM-dd"))
            .ToArray();

        // 1. Monitored services + 30-day ServiceMinutes
        var servicesQ = db.MonitoredServices.AsNoTracking();
        if (siteFilter is not null) servicesQ = servicesQ.Where(s => s.Site == siteFilter);
        var services = await servicesQ.OrderBy(s => s.Name).Take(40).ToListAsync(ct);
        var svcIds = services.Select(s => s.Id).ToList();

        var minuteBySvcDay = new Dictionary<(Guid, string), (long Total, long Healthy)>();
        if (svcIds.Count > 0)
        {
            var svcIdSet = svcIds.ToHashSet();
            var rows = await db.Database.SqlQuery<ServiceDayRow>($"""
                SELECT "ServiceId",
                       date_trunc('day', "At" AT TIME ZONE 'UTC') AS "DayUtc",
                       COUNT(*)::bigint AS "Total",
                       SUM(CASE WHEN "Status" IN ('Healthy', 'Up', 'Operational') THEN 1 ELSE 0 END)::bigint AS "Healthy"
                FROM "ServiceMinutes"
                WHERE "At" >= {since30d}
                GROUP BY "ServiceId", date_trunc('day', "At" AT TIME ZONE 'UTC')
                """).ToListAsync(ct);

            foreach (var r in rows)
            {
                if (!svcIdSet.Contains(r.ServiceId)) continue;
                minuteBySvcDay[(r.ServiceId, r.DayUtc.ToString("yyyy-MM-dd"))] = (r.Total, r.Healthy);
            }
        }

        DayBucket[] BuildCurrentDayOnly(string state) => dayKeys.Select((k, idx) =>
            idx == dayKeys.Length - 1 ? new DayBucket(k, state, state == "up" ? 100.0 : state == "degraded" ? 95.0 : 0.0)
                : new DayBucket(k, "nodata", null)).ToArray();

        var webApiItems = new List<StatusComponent>();
        foreach (var s in services)
        {
            long totalMin = 0;
            long healthyMin = 0;
            var days = new DayBucket[30];
            for (var i = 0; i < 30; i++)
            {
                var dk = dayKeys[i];
                if (minuteBySvcDay.TryGetValue((s.Id, dk), out var st) && st.Total > 0)
                {
                    totalMin += st.Total;
                    healthyMin += st.Healthy;
                    var pct = Math.Round((double)st.Healthy / st.Total * 100.0, 2);
                    var state = pct >= (double)s.Target ? "up" : pct >= 95.0 ? "degraded" : "down";
                    days[i] = new DayBucket(dk, state, pct);
                }
                else
                {
                    days[i] = new DayBucket(dk, "nodata", null);
                }
            }
            double? uptime30d = totalMin > 0 ? Math.Round((double)healthyMin / totalMin * 100.0, 3) : null;
            var latestState = days.Reverse().FirstOrDefault(d => d.State != "nodata")?.State ?? "up";
            var compStatus = latestState == "down" ? "Major Outage" : latestState == "degraded" ? "Degraded" : "Operational";
            webApiItems.Add(new StatusComponent(
                $"svc:{s.Id}", s.Name, s.Site, compStatus, uptime30d, $"SLO Target {s.Target}%", days));
        }

        // 2. NOC Records (synthetic probes, containers, infra, external-db, maintenance)
        var nocQ = db.NocRecords.AsNoTracking();
        if (siteFilter is not null) nocQ = nocQ.Where(r => r.Site == siteFilter || r.Site == "");
        var nocRows = await nocQ
            .Where(r => r.Domain == "synthetic-probe" || r.Domain == "container-item" || r.Domain == "infra-item" || r.Domain == "external-db" || r.Domain == "maintenance")
            .OrderBy(r => r.Title)
            .Take(200)
            .ToListAsync(ct);

        foreach (var sp in nocRows.Where(r => r.Domain == "synthetic-probe").Take(15))
        {
            var st = sp.Status == "Down" ? "down" : sp.Status == "Degraded" ? "degraded" : "up";
            var compStatus = st == "down" ? "Major Outage" : st == "degraded" ? "Degraded" : "Operational";
            double? upPct = null;
            if (!string.IsNullOrWhiteSpace(sp.MetadataJson))
            {
                try
                {
                    using var doc = JsonDocument.Parse(sp.MetadataJson);
                    if (doc.RootElement.TryGetProperty("uptimePct", out var u) && u.TryGetDouble(out var v)) upPct = v;
                }
                catch { /* ignore malformed metadata */ }
            }
            webApiItems.Add(new StatusComponent(
                $"probe:{sp.Id}", sp.Title, sp.Site, compStatus, upPct, sp.Reference ?? "Active Probe", BuildCurrentDayOnly(st)));
        }

        // 3. Assets grouped into Edge/Firewall and WAN/VPN
        var assetsQ = db.Assets.AsNoTracking();
        if (siteFilter is not null) assetsQ = assetsQ.Where(a => a.Site == siteFilter);
        var assets = await assetsQ.OrderBy(a => a.Name).Take(120).ToListAsync(ct);

        static bool Matches(string? text, params string[] terms) =>
            !string.IsNullOrWhiteSpace(text) && terms.Any(t => text.Contains(t, StringComparison.OrdinalIgnoreCase));

        StatusComponent AssetToComp(Asset a)
        {
            var st = a.Status == "Problem" ? "down" : a.Status == "Stale" ? "degraded" : "up";
            var label = a.Status == "Problem" ? "Major Outage" : a.Status == "Stale" ? "Degraded" : "Operational";
            return new StatusComponent($"asset:{a.Id}", a.Name, a.Site, label, st == "up" ? 100.0 : null, a.Group ?? "Managed Asset", BuildCurrentDayOnly(st));
        }

        var edgeItems = assets
            .Where(a => Matches(a.Name, "fw", "firewall", "opnsense", "pfsense", "traefik", "haproxy", "edge", "gateway")
                || Matches(a.Group, "firewall", "gateway", "edge"))
            .Take(12)
            .Select(AssetToComp)
            .ToList();

        var wanItems = assets
            .Where(a => Matches(a.Name, "wan", "isp", "router", "vpn", "netbird", "wireguard", "core-sw")
                || Matches(a.Group, "wan", "vpn", "network"))
            .Take(12)
            .Select(AssetToComp)
            .ToList();

        var containerItems = nocRows
            .Where(r => r.Domain == "container-item")
            .Take(12)
            .Select(r =>
            {
                var st = r.Status is "Degraded" or "Failed" or "Down" ? "down" : r.Status == "Pending" ? "degraded" : "up";
                var label = st == "down" ? "Major Outage" : st == "degraded" ? "Degraded" : "Operational";
                return new StatusComponent($"k8s:{r.Id}", r.Title, r.Site, label, st == "up" ? 100.0 : null, r.Reference ?? "Cluster Object", BuildCurrentDayOnly(st));
            })
            .ToList();

        var dbInfraItems = nocRows
            .Where(r => r.Domain == "external-db" || r.Domain == "infra-item")
            .Take(12)
            .Select(r =>
            {
                var st = r.Status is "Degraded" or "Offline" or "Failed" or "Down" ? "down" : r.Status is "Watch" or "Maintenance" ? "degraded" : "up";
                var label = st == "down" ? "Major Outage" : st == "degraded" ? "Degraded" : "Operational";
                return new StatusComponent($"infra:{r.Id}", r.Title, r.Site, label, st == "up" ? 100.0 : null, r.Reference ?? r.Domain, BuildCurrentDayOnly(st));
            })
            .ToList();

        var groups = new[]
        {
            new { id = "edge", name = "Edge & Firewall", items = edgeItems },
            new { id = "web", name = "Web, APIs & Monitored Services", items = webApiItems },
            new { id = "containers", name = "Kubernetes & Containers", items = containerItems },
            new { id = "wan", name = "WAN, Routing & VPN", items = wanItems },
            new { id = "infra", name = "Databases & Infrastructure", items = dbInfraItems },
        };

        var maintenances = nocRows
            .Where(r => r.Domain == "maintenance" && r.Status is not ("Completed" or "Cancelled" or "Archived"))
            .OrderBy(r => r.EffectiveAt ?? r.CreatedAt)
            .Take(6)
            .Select(r => new
            {
                id = r.Id,
                title = r.Title,
                site = r.Site,
                status = r.Status,
                summary = r.Summary,
                effectiveAt = r.EffectiveAt,
                expiresAt = r.ExpiresAt,
            })
            .ToList();

        var activeIncidents = await db.Incidents.AsNoTracking()
            .Where(i => i.Status == "Open" || i.Status == "In Progress")
            .OrderByDescending(i => i.Priority)
            .ThenByDescending(i => i.OpenedAt)
            .Take(8)
            .Select(i => new
            {
                id = i.Id,
                title = i.Title,
                priority = i.Priority,
                status = i.Status,
                openedAt = i.OpenedAt,
            })
            .ToListAsync(ct);

        var allComps = groups.SelectMany(g => g.items).ToList();
        var outageCount = allComps.Count(c => c.Status == "Major Outage");
        var degradedCount = allComps.Count(c => c.Status == "Degraded");
        var hasCriticalIncident = activeIncidents.Any(i => i.priority >= 4);

        var overallState = hasCriticalIncident || outageCount >= 2
            ? "Major Outage"
            : outageCount > 0 || degradedCount > 0 || activeIncidents.Count > 0
                ? "Partial Degradation"
                : "All Systems Operational";

        return Results.Ok(new
        {
            generatedAt = now,
            site = siteFilter,
            sites,
            overallState,
            summary = new
            {
                totalComponents = allComps.Count,
                operational = allComps.Count(c => c.Status == "Operational"),
                degraded = degradedCount,
                outage = outageCount,
                activeIncidents = activeIncidents.Count,
                activeMaintenance = maintenances.Count,
            },
            groups,
            maintenances,
            activeIncidents,
        });
    }
}
