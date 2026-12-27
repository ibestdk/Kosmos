using System.Net;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class ExecutiveReport
{
    private sealed record IpCountRow(string? Ip, long Count);

    public static void Map(WebApplication app)
    {
        app.MapGet("/api/v1/noc/reports/executive", GetExecutiveReport).RequireAuthorization();
    }

    private static async Task<IResult> GetExecutiveReport(
        HttpContext c,
        Store db,
        GeoIp geo,
        CancellationToken ct,
        int? days,
        string? site)
    {
        var windowDays = Math.Clamp(days ?? 30, 1, 90);
        var now = DateTimeOffset.UtcNow;
        var since = now.AddDays(-windowDays);
        var siteFilter = string.IsNullOrWhiteSpace(site) ? null : site.Trim();
        var operate = c.User.IsInRole("Admin") || c.User.IsInRole("Operator");

        var assetSites = await db.Assets.AsNoTracking().Where(a => a.Site != "").Select(a => a.Site).Distinct().ToListAsync(ct);
        var serviceSites = await db.MonitoredServices.AsNoTracking().Where(s => s.Site != "").Select(s => s.Site).Distinct().ToListAsync(ct);
        var integrationSites = await db.Integrations.AsNoTracking().Where(i => i.Site != "").Select(i => i.Site).Distinct().ToListAsync(ct);
        var sites = assetSites.Concat(serviceSites).Concat(integrationSites)
            .Where(s => !string.IsNullOrWhiteSpace(s))
            .Distinct(StringComparer.Ordinal)
            .OrderBy(s => s, StringComparer.Ordinal)
            .ToList();

        // 1. Assets health summary
        var assetsQ = db.Assets.AsNoTracking();
        if (siteFilter is not null) assetsQ = assetsQ.Where(a => a.Site == siteFilter);
        var assetStates = await assetsQ
            .GroupBy(a => a.Status)
            .Select(g => new { Status = g.Key, Count = g.Count() })
            .ToListAsync(ct);

        var totalAssets = assetStates.Sum(x => x.Count);
        var healthyAssets = assetStates.Where(x => x.Status == "Healthy").Sum(x => x.Count);
        var problemAssets = assetStates.Where(x => x.Status == "Problem").Sum(x => x.Count);
        var staleAssets = assetStates.Where(x => x.Status == "Stale").Sum(x => x.Count);
        var unknownAssets = Math.Max(0, totalAssets - healthyAssets - problemAssets - staleAssets);
        double? assetAvailabilityPct = totalAssets > 0 ? Math.Round((double)healthyAssets / totalAssets * 100.0, 2) : null;

        // 2. Services SLA compliance
        var servicesQ = db.MonitoredServices.AsNoTracking();
        if (siteFilter is not null) servicesQ = servicesQ.Where(s => s.Site == siteFilter);
        var services = await servicesQ.OrderBy(s => s.Name).Take(50).ToListAsync(ct);
        var serviceIds = services.Select(s => s.Id).ToList();

        var minuteStats = serviceIds.Count == 0
            ? new Dictionary<Guid, (long Total, long Healthy)>()
            : (await db.ServiceMinutes.AsNoTracking()
                .Where(m => serviceIds.Contains(m.ServiceId) && m.At >= since)
                .GroupBy(m => m.ServiceId)
                .Select(g => new
                {
                    ServiceId = g.Key,
                    Total = g.LongCount(),
                    Healthy = g.LongCount(x => x.Status == "Healthy" || x.Status == "Up" || x.Status == "Operational"),
                })
                .ToListAsync(ct))
                .ToDictionary(x => x.ServiceId, x => (x.Total, x.Healthy));

        var serviceRows = services.Select(s =>
        {
            var hasMinutes = minuteStats.TryGetValue(s.Id, out var st) && st.Total > 0;
            double? avail = hasMinutes ? Math.Round((double)st.Healthy / st.Total * 100.0, 3) : null;
            var meeting = avail is not null && (decimal)avail.Value >= s.Target;
            var breached = avail is not null && (decimal)avail.Value < s.Target;
            return new
            {
                id = s.Id,
                name = s.Name,
                site = s.Site,
                target = s.Target,
                availability = avail,
                observedMinutes = hasMinutes ? st.Total : 0L,
                posture = breached ? "Breached" : meeting ? "Meeting SLA" : "No Data",
            };
        }).ToList();

        var servicesMeeting = serviceRows.Count(x => x.posture == "Meeting SLA");
        var servicesBreached = serviceRows.Count(x => x.posture == "Breached");

        // 3. Alerts breakdown
        var alertsQ = db.Alerts.AsNoTracking();
        if (siteFilter is not null) alertsQ = alertsQ.Where(a => a.Site == siteFilter);
        var activeSeverity = await alertsQ
            .Where(a => a.SourceStatus == "Active")
            .GroupBy(a => a.Severity)
            .Select(g => new { Severity = g.Key, Count = g.Count() })
            .ToListAsync(ct);
        var alertsWindowTotal = await alertsQ.Where(a => a.LastSeen >= since).CountAsync(ct);

        int SevCount(int level) => activeSeverity.Where(x => x.Severity == level).Sum(x => x.Count);

        // 4. Incidents & MTTA / MTTR
        var incidentsInWindow = await db.Incidents.AsNoTracking()
            .Where(i => i.OpenedAt >= since || i.Status == "Open" || i.Status == "In Progress")
            .Select(i => new { i.Id, i.Title, i.Priority, i.Status, i.OpenedAt, i.AcknowledgedAt, i.ClosedAt })
            .ToListAsync(ct);

        var openIncidents = incidentsInWindow.Count(i => i.Status is "Open" or "In Progress");
        var resolvedIncidents = incidentsInWindow.Count(i => i.Status is "Resolved" or "Closed" && i.OpenedAt >= since);
        var ackDurations = incidentsInWindow
            .Where(i => i.OpenedAt >= since && i.AcknowledgedAt.HasValue && i.AcknowledgedAt.Value >= i.OpenedAt)
            .Select(i => (i.AcknowledgedAt!.Value - i.OpenedAt).TotalMinutes)
            .ToList();
        var resDurations = incidentsInWindow
            .Where(i => i.OpenedAt >= since && i.ClosedAt.HasValue && i.ClosedAt.Value >= i.OpenedAt)
            .Select(i => (i.ClosedAt!.Value - i.OpenedAt).TotalMinutes)
            .ToList();
        double? avgMttaMinutes = ackDurations.Count > 0 ? Math.Round(ackDurations.Average(), 1) : null;
        double? avgMttrMinutes = resDurations.Count > 0 ? Math.Round(resDurations.Average(), 1) : null;

        var recentIncidents = incidentsInWindow
            .OrderByDescending(i => i.OpenedAt)
            .Take(8)
            .Select(i => new { i.Id, i.Title, i.Priority, i.Status, i.OpenedAt, i.ClosedAt })
            .ToList();

        // 5. Integrations health
        var integQ = db.Integrations.AsNoTracking();
        if (siteFilter is not null) integQ = integQ.Where(i => i.Site == siteFilter);
        var integRows = await integQ.Select(i => new { i.Name, i.Source, i.Site, i.LastReceived }).ToListAsync(ct);
        var staleCutoff = now.AddMinutes(-30);
        var activeIntegrations = integRows.Count(i => i.LastReceived.HasValue && i.LastReceived.Value >= staleCutoff);

        // 6. Traffic & Geo origins (Operate sees firewall + proxy + Traefik; Viewer sees Wazuh geo origins only)
        object? trafficSummary = null;
        var countryCounts = new Dictionary<string, long>(StringComparer.Ordinal);
        void AccumulateIp(string? ip, long count)
        {
            if (string.IsNullOrWhiteSpace(ip) || !IPAddress.TryParse(ip, out var addr)) return;
            var code = geo.CountryCode(addr);
            if (code is { Length: 2 } && code.All(char.IsAsciiLetterUpper))
                countryCounts[code] = countryCounts.GetValueOrDefault(code) + count;
        }

        var wazuhIps = await db.Database.SqlQuery<IpCountRow>($"""
            SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
            FROM "Alerts"
            WHERE "Source" = 'wazuh' AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "LastSeen" >= {since}
              AND ({siteFilter is null} OR "Site" = {siteFilter ?? ""})
            GROUP BY "SourceIp"
            ORDER BY COUNT(*) DESC
            LIMIT 500
            """).ToListAsync(ct);
        foreach (var row in wazuhIps) AccumulateIp(row.Ip, row.Count);

        if (operate)
        {
            var fwAgg = await db.FirewallEvents.AsNoTracking()
                .Where(f => f.ReceivedAt >= since && f.Kind == "Firewall")
                .GroupBy(_ => 1)
                .Select(g => new
                {
                    Total = g.LongCount(),
                    Passed = g.LongCount(x => x.Action == "Passed"),
                    Blocked = g.LongCount(x => x.Action == "Blocked"),
                })
                .SingleOrDefaultAsync(ct);

            var hpAgg = await db.FirewallEvents.AsNoTracking()
                .Where(f => f.ReceivedAt >= since && f.Kind == "HAProxy")
                .GroupBy(_ => 1)
                .Select(g => new
                {
                    Total = g.LongCount(),
                    Errors5xx = g.LongCount(x => x.HttpStatus >= 500),
                })
                .SingleOrDefaultAsync(ct);

            var trQ = from t in db.TrafficTraceEvents.AsNoTracking()
                      join i in db.Integrations.AsNoTracking() on t.IntegrationId equals i.Id
                      where t.ReceivedAt >= since && (siteFilter == null || i.Site == siteFilter)
                      select t;
            var trAgg = await trQ
                .GroupBy(_ => 1)
                .Select(g => new
                {
                    Total = g.LongCount(),
                    Errors5xx = g.LongCount(x => x.Status >= 500),
                })
                .SingleOrDefaultAsync(ct);

            trafficSummary = new
            {
                firewallObservations = fwAgg?.Total ?? 0L,
                firewallPassed = fwAgg?.Passed ?? 0L,
                firewallBlocked = fwAgg?.Blocked ?? 0L,
                haproxyObservations = hpAgg?.Total ?? 0L,
                haproxyErrors5xx = hpAgg?.Errors5xx ?? 0L,
                traefikObservations = trAgg?.Total ?? 0L,
                traefikErrors5xx = trAgg?.Errors5xx ?? 0L,
            };

            var fwIps = await db.Database.SqlQuery<IpCountRow>($"""
                SELECT "SourceIp" AS "Ip", COUNT(*)::bigint AS "Count"
                FROM "FirewallEvents"
                WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "SourceIp" IS NOT NULL AND "SourceIp" <> '' AND "ReceivedAt" >= {since}
                GROUP BY "SourceIp"
                ORDER BY COUNT(*) DESC
                LIMIT 500
                """).ToListAsync(ct);
            foreach (var row in fwIps) AccumulateIp(row.Ip, row.Count);
        }

        var topCountries = countryCounts
            .OrderByDescending(kv => kv.Value)
            .ThenBy(kv => kv.Key, StringComparer.Ordinal)
            .Take(8)
            .Select(kv => new { country = kv.Key, count = kv.Value })
            .ToArray();

        return Results.Ok(new
        {
            generatedAt = now,
            days = windowDays,
            site = siteFilter,
            sites,
            assets = new
            {
                total = totalAssets,
                healthy = healthyAssets,
                problem = problemAssets,
                stale = staleAssets,
                unknown = unknownAssets,
                availabilityPct = assetAvailabilityPct,
            },
            sla = new
            {
                totalServices = serviceRows.Count,
                meeting = servicesMeeting,
                breached = servicesBreached,
                services = serviceRows,
            },
            alerts = new
            {
                active = activeSeverity.Sum(x => x.Count),
                windowTotal = alertsWindowTotal,
                critical = SevCount(4),
                high = SevCount(3),
                medium = SevCount(2),
                low = SevCount(1),
                info = SevCount(0),
            },
            incidents = new
            {
                open = openIncidents,
                resolvedInWindow = resolvedIncidents,
                avgMttaMinutes,
                avgMttrMinutes,
                recent = recentIncidents,
            },
            integrations = new
            {
                total = integRows.Count,
                active = activeIntegrations,
                stale = Math.Max(0, integRows.Count - activeIntegrations),
            },
            traffic = trafficSummary,
            topCountries,
        });
    }
}
