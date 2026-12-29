using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class DashboardGraphs
{
    public static readonly string[] WidgetIds =
    [
        "graph-timeline",
        "graph-usage-timeline",
        "graph-bar-sites",
        "graph-line-latency",
        "graph-pie-severity",
        "graph-area-traffic",
        "graph-neural-topology",
        "graph-radar-posture",
        "graph-gauge-sla",
        "graph-treemap-sources",
    ];

    private sealed record UsageBucketRow(
        DateTimeOffset Bucket,
        double? Cpu,
        double? Ram,
        double? Disk,
        double? NetworkMbps);

    private sealed record LatencyBucketRow(
        DateTimeOffset Bucket,
        double? AvgLatencyMs,
        double? P95LatencyMs,
        double? PacketLossPct);

    private sealed record TrafficBucketRow(
        DateTimeOffset Bucket,
        long Passed,
        long Blocked,
        long Suricata,
        long Haproxy);

    private sealed record SiteBarRow(
        string Site,
        long ActiveAlerts,
        long ProblemAssets,
        long HealthyAssets,
        long TotalAssets);

    private sealed record SeverityRow(int Severity, long Count);

    private sealed record TreemapRow(string Label, string Category, long Value);

    private sealed record GatewayCountRow(string Gateway, long Events);

    public static async Task<IResult> GetSummary(int? hours, HttpContext c, Store db, QueryCache cache, FirewallRollupService rollups, CancellationToken ct)
    {
        var windowHours = Math.Clamp(hours ?? 24, 1, 168);
        var operate = c.User.IsInRole("Admin") || c.User.IsInRole("Operator");

        var (payload, _) = await cache.GetOrCreateAsync(
            $"overview:graphs-summary:{windowHours}:{operate}",
            token => BuildSummaryAsync(windowHours, operate, db, rollups, token),
            shouldCache: r => r.TotalActivity >= 50,
            ct: ct);
        return Results.Ok(payload);
    }

    private static async Task<(object Payload, long TotalActivity)> BuildSummaryAsync(
        int windowHours,
        bool operate,
        Store db,
        FirewallRollupService rollups,
        CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var start = now.AddHours(-windowHours);
        var stepMinutes = windowHours switch { <= 6 => 15, <= 24 => 60, <= 72 => 180, _ => 360 };
        var (useRollup, rollupStartHour, currentHour) = operate
            ? await rollups.ResolveHybridWindowAsync(db, windowHours, now, ct)
            : (false, default, default);

        // 1. Unified Event Timeline (recent alerts + incidents + optional firewall spikes)
        var recentAlerts = await db.Alerts.AsNoTracking()
            .Where(a => a.LastSeen >= start)
            .OrderByDescending(a => a.LastSeen)
            .Take(12)
            .Select(a => new
            {
                id = "alert:" + a.Id,
                at = a.LastSeen,
                kind = "alert",
                severity = a.Severity,
                title = a.Title,
                subtitle = a.Source + " · " + a.Site,
                status = a.SourceStatus,
            })
            .ToListAsync(ct);

        var recentIncidents = await db.Incidents.AsNoTracking()
            .Where(i => i.OpenedAt >= start)
            .OrderByDescending(i => i.OpenedAt)
            .Take(8)
            .Select(i => new
            {
                id = "incident:" + i.Id,
                at = i.OpenedAt,
                kind = "incident",
                severity = Math.Clamp(5 - i.Priority, 1, 4),
                title = i.Title,
                subtitle = "Incident · " + i.Status,
                status = i.Status,
            })
            .ToListAsync(ct);

        var timeline = recentAlerts.Concat(recentIncidents)
            .OrderByDescending(x => x.at)
            .Take(16)
            .ToArray();

        // 2. Resource Usage Timeline (CPU, RAM, Disk, Network Mbps)
        var usageTimeline = await db.Database.SqlQuery<UsageBucketRow>($"""
            SELECT date_bin({stepMinutes} * INTERVAL '1 minute', "OccurredAt", TIMESTAMPTZ 'epoch') AS "Bucket",
                   AVG("Cpu")::float8 AS "Cpu",
                   AVG("Ram")::float8 AS "Ram",
                   AVG("Disk")::float8 AS "Disk",
                   AVG("NetworkBps" / 1000000.0)::float8 AS "NetworkMbps"
            FROM "Metrics"
            WHERE "OccurredAt" >= {start} AND "OccurredAt" <= {now}
              AND ("Cpu" IS NOT NULL OR "Ram" IS NOT NULL OR "Disk" IS NOT NULL OR "NetworkBps" IS NOT NULL)
            GROUP BY 1
            ORDER BY 1 ASC
            """).ToListAsync(ct);

        // 3. Alerts & Health by Site (Bar Graph)
        var siteBars = await db.Database.SqlQuery<SiteBarRow>($"""
            WITH site_names AS (
                SELECT "Name" AS "Site" FROM "Sites"
                UNION
                SELECT DISTINCT "Site" FROM "Assets" WHERE "Site" <> ''
                UNION
                SELECT DISTINCT "Site" FROM "Alerts" WHERE "Site" <> '' AND "SourceStatus" = 'Active'
            ),
            asset_counts AS (
                SELECT "Site",
                       COUNT(*)::bigint AS "TotalAssets",
                       SUM(CASE WHEN "Status" = 'Healthy' THEN 1 ELSE 0 END)::bigint AS "HealthyAssets",
                       SUM(CASE WHEN "Status" = 'Problem' THEN 1 ELSE 0 END)::bigint AS "ProblemAssets"
                FROM "Assets"
                GROUP BY "Site"
            ),
            alert_counts AS (
                SELECT "Site", COUNT(*)::bigint AS "ActiveAlerts"
                FROM "Alerts"
                WHERE "SourceStatus" = 'Active'
                GROUP BY "Site"
            )
            SELECT s."Site",
                   COALESCE(al."ActiveAlerts", 0)::bigint AS "ActiveAlerts",
                   COALESCE(ac."ProblemAssets", 0)::bigint AS "ProblemAssets",
                   COALESCE(ac."HealthyAssets", 0)::bigint AS "HealthyAssets",
                   COALESCE(ac."TotalAssets", 0)::bigint AS "TotalAssets"
            FROM site_names s
            LEFT JOIN asset_counts ac ON ac."Site" = s."Site"
            LEFT JOIN alert_counts al ON al."Site" = s."Site"
            ORDER BY COALESCE(al."ActiveAlerts", 0) DESC, COALESCE(ac."TotalAssets", 0) DESC, s."Site" ASC
            LIMIT 10
            """).ToListAsync(ct);

        // 4. Network Latency & Packet Loss Trend (Line Graph)
        var latencyTrend = await db.Database.SqlQuery<LatencyBucketRow>($"""
            SELECT date_bin({stepMinutes} * INTERVAL '1 minute', "OccurredAt", TIMESTAMPTZ 'epoch') AS "Bucket",
                   AVG("LatencyMs")::float8 AS "AvgLatencyMs",
                   (percentile_disc(0.95) WITHIN GROUP (ORDER BY "LatencyMs"))::float8 AS "P95LatencyMs",
                   AVG("PacketLossPct")::float8 AS "PacketLossPct"
            FROM "Metrics"
            WHERE "OccurredAt" >= {start} AND "OccurredAt" <= {now}
              AND ("LatencyMs" IS NOT NULL OR "PacketLossPct" IS NOT NULL)
            GROUP BY 1
            ORDER BY 1 ASC
            """).ToListAsync(ct);

        // 5. Alert Severity Distribution (Pie / Donut)
        var severityRows = await db.Database.SqlQuery<SeverityRow>($"""
            SELECT "Severity", COUNT(*)::bigint AS "Count"
            FROM "Alerts"
            WHERE "LastSeen" >= {start} OR "SourceStatus" = 'Active'
            GROUP BY "Severity"
            ORDER BY "Severity" DESC
            """).ToListAsync(ct);

        // 6. Firewall & Traffic Volume (Area Graph — Operate role only; Lambda Hybrid Rollup for >= 60m buckets)
        var areaTraffic = !operate
            ? []
            : useRollup && stepMinutes >= 60
                ? await db.Database.SqlQuery<TrafficBucketRow>($"""
                    WITH combined AS (
                        SELECT date_bin({stepMinutes} * INTERVAL '1 minute', "BucketHour", TIMESTAMPTZ 'epoch') AS bucket,
                               CASE WHEN "Kind" = 'Firewall' AND "Action" = 'Passed' THEN "EventCount" ELSE 0 END AS passed,
                               CASE WHEN "Kind" = 'Firewall' AND "Action" = 'Blocked' THEN "EventCount" ELSE 0 END AS blocked,
                               CASE WHEN "Kind" = 'Suricata' THEN "EventCount" ELSE 0 END AS suricata,
                               CASE WHEN "Kind" = 'HAProxy' THEN "EventCount" ELSE 0 END AS haproxy
                        FROM "FirewallHourlyRollups"
                        WHERE "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT date_bin({stepMinutes} * INTERVAL '1 minute', "ReceivedAt", TIMESTAMPTZ 'epoch') AS bucket,
                               SUM(CASE WHEN "Kind" = 'Firewall' AND "Action" = 'Passed' THEN 1 ELSE 0 END)::bigint AS passed,
                               SUM(CASE WHEN "Kind" = 'Firewall' AND "Action" = 'Blocked' THEN 1 ELSE 0 END)::bigint AS blocked,
                               SUM(CASE WHEN "Kind" = 'Suricata' THEN 1 ELSE 0 END)::bigint AS suricata,
                               SUM(CASE WHEN "Kind" = 'HAProxy' THEN 1 ELSE 0 END)::bigint AS haproxy
                        FROM "FirewallEvents"
                        WHERE "ReceivedAt" >= {currentHour} AND "ReceivedAt" <= {now}
                        GROUP BY 1
                    )
                    SELECT bucket AS "Bucket",
                           SUM(passed)::bigint AS "Passed",
                           SUM(blocked)::bigint AS "Blocked",
                           SUM(suricata)::bigint AS "Suricata",
                           SUM(haproxy)::bigint AS "Haproxy"
                    FROM combined
                    GROUP BY 1
                    ORDER BY 1 ASC
                    """).ToListAsync(ct)
                : await db.Database.SqlQuery<TrafficBucketRow>($"""
                    SELECT date_bin({stepMinutes} * INTERVAL '1 minute', "ReceivedAt", TIMESTAMPTZ 'epoch') AS "Bucket",
                           SUM(CASE WHEN "Kind" = 'Firewall' AND "Action" = 'Passed' THEN 1 ELSE 0 END)::bigint AS "Passed",
                           SUM(CASE WHEN "Kind" = 'Firewall' AND "Action" = 'Blocked' THEN 1 ELSE 0 END)::bigint AS "Blocked",
                           SUM(CASE WHEN "Kind" = 'Suricata' THEN 1 ELSE 0 END)::bigint AS "Suricata",
                           SUM(CASE WHEN "Kind" = 'HAProxy' THEN 1 ELSE 0 END)::bigint AS "Haproxy"
                    FROM "FirewallEvents"
                    WHERE "ReceivedAt" >= {start} AND "ReceivedAt" <= {now}
                    GROUP BY 1
                    ORDER BY 1 ASC
                    """).ToListAsync(ct);

        // 7. Neural Network Service Topology Diagram (4 layers: Gateways -> Services -> Assets -> Alert Signals)
        var services = await db.MonitoredServices.AsNoTracking()
            .OrderBy(s => s.Name)
            .Take(6)
            .Select(s => new { s.Id, s.Name, s.Site, s.Target })
            .ToListAsync(ct);
        var serviceIds = services.Select(s => s.Id).ToArray();
        var deps = serviceIds.Length > 0
            ? await db.ServiceDependencies.AsNoTracking()
                .Where(d => serviceIds.Contains(d.ServiceId))
                .ToListAsync(ct)
            : [];
        var proxyLinks = serviceIds.Length > 0
            ? await db.ServiceProxyBackends.AsNoTracking()
                .Where(p => serviceIds.Contains(p.ServiceId))
                .ToListAsync(ct)
            : [];

        var topAssets = await db.Assets.AsNoTracking()
            .OrderByDescending(a => a.Status == "Problem")
            .ThenByDescending(a => a.LastSeen)
            .Take(7)
            .Select(a => new { a.Id, a.Name, a.Site, a.Status })
            .ToListAsync(ct);
        var assetIds = topAssets.Select(a => a.Id).Union(deps.Select(d => d.AssetId)).Distinct().ToArray();
        var assetLookup = assetIds.Length > 0
            ? await db.Assets.AsNoTracking()
                .Where(a => assetIds.Contains(a.Id))
                .Select(a => new { a.Id, a.Name, a.Site, a.Status })
                .Take(8)
                .ToListAsync(ct)
            : [];
        var activeAlertsByAsset = assetIds.Length > 0
            ? await db.Alerts.AsNoTracking()
                .Where(a => a.SourceStatus == "Active" && assetIds.Contains(a.AssetId))
                .GroupBy(a => new { a.AssetId, a.Severity })
                .Select(g => new { g.Key.AssetId, g.Key.Severity, Count = g.Count() })
                .ToListAsync(ct)
            : [];

        var gateways = !operate
            ? []
            : useRollup
                ? await db.Database.SqlQuery<GatewayCountRow>($"""
                    WITH combined AS (
                        SELECT COALESCE(NULLIF("Firewall", ''), "Kind") AS gw, "EventCount" AS cnt
                        FROM "FirewallHourlyRollups"
                        WHERE "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT COALESCE(NULLIF("Firewall", ''), "Kind") AS gw, COUNT(*)::bigint AS cnt
                        FROM "FirewallEvents"
                        WHERE "ReceivedAt" >= {currentHour}
                        GROUP BY 1
                    )
                    SELECT gw AS "Gateway", SUM(cnt)::bigint AS "Events"
                    FROM combined
                    GROUP BY 1
                    ORDER BY 2 DESC
                    LIMIT 5
                    """).ToListAsync(ct)
                : await db.Database.SqlQuery<GatewayCountRow>($"""
                    SELECT COALESCE(NULLIF("Firewall", ''), "Kind") AS "Gateway", COUNT(*)::bigint AS "Events"
                    FROM "FirewallEvents"
                    WHERE "ReceivedAt" >= {start}
                    GROUP BY 1
                    ORDER BY 2 DESC
                    LIMIT 5
                    """).ToListAsync(ct);

        var neuralNodes = new List<object>();
        var neuralEdges = new List<object>();

        // Layer 0: Gateways / Sources
        var gatewayIds = new List<string>();
        if (gateways.Count > 0)
        {
            foreach (var gw in gateways)
            {
                var id = "gw:" + gw.Gateway;
                gatewayIds.Add(id);
                neuralNodes.Add(new { id, layer = 0, label = gw.Gateway, sublabel = gw.Events.ToString("N0") + " ev", status = "healthy", weight = gw.Events });
            }
        }
        else
        {
            var integrations = await db.Integrations.AsNoTracking()
                .OrderBy(i => i.Name)
                .Take(4)
                .Select(i => new { i.Id, i.Name, i.Source, i.LastReceived })
                .ToListAsync(ct);
            foreach (var ig in integrations)
            {
                var id = "gw:" + ig.Id;
                gatewayIds.Add(id);
                var fresh = ig.LastReceived.HasValue && ig.LastReceived.Value >= now.AddMinutes(-30);
                neuralNodes.Add(new { id, layer = 0, label = ig.Name, sublabel = ig.Source, status = fresh ? "healthy" : "warn", weight = 1L });
            }
        }

        // Layer 1: Services (or Sites fallback if no MonitoredServices defined yet)
        var serviceNodeIds = new List<string>();
        if (services.Count > 0)
        {
            foreach (var svc in services)
            {
                var id = "svc:" + svc.Id;
                serviceNodeIds.Add(id);
                var depAssetIds = deps.Where(d => d.ServiceId == svc.Id).Select(d => d.AssetId).ToHashSet();
                var hasProblem = assetLookup.Any(a => depAssetIds.Contains(a.Id) && a.Status == "Problem");
                neuralNodes.Add(new { id, layer = 1, label = svc.Name, sublabel = svc.Site, status = hasProblem ? "problem" : "healthy", weight = Math.Max(1, depAssetIds.Count) });

                var linkedGateways = proxyLinks.Where(p => p.ServiceId == svc.Id).Select(p => "gw:" + p.Firewall).Distinct().ToList();
                if (linkedGateways.Count > 0)
                {
                    foreach (var gwId in linkedGateways.Where(gatewayIds.Contains))
                        neuralEdges.Add(new { from = gwId, to = id, tone = hasProblem ? "warn" : "active", strength = 0.85 });
                }
                else
                {
                    foreach (var gwId in gatewayIds.Take(2))
                        neuralEdges.Add(new { from = gwId, to = id, tone = "active", strength = 0.55 });
                }
            }
        }
        else
        {
            foreach (var site in siteBars.Take(4))
            {
                var id = "site:" + site.Site;
                serviceNodeIds.Add(id);
                var status = site.ProblemAssets > 0 ? "problem" : site.ActiveAlerts > 0 ? "warn" : "healthy";
                neuralNodes.Add(new { id, layer = 1, label = site.Site, sublabel = $"{site.TotalAssets} assets", status, weight = Math.Max(1, site.TotalAssets) });
                foreach (var gwId in gatewayIds.Take(3))
                    neuralEdges.Add(new { from = gwId, to = id, tone = status == "problem" ? "critical" : "active", strength = 0.65 });
            }
        }

        // Layer 2: Assets
        var assetNodeIds = new List<string>();
        foreach (var asset in assetLookup.Take(6))
        {
            var id = "asset:" + asset.Id;
            assetNodeIds.Add(id);
            var status = asset.Status.Equals("Problem", StringComparison.OrdinalIgnoreCase)
                ? "problem"
                : asset.Status.Equals("Healthy", StringComparison.OrdinalIgnoreCase) ? "healthy" : "warn";
            neuralNodes.Add(new { id, layer = 2, label = asset.Name, sublabel = asset.Site, status, weight = 1L });

            var matchedServices = deps.Where(d => d.AssetId == asset.Id).Select(d => "svc:" + d.ServiceId).Where(serviceNodeIds.Contains).ToList();
            if (matchedServices.Count > 0)
            {
                foreach (var svcId in matchedServices)
                    neuralEdges.Add(new { from = svcId, to = id, tone = status == "problem" ? "critical" : "active", strength = 0.9 });
            }
            else if (serviceNodeIds.Contains("site:" + asset.Site))
            {
                neuralEdges.Add(new { from = "site:" + asset.Site, to = id, tone = status == "problem" ? "critical" : "active", strength = 0.75 });
            }
            else if (serviceNodeIds.Count > 0)
            {
                neuralEdges.Add(new { from = serviceNodeIds[0], to = id, tone = "active", strength = 0.5 });
            }
        }

        // Layer 3: Alert Severity Signals
        var signalDefs = new (int Sev, string Key, string Label, string Status)[]
        {
            (4, "sig:critical", "Critical", "problem"),
            (3, "sig:high", "High", "warn"),
            (2, "sig:medium", "Medium", "warn"),
            (1, "sig:low", "Low / Info", "healthy"),
        };
        foreach (var sig in signalDefs)
        {
            var count = sig.Sev == 1
                ? severityRows.Where(r => r.Severity <= 1).Sum(r => r.Count)
                : severityRows.Where(r => r.Severity == sig.Sev).Sum(r => r.Count);
            if (count <= 0 && neuralNodes.Count > 0 && sig.Sev < 4) continue;
            neuralNodes.Add(new { id = sig.Key, layer = 3, label = sig.Label, sublabel = $"{count} alerts", status = count > 0 ? sig.Status : "healthy", weight = count });

            var linkedAssets = activeAlertsByAsset
                .Where(x => sig.Sev == 1 ? x.Severity <= 1 : x.Severity == sig.Sev)
                .Select(x => "asset:" + x.AssetId)
                .Distinct()
                .Where(assetNodeIds.Contains)
                .ToList();

            if (linkedAssets.Count > 0)
            {
                foreach (var aId in linkedAssets)
                    neuralEdges.Add(new { from = aId, to = sig.Key, tone = sig.Sev >= 4 ? "critical" : sig.Sev >= 3 ? "warn" : "active", strength = 0.9 });
            }
            else if (count > 0 && assetNodeIds.Count > 0)
            {
                neuralEdges.Add(new { from = assetNodeIds[0], to = sig.Key, tone = sig.Sev >= 3 ? "warn" : "active", strength = 0.5 });
            }
        }

        // 8 & 9. Posture Radar (6 axes 0..100) + Fleet Availability / SLA Gauge
        var totalAssets = await db.Assets.AsNoTracking().CountAsync(ct);
        var healthyAssets = await db.Assets.AsNoTracking().CountAsync(a => a.Status == "Healthy", ct);
        var assetHealthPct = totalAssets > 0 ? Math.Round(100.0 * healthyAssets / totalAssets, 1) : 100.0;

        var totalServiceMinutes = await db.ServiceMinutes.AsNoTracking().CountAsync(m => m.At >= start, ct);
        var okServiceMinutes = totalServiceMinutes > 0
            ? await db.ServiceMinutes.AsNoTracking().CountAsync(m => m.At >= start && (m.Status == "Healthy" || m.Status == "Up"), ct)
            : 0;
        var serviceSlaPct = totalServiceMinutes > 0
            ? Math.Round(100.0 * okServiceMinutes / totalServiceMinutes, 1)
            : assetHealthPct;

        var activeCriticalHigh = await db.Alerts.AsNoTracking()
            .CountAsync(a => a.SourceStatus == "Active" && a.Severity >= 3, ct);
        var alertHygieneScore = Math.Clamp(100.0 - activeCriticalHigh * 8.0, 10.0, 100.0);

        var latestAvgLatency = latencyTrend.Where(l => l.AvgLatencyMs.HasValue).Select(l => l.AvgLatencyMs!.Value).DefaultIfEmpty(0).Average();
        var latestAvgLoss = latencyTrend.Where(l => l.PacketLossPct.HasValue).Select(l => l.PacketLossPct!.Value).DefaultIfEmpty(0).Average();
        var linkQualityScore = latencyTrend.Count == 0
            ? 100.0
            : Math.Clamp(100.0 - latestAvgLoss * 15.0 - Math.Max(0, latestAvgLatency - 30.0) * 0.25, 10.0, 100.0);

        var enabledProbes = await db.UptimeChecks.AsNoTracking().CountAsync(p => p.Enabled, ct);
        var upProbes = enabledProbes > 0
            ? await db.UptimeChecks.AsNoTracking().CountAsync(p => p.Enabled && p.State == "Up", ct)
            : 0;
        var probeHealthScore = enabledProbes > 0 ? Math.Round(100.0 * upProbes / enabledProbes, 1) : 100.0;

        var totalIntegrations = await db.Integrations.AsNoTracking().CountAsync(ct);
        var freshIntegrations = totalIntegrations > 0
            ? await db.Integrations.AsNoTracking().CountAsync(i => i.LastReceived != null && i.LastReceived >= now.AddMinutes(-30), ct)
            : 0;
        var pipelineScore = totalIntegrations > 0 ? Math.Round(100.0 * freshIntegrations / totalIntegrations, 1) : 100.0;

        var postureAxes = new[]
        {
            new { label = "Asset Health", score = assetHealthPct },
            new { label = "Service SLA", score = serviceSlaPct },
            new { label = "Alert Hygiene", score = Math.Round(alertHygieneScore, 1) },
            new { label = "Link Quality", score = Math.Round(linkQualityScore, 1) },
            new { label = "Probe Health", score = probeHealthScore },
            new { label = "Pipelines", score = pipelineScore },
        };

        // 10. Treemap Concentration (top alert sources & firewall kinds/sites)
        var treemapAlerts = await db.Database.SqlQuery<TreemapRow>($"""
            SELECT COALESCE(NULLIF("Site", ''), 'Global') || ' · ' || "Source" AS "Label",
                   "Source" AS "Category",
                   COUNT(*)::bigint AS "Value"
            FROM "Alerts"
            WHERE "LastSeen" >= {start} OR "SourceStatus" = 'Active'
            GROUP BY 1, 2
            ORDER BY 3 DESC
            LIMIT 8
            """).ToListAsync(ct);

        var treemapFirewall = !operate
            ? []
            : useRollup
                ? await db.Database.SqlQuery<TreemapRow>($"""
                    WITH combined AS (
                        SELECT "Kind" || ' · ' || COALESCE(NULLIF("Action", ''), 'Event') AS lbl,
                               "Kind" AS cat,
                               "EventCount" AS val
                        FROM "FirewallHourlyRollups"
                        WHERE "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT "Kind" || ' · ' || COALESCE(NULLIF("Action", ''), 'Event') AS lbl,
                               "Kind" AS cat,
                               COUNT(*)::bigint AS val
                        FROM "FirewallEvents"
                        WHERE "ReceivedAt" >= {currentHour}
                        GROUP BY 1, 2
                    )
                    SELECT lbl AS "Label", cat AS "Category", SUM(val)::bigint AS "Value"
                    FROM combined
                    GROUP BY 1, 2
                    ORDER BY 3 DESC
                    LIMIT 6
                    """).ToListAsync(ct)
                : await db.Database.SqlQuery<TreemapRow>($"""
                    SELECT "Kind" || ' · ' || COALESCE(NULLIF("Action", ''), 'Event') AS "Label",
                           "Kind" AS "Category",
                           COUNT(*)::bigint AS "Value"
                    FROM "FirewallEvents"
                    WHERE "ReceivedAt" >= {start}
                    GROUP BY 1, 2
                    ORDER BY 3 DESC
                    LIMIT 6
                    """).ToListAsync(ct);

        var treemap = treemapAlerts.Concat(treemapFirewall)
            .OrderByDescending(x => x.Value)
            .Take(10)
            .Select((x, idx) => new { id = $"tm-{idx}", label = x.Label, category = x.Category, value = x.Value })
            .ToArray();

        object payload = new
        {
            hours = windowHours,
            generatedAt = now,
            operate,
            timeline,
            usageTimeline = usageTimeline.Select(u => new
            {
                bucket = u.Bucket,
                cpu = u.Cpu.HasValue ? Math.Round(u.Cpu.Value, 1) : (double?)null,
                ram = u.Ram.HasValue ? Math.Round(u.Ram.Value, 1) : (double?)null,
                disk = u.Disk.HasValue ? Math.Round(u.Disk.Value, 1) : (double?)null,
                networkMbps = u.NetworkMbps.HasValue ? Math.Round(u.NetworkMbps.Value, 2) : (double?)null,
            }),
            siteBars = siteBars.Select(s => new
            {
                site = s.Site,
                activeAlerts = s.ActiveAlerts,
                problemAssets = s.ProblemAssets,
                healthyAssets = s.HealthyAssets,
                totalAssets = s.TotalAssets,
            }),
            latencyTrend = latencyTrend.Select(l => new
            {
                bucket = l.Bucket,
                avgLatencyMs = l.AvgLatencyMs.HasValue ? Math.Round(l.AvgLatencyMs.Value, 2) : (double?)null,
                p95LatencyMs = l.P95LatencyMs.HasValue ? Math.Round(l.P95LatencyMs.Value, 2) : (double?)null,
                packetLossPct = l.PacketLossPct.HasValue ? Math.Round(l.PacketLossPct.Value, 2) : (double?)null,
            }),
            severityPie = severityRows.Select(s => new { severity = s.Severity, count = s.Count }),
            areaTraffic = areaTraffic.Select(t => new
            {
                bucket = t.Bucket,
                passed = t.Passed,
                blocked = t.Blocked,
                suricata = t.Suricata,
                haproxy = t.Haproxy,
            }),
            neuralTopology = new
            {
                layers = new[] { "Edge & Gateways", "Services & Sites", "Monitored Assets", "Alert Signals" },
                nodes = neuralNodes,
                edges = neuralEdges,
            },
            postureRadar = postureAxes,
            slaGauge = new
            {
                assetHealthPct,
                serviceSlaPct,
                healthyAssets,
                totalAssets,
                enabledProbes,
                upProbes,
                activeCriticalHigh,
            },
            treemap,
        };
        var totalActivity = areaTraffic.Sum(t => t.Passed + t.Blocked + t.Suricata + t.Haproxy)
            + severityRows.Sum(s => s.Count)
            + usageTimeline.Count;
        return (payload, totalActivity);
    }
}
