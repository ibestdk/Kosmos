using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class NocPlatform
{
    private static readonly HashSet<string> AllowedDomains = new(StringComparer.Ordinal)
    {
        "backup-job",
        "replication",
        "dr-plan",
        "saved-query",
        "knowledge",
        "ipam-subnet",
        "vpn-peer",
        "infra-item",
        "container-item",
        "rack",
        "warranty",
        "license",
        "maintenance",
        "change",
        "scheduled-task",
        "workflow",
        "approval",
        "scheduled-report",
        "dns-probe",
        "net-interface",
        "external-db",
        "webhook-endpoint",
        "workflow-run",
    };

    private static readonly HashSet<string> OperateReadDomains = new(StringComparer.Ordinal)
    {
        "backup-job",
        "replication",
        "dr-plan",
        "saved-query",
        "vpn-peer",
        "workflow",
        "approval",
        "scheduled-report",
        "webhook-endpoint",
        "workflow-run",
    };

    public sealed record RecordInput(
        string Title,
        string? Site,
        string? Status,
        string? Owner,
        string? Reference,
        string? Summary,
        DateTimeOffset? EffectiveAt,
        DateTimeOffset? ExpiresAt,
        JsonElement? Metadata);

    public static void Map(RouteGroupBuilder api)
    {
        var noc = api.MapGroup("/noc");
        noc.MapGet("/records/{domain}", ListRecords);
        noc.MapPost("/records/{domain}", CreateRecord).RequireAuthorization("Operate");
        noc.MapPut("/records/{domain}/{id:guid}", UpdateRecord).RequireAuthorization("Operate");
        noc.MapDelete("/records/{domain}/{id:guid}", DeleteRecord).RequireAuthorization("Operate");
        noc.MapGet("/topology", GetTopology);
        noc.MapGet("/logs", GetLogs).RequireAuthorization("Operate");
        noc.MapGet("/database-health", GetDatabaseHealth).RequireAuthorization("Operate");
        noc.MapGet("/capacity", GetCapacity);
        noc.MapGet("/ai-insights", GetAiInsights);
        noc.MapGet("/nav-counts", GetNavCounts);
        noc.MapGet("/maintenance/active", GetActiveMaintenance);
        noc.MapPost("/dns/{id:guid}/check", CheckDnsProbe).RequireAuthorization("Operate");
        noc.MapGet("/collectors/summary", GetCollectorSummary);
        noc.MapPost("/workflows/{id:guid}/run", RunWorkflow).RequireAuthorization("Operate");
        noc.MapPost("/reports/scheduled/{id:guid}/run", RunScheduledReport).RequireAuthorization("Operate");
        noc.MapPost("/webhooks/{id:guid}/test", TestWebhookEndpoint).RequireAuthorization("Admin");
        noc.MapGet("/workers/status", GetWorkersStatus).RequireAuthorization("Operate");
        noc.MapGet("/netbird/config", GetNetBirdConfig).RequireAuthorization("Admin");
        noc.MapPut("/netbird/config", UpdateNetBirdConfig).RequireAuthorization("Admin");
        noc.MapPost("/netbird/sync", SyncNetBirdPeers).RequireAuthorization("Operate");
        noc.MapGet("/netbird/peers", GetNetBirdPeers).RequireAuthorization("Operate");
        noc.MapGet("/ingress-flow", GetIngressFlow);
    }

    private static bool CanOperate(HttpContext c) => c.User.IsInRole("Admin") || c.User.IsInRole("Operator");
    private static bool IsAdmin(HttpContext c) => c.User.IsInRole("Admin");

    private static bool ValidMetadata(JsonElement? meta, out string? json)
    {
        json = null;
        if (!meta.HasValue || meta.Value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined) return true;
        if (meta.Value.ValueKind != JsonValueKind.Object) return false;
        var clean = SafeData.Redact(meta);
        var serialized = clean.HasValue ? clean.Value.GetRawText() : null;
        if (serialized is { Length: > 4000 }) return false;
        json = serialized;
        return true;
    }

    private static bool ValidInput(RecordInput? input, out string? metadataJson)
    {
        metadataJson = null;
        if (input is null || !Ingestion.Required(input.Title, 200)) return false;
        if (input.Site is { Length: > 100 } || input.Status is { Length: > 48 } ||
            input.Owner is { Length: > 100 } || input.Reference is { Length: > 240 } ||
            input.Summary is { Length: > 2000 }) return false;
        if (input.EffectiveAt.HasValue && input.ExpiresAt.HasValue && input.ExpiresAt < input.EffectiveAt) return false;
        return ValidMetadata(input.Metadata, out metadataJson);
    }

    private static object ProjectRecord(NocRecord x) => new
    {
        x.Id,
        x.Domain,
        x.Site,
        x.Title,
        x.Status,
        x.Owner,
        x.Reference,
        x.Summary,
        x.EffectiveAt,
        x.ExpiresAt,
        metadata = string.IsNullOrEmpty(x.MetadataJson) ? (JsonElement?)null : JsonSerializer.Deserialize<JsonElement>(x.MetadataJson),
        x.CreatedBy,
        x.CreatedAt,
        x.UpdatedAt,
    };

    private static async Task<IResult> ListRecords(
        string domain,
        HttpContext c,
        Store db,
        CancellationToken ct,
        string? site,
        string? status,
        string? q)
    {
        if (!AllowedDomains.Contains(domain)) return Results.BadRequest(new { error = "Unknown NOC record domain." });
        if (OperateReadDomains.Contains(domain) && !CanOperate(c)) return Results.Forbid();

        var rows = db.NocRecords.AsNoTracking().Where(x => x.Domain == domain);
        if (!string.IsNullOrWhiteSpace(site)) rows = rows.Where(x => x.Site == site.Trim());
        if (!string.IsNullOrWhiteSpace(status)) rows = rows.Where(x => x.Status == status.Trim());
        if (q is { Length: > 0 and <= 200 })
        {
            var pattern = "%" + q.Trim().Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
            rows = rows.Where(x => EF.Functions.ILike(x.Title, pattern)
                || (x.Reference != null && EF.Functions.ILike(x.Reference, pattern))
                || (x.Summary != null && EF.Functions.ILike(x.Summary, pattern)));
        }

        var list = await rows.OrderByDescending(x => x.UpdatedAt).ThenByDescending(x => x.Id).Take(200).ToListAsync(ct);
        return Results.Ok(list.Select(ProjectRecord));
    }

    private static async Task<IResult> CreateRecord(
        string domain,
        RecordInput input,
        HttpContext c,
        Store db,
        CancellationToken ct)
    {
        if (!AllowedDomains.Contains(domain)) return Results.BadRequest(new { error = "Unknown NOC record domain." });
        if (!ValidInput(input, out var metadataJson)) return Results.BadRequest(new { error = "Invalid NOC record fields." });

        var requestedStatus = string.IsNullOrWhiteSpace(input.Status) ? "Active" : input.Status.Trim();
        if (domain == "approval" && !IsAdmin(c) && requestedStatus is "Approved" or "Rejected")
            return Results.Forbid();

        var now = DateTimeOffset.UtcNow;
        var record = new NocRecord
        {
            Id = Guid.NewGuid(),
            Domain = domain,
            Site = (input.Site ?? "").Trim(),
            Title = SafeData.Text(input.Title.Trim()) ?? input.Title.Trim(),
            Status = requestedStatus,
            Owner = string.IsNullOrWhiteSpace(input.Owner) ? c.User.Identity?.Name : input.Owner.Trim(),
            Reference = string.IsNullOrWhiteSpace(input.Reference) ? null : SafeData.Text(input.Reference.Trim()),
            Summary = string.IsNullOrWhiteSpace(input.Summary) ? null : SafeData.Text(input.Summary.Trim()),
            EffectiveAt = input.EffectiveAt?.ToUniversalTime(),
            ExpiresAt = input.ExpiresAt?.ToUniversalTime(),
            MetadataJson = metadataJson,
            CreatedBy = c.User.Identity?.Name ?? "operator",
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.NocRecords.Add(record);
        Operations.Record(db, c, "NocRecord", record.Id, $"Created {domain}", record.Title);
        await db.SaveChangesAsync(ct);
        return Results.Json(ProjectRecord(record), statusCode: 201);
    }

    private static async Task<IResult> UpdateRecord(
        string domain,
        Guid id,
        RecordInput input,
        HttpContext c,
        Store db,
        CancellationToken ct)
    {
        if (!AllowedDomains.Contains(domain)) return Results.BadRequest(new { error = "Unknown NOC record domain." });
        if (!ValidInput(input, out var metadataJson)) return Results.BadRequest(new { error = "Invalid NOC record fields." });

        var record = await db.NocRecords.SingleOrDefaultAsync(x => x.Id == id && x.Domain == domain, ct);
        if (record is null) return Results.NotFound();

        var requestedStatus = string.IsNullOrWhiteSpace(input.Status) ? record.Status : input.Status.Trim();
        if (domain == "approval" && !IsAdmin(c) && requestedStatus != record.Status && requestedStatus is "Approved" or "Rejected")
            return Results.Forbid();

        record.Site = (input.Site ?? "").Trim();
        record.Title = SafeData.Text(input.Title.Trim()) ?? input.Title.Trim();
        record.Status = requestedStatus;
        record.Owner = string.IsNullOrWhiteSpace(input.Owner) ? null : input.Owner.Trim();
        record.Reference = string.IsNullOrWhiteSpace(input.Reference) ? null : SafeData.Text(input.Reference.Trim());
        record.Summary = string.IsNullOrWhiteSpace(input.Summary) ? null : SafeData.Text(input.Summary.Trim());
        record.EffectiveAt = input.EffectiveAt?.ToUniversalTime();
        record.ExpiresAt = input.ExpiresAt?.ToUniversalTime();
        record.MetadataJson = metadataJson;
        record.UpdatedAt = DateTimeOffset.UtcNow;

        Operations.Record(db, c, "NocRecord", record.Id, $"Updated {domain}", $"{record.Title} ({record.Status})");
        await db.SaveChangesAsync(ct);
        return Results.Ok(ProjectRecord(record));
    }

    private static async Task<IResult> DeleteRecord(
        string domain,
        Guid id,
        HttpContext c,
        Store db,
        CancellationToken ct)
    {
        if (!AllowedDomains.Contains(domain)) return Results.BadRequest(new { error = "Unknown NOC record domain." });
        var record = await db.NocRecords.SingleOrDefaultAsync(x => x.Id == id && x.Domain == domain, ct);
        if (record is null) return Results.NotFound();

        var actor = c.User.Identity?.Name ?? "";
        var allowed = IsAdmin(c) || (domain == "saved-query" && string.Equals(record.CreatedBy, actor, StringComparison.OrdinalIgnoreCase));
        if (!allowed) return Results.Forbid();

        db.NocRecords.Remove(record);
        Operations.Record(db, c, "NocRecord", record.Id, $"Deleted {domain}", record.Title);
        await db.SaveChangesAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> GetTopology(HttpContext c, Store db, CancellationToken ct, string? site)
    {
        var siteFilter = string.IsNullOrWhiteSpace(site) ? null : site.Trim();
        var freshness = DateTimeOffset.UtcNow.AddMinutes(-(double)await Operations.Number(db, "StaleMinutes", 15, ct));

        var assetQuery = db.Assets.AsNoTracking();
        if (siteFilter is not null) assetQuery = assetQuery.Where(x => x.Site == siteFilter);
        var assets = await assetQuery.OrderByDescending(x => x.LastSeen).ThenBy(x => x.Name).Take(200)
            .Select(x => new
            {
                x.Id,
                x.Name,
                x.Site,
                x.Environment,
                x.Group,
                x.Tags,
                status = x.StatusAt == null || x.Status == "Unknown" ? "Unknown" : x.StatusAt < freshness ? "Stale" : x.Status,
                x.LastSeen,
                latestMetric = db.Metrics.Where(m => m.AssetId == x.Id)
                    .OrderByDescending(m => m.OccurredAt)
                    .Select(m => new { m.OccurredAt, m.Cpu, m.Ram, m.Disk, m.NetworkBps, m.LatencyMs, m.PacketLossPct })
                    .FirstOrDefault(),
            }).ToListAsync(ct);

        var serviceQuery = db.MonitoredServices.AsNoTracking();
        if (siteFilter is not null) serviceQuery = serviceQuery.Where(x => x.Site == siteFilter);
        var services = await serviceQuery.OrderBy(x => x.Name).Take(100)
            .Select(x => new
            {
                x.Id,
                x.Name,
                x.Site,
                dependencyAssetIds = db.ServiceDependencies.Where(d => d.ServiceId == x.Id).Select(d => d.AssetId).ToArray(),
            }).ToListAsync(ct);

        var operate = CanOperate(c);
        var serviceIds = services.Select(x => x.Id).ToArray();
        var proxyBindings = operate && serviceIds.Length > 0
            ? await db.ServiceProxyBackends.AsNoTracking()
                .Where(b => serviceIds.Contains(b.ServiceId))
                .OrderBy(b => b.Firewall).ThenBy(b => b.Backend)
                .Select(b => new { b.ServiceId, b.Firewall, b.Backend })
                .Take(300)
                .ToListAsync(ct)
            : [];

        var assetIds = assets.Select(x => x.Id).ToArray();
        var trafficBindings = operate && assetIds.Length > 0
            ? await db.TrafficAssetBindings.AsNoTracking()
                .Where(b => assetIds.Contains(b.AssetId))
                .Join(db.Integrations.AsNoTracking(), b => b.IntegrationId, i => i.Id,
                    (b, i) => new { b.AssetId, b.BackendAddress, integrationName = i.Name, i.Site })
                .Take(200)
                .ToListAsync(ct)
            : [];

        var sites = await db.Assets.AsNoTracking().Select(x => x.Site).Distinct().OrderBy(x => x).ToListAsync(ct);
        return Results.Ok(new { site = siteFilter, sites, assets, services, proxyBindings, trafficBindings });
    }

    private sealed record UnifiedLogEntry(
        string Id,
        string Source,
        DateTimeOffset At,
        string Level,
        string Origin,
        string Message,
        string? RequestId);

    private static async Task<IResult> GetLogs(
        Store db,
        CancellationToken ct,
        string? source,
        string? q,
        string? level,
        int? hours,
        int? limit)
    {
        var cap = Math.Clamp(limit ?? 100, 1, 200);
        var windowHours = Math.Clamp(hours ?? 24, 1, 168);
        var cutoff = DateTimeOffset.UtcNow.AddHours(-windowHours);
        var levelFilter = string.IsNullOrWhiteSpace(level) ? null : level.Trim();
        var mode = string.IsNullOrWhiteSpace(source) ? "all" : source.Trim().ToLowerInvariant();
        if (mode is not ("all" or "system" or "application" or "traffic" or "firewall"))
            return Results.BadRequest(new { error = "source must be all, system, application, traffic, or firewall." });
        var search = q is { Length: > 0 and <= 200 } ? q.Trim() : null;
        var pattern = search is null ? null : "%" + search.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
        var perSource = mode == "all" ? Math.Min(cap, 60) : cap;
        var entries = new List<UnifiedLogEntry>();

        if (mode is "all" or "application")
        {
            var appQuery = db.ApplicationTraceEvents.AsNoTracking().Where(x => x.ReceivedAt >= cutoff)
                .Join(db.Assets.AsNoTracking(), e => e.AssetId, a => a.Id,
                    (e, a) => new { e.Id, e.ReceivedAt, e.Status, e.EventId, e.RequestId, AssetName = a.Name, a.Site });
            if (pattern is not null)
                appQuery = appQuery.Where(x => EF.Functions.ILike(x.AssetName, pattern) || EF.Functions.ILike(x.EventId, pattern)
                    || EF.Functions.ILike(x.RequestId, pattern));
            var appRows = await appQuery.OrderByDescending(x => x.ReceivedAt).Take(perSource).ToListAsync(ct);
            entries.AddRange(appRows.Select(x => new UnifiedLogEntry(
                "app:" + x.Id,
                "application",
                x.ReceivedAt,
                x.Status >= 500 ? "Error" : x.Status >= 400 ? "Warning" : "Info",
                $"{x.AssetName} ({x.Site})",
                $"Application trace {x.EventId}{(x.Status.HasValue ? $" · HTTP {x.Status}" : "")}",
                x.RequestId)));
        }

        if (mode is "all" or "traffic")
        {
            var trQuery = db.TrafficTraceEvents.AsNoTracking().Where(x => x.ReceivedAt >= cutoff);
            if (pattern is not null)
                trQuery = trQuery.Where(x => EF.Functions.ILike(x.Host, pattern) || EF.Functions.ILike(x.Service, pattern)
                    || EF.Functions.ILike(x.ClientIp, pattern) || EF.Functions.ILike(x.RequestId, pattern));
            var trRows = await trQuery.OrderByDescending(x => x.ReceivedAt).Take(perSource)
                .Select(x => new { x.Id, x.ReceivedAt, x.Status, x.Service, x.Host, x.ClientIp, x.DurationMs, x.RequestId })
                .ToListAsync(ct);
            entries.AddRange(trRows.Select(x => new UnifiedLogEntry(
                "tr:" + x.Id,
                "traffic",
                x.ReceivedAt,
                x.Status >= 500 ? "Error" : x.Status >= 400 ? "Warning" : "Info",
                x.Service,
                $"HTTP {x.Status} {x.Host} from {x.ClientIp} ({x.DurationMs:0.#} ms)",
                x.RequestId)));
        }

        if (mode is "all" or "firewall")
        {
            var fwQuery = db.FirewallEvents.AsNoTracking().Where(x => x.ReceivedAt >= cutoff);
            if (pattern is not null)
                fwQuery = fwQuery.Where(x => EF.Functions.ILike(x.Firewall, pattern) || EF.Functions.ILike(x.SourceIp, pattern)
                    || EF.Functions.ILike(x.Rule, pattern)
                    || (x.Signature != null && EF.Functions.ILike(x.Signature, pattern))
                    || (x.Backend != null && EF.Functions.ILike(x.Backend, pattern)));
            var fwRows = await fwQuery.OrderByDescending(x => x.ReceivedAt).Take(perSource)
                .Select(x => new { x.Id, x.ReceivedAt, x.Action, x.Kind, x.Firewall, x.SourceIp, x.DestinationIp, x.DestinationPort, x.Rule, x.Signature, x.Backend, x.RequestId })
                .ToListAsync(ct);
            entries.AddRange(fwRows.Select(x =>
            {
                var extra = x.Signature ?? (string.IsNullOrEmpty(x.Backend) ? (string.IsNullOrEmpty(x.Rule) ? null : x.Rule) : x.Backend);
                return new UnifiedLogEntry(
                    "fw:" + x.Id,
                    "firewall",
                    x.ReceivedAt,
                    x.Action == "Blocked" ? "Warning" : "Info",
                    $"{x.Firewall} ({x.Kind})",
                    $"{x.Action} {x.SourceIp} -> {(string.IsNullOrEmpty(x.DestinationIp) ? "-" : x.DestinationIp)}{(x.DestinationPort.HasValue ? ":" + x.DestinationPort : "")}{(string.IsNullOrEmpty(extra) ? "" : " · " + extra)}",
                    x.RequestId);
            }));
        }

        if (mode is "all" or "system")
        {
            var sysQuery = db.Activities.AsNoTracking().Where(x => x.Entity != "Auth" && x.At >= cutoff);
            if (pattern is not null)
                sysQuery = sysQuery.Where(x => EF.Functions.ILike(x.Action, pattern) || EF.Functions.ILike(x.Entity, pattern)
                    || EF.Functions.ILike(x.Actor, pattern) || (x.Detail != null && EF.Functions.ILike(x.Detail, pattern)));
            var sysRows = await sysQuery.OrderByDescending(x => x.At).ThenByDescending(x => x.Id).Take(perSource)
                .Select(x => new { x.Id, x.At, x.Entity, x.Action, x.Actor, x.Detail })
                .ToListAsync(ct);
            entries.AddRange(sysRows.Select(x => new UnifiedLogEntry(
                "sys:" + x.Id,
                "system",
                x.At,
                "Info",
                $"{x.Entity} · {x.Actor}",
                string.IsNullOrEmpty(x.Detail) ? x.Action : $"{x.Action}: {x.Detail}",
                null)));
        }

        var filtered = levelFilter is null
            ? entries
            : entries.Where(x => string.Equals(x.Level, levelFilter, StringComparison.OrdinalIgnoreCase)).ToList();

        var ordered = filtered.OrderByDescending(x => x.At).Take(cap).ToArray();
        var nowUtc = DateTimeOffset.UtcNow;
        var spanSeconds = Math.Max(60.0, (nowUtc - cutoff).TotalSeconds);
        const int bucketCount = 12;
        var bucketSeconds = spanSeconds / bucketCount;
        var counts = new int[bucketCount];
        foreach (var item in filtered)
        {
            var idx = (int)Math.Floor((item.At - cutoff).TotalSeconds / bucketSeconds);
            if (idx >= 0 && idx < bucketCount) counts[idx]++;
        }
        var buckets = Enumerable.Range(0, bucketCount)
            .Select(i => new { at = cutoff.AddSeconds(i * bucketSeconds), count = counts[i] })
            .ToArray();

        return Results.Ok(new { source = mode, hours = windowHours, level = levelFilter, total = ordered.Length, buckets, items = ordered });
    }

    private static async Task<IResult> GetDatabaseHealth(Store db, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var canConnect = await db.Database.CanConnectAsync(ct);
        sw.Stop();

        var assets = await db.Assets.AsNoTracking().CountAsync(ct);
        var metrics = await db.Metrics.AsNoTracking().CountAsync(ct);
        var alerts = await db.Alerts.AsNoTracking().CountAsync(ct);
        var incidents = await db.Incidents.AsNoTracking().CountAsync(ct);
        var services = await db.MonitoredServices.AsNoTracking().CountAsync(ct);
        var deliveriesQueued = await db.Deliveries.AsNoTracking().CountAsync(x => x.State == "Queued", ct);
        var deliveriesFailed = await db.Deliveries.AsNoTracking().CountAsync(x => x.State == "Failed", ct);
        var firewallEvents = await EstimateRowsAsync(db, "FirewallEvents", () => db.FirewallEvents.AsNoTracking().LongCountAsync(ct), ct);
        var trafficTraces = await EstimateRowsAsync(db, "TrafficTraceEvents", () => db.TrafficTraceEvents.AsNoTracking().LongCountAsync(ct), ct);
        var applicationTraces = await EstimateRowsAsync(db, "ApplicationTraceEvents", () => db.ApplicationTraceEvents.AsNoTracking().LongCountAsync(ct), ct);
        var nocRecords = await db.NocRecords.AsNoTracking().CountAsync(ct);
        var rollupStats = await db.FirewallRollupHours.AsNoTracking()
            .GroupBy(_ => 1)
            .Select(g => new { Hours = g.Count(), Oldest = (DateTimeOffset?)g.Min(x => x.BucketHour), Newest = (DateTimeOffset?)g.Max(x => x.BucketHour) })
            .SingleOrDefaultAsync(ct);
        var lastRestore = await Operations.LastRestore(db, ct);

        return Results.Ok(new
        {
            status = canConnect ? "Healthy" : "Unavailable",
            engine = "PostgreSQL",
            pingMs = Math.Round(sw.Elapsed.TotalMilliseconds, 2),
            checkedAt = DateTimeOffset.UtcNow,
            lastRestore,
            rollups = new
            {
                hours = rollupStats?.Hours ?? 0,
                oldestHour = rollupStats?.Oldest,
                newestHour = rollupStats?.Newest,
            },
            tables = new
            {
                assets,
                metrics,
                alerts,
                incidents,
                services,
                deliveriesQueued,
                deliveriesFailed,
                firewallEvents,
                trafficTraces,
                applicationTraces,
                nocRecords,
            },
        });
    }

    private static async Task<long> EstimateRowsAsync(
        Store db,
        string tableName,
        Func<Task<long>> fallbackCount,
        CancellationToken ct)
    {
        var est = await db.Database
            .SqlQuery<long>($"""SELECT COALESCE(reltuples, -1)::bigint AS "Value" FROM pg_class WHERE relname = {tableName} AND relkind = 'r' LIMIT 1""")
            .FirstOrDefaultAsync(ct);
        return est >= 0 ? est : await fallbackCount();
    }

    private static async Task<IResult> GetCapacity(Store db, CancellationToken ct, string? site, int? hours)
    {
        var windowHours = Math.Clamp(hours ?? 24, 1, 168);
        var until = DateTimeOffset.UtcNow;
        var from = until.AddHours(-windowHours);
        var siteFilter = string.IsNullOrWhiteSpace(site) ? null : site.Trim();

        var assetQuery = db.Assets.AsNoTracking();
        if (siteFilter is not null) assetQuery = assetQuery.Where(x => x.Site == siteFilter);
        var assets = await assetQuery.OrderBy(x => x.Name).Take(100)
            .Select(x => new { x.Id, x.Name, x.Site, x.Environment, x.Group, x.Status })
            .ToListAsync(ct);
        var assetIds = assets.Select(x => x.Id).ToArray();

        var stats = assetIds.Length == 0 ? [] : await db.Metrics.AsNoTracking()
            .Where(m => assetIds.Contains(m.AssetId) && m.OccurredAt >= from && m.OccurredAt <= until)
            .GroupBy(m => m.AssetId)
            .Select(g => new
            {
                AssetId = g.Key,
                sampleCount = g.Count(),
                avgCpu = g.Average(x => x.Cpu),
                maxCpu = g.Max(x => x.Cpu),
                avgRam = g.Average(x => x.Ram),
                maxRam = g.Max(x => x.Ram),
                avgDisk = g.Average(x => x.Disk),
                maxDisk = g.Max(x => x.Disk),
                avgNetworkBps = g.Average(x => x.NetworkBps),
                avgLatencyMs = g.Average(x => x.LatencyMs),
                maxPacketLossPct = g.Max(x => x.PacketLossPct),
            }).ToListAsync(ct);
        var byAsset = stats.ToDictionary(x => x.AssetId);

        var items = assets.Select(a =>
        {
            byAsset.TryGetValue(a.Id, out var s);
            var peak = new[] { s?.maxCpu, s?.maxRam, s?.maxDisk }.Where(v => v.HasValue).Select(v => v!.Value).DefaultIfEmpty(-1).Max();
            var pressure = s is null || s.sampleCount == 0 ? "No telemetry"
                : peak >= 90 ? "Critical"
                : peak >= 75 ? "Watch"
                : "Normal";
            return new
            {
                a.Id,
                a.Name,
                a.Site,
                a.Environment,
                a.Group,
                a.Status,
                pressure,
                sampleCount = s?.sampleCount ?? 0,
                avgCpu = s?.avgCpu,
                maxCpu = s?.maxCpu,
                avgRam = s?.avgRam,
                maxRam = s?.maxRam,
                avgDisk = s?.avgDisk,
                maxDisk = s?.maxDisk,
                avgNetworkBps = s?.avgNetworkBps,
                avgLatencyMs = s?.avgLatencyMs,
                maxPacketLossPct = s?.maxPacketLossPct,
            };
        }).ToArray();

        return Results.Ok(new
        {
            hours = windowHours,
            from,
            until,
            site = siteFilter,
            methodology = "deterministic-window-statistics",
            summary = new
            {
                totalAssets = items.Length,
                critical = items.Count(x => x.pressure == "Critical"),
                watch = items.Count(x => x.pressure == "Watch"),
                normal = items.Count(x => x.pressure == "Normal"),
                noTelemetry = items.Count(x => x.pressure == "No telemetry"),
            },
            items,
        });
    }

    private static async Task<IResult> GetAiInsights(Store db, OpenRouterSettings ai, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var since = now.AddHours(-24);
        var resolved = await ai.Resolve(db, ct);

        var analyses = await db.Analyses.AsNoTracking()
            .OrderByDescending(x => x.CreatedAt)
            .Take(40)
            .Join(db.Incidents.AsNoTracking(), a => a.IncidentId, i => i.Id, (a, i) => new
            {
                a.Id,
                a.IncidentId,
                incidentTitle = i.Title,
                incidentStatus = i.Status,
                incidentPriority = i.Priority,
                a.State,
                a.Model,
                a.Result,
                a.Error,
                a.CreatedAt,
                i.AnalysisDecision,
                i.AnalysisReviewedBy,
            }).ToListAsync(ct);

        var alertPatterns = await db.Alerts.AsNoTracking()
            .Where(a => a.SourceStatus == "Active")
            .GroupBy(a => new { a.Title, a.Source, a.Site, a.Severity })
            .Select(g => new
            {
                g.Key.Title,
                g.Key.Source,
                g.Key.Site,
                g.Key.Severity,
                activeAlerts = g.Count(),
                totalOccurrences = g.Sum(x => x.Occurrences),
                lastSeen = g.Max(x => x.LastSeen),
            })
            .OrderByDescending(x => x.Severity)
            .ThenByDescending(x => x.totalOccurrences)
            .Take(25)
            .ToListAsync(ct);

        var usage24h = await db.Usage.AsNoTracking().Where(u => u.At >= since).ToListAsync(ct);
        return Results.Ok(new
        {
            aiEnabled = resolved.Active,
            autoTriage = resolved.AutoTriage,
            primaryModel = resolved.Policy.Primary,
            calls24h = usage24h.Count,
            cost24h = usage24h.Sum(x => x.Cost ?? 0m),
            analyses,
            alertPatterns,
        });
    }

    private static async Task<IResult> GetNavCounts(HttpContext c, Store db, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var activeAlerts = await db.Alerts.AsNoTracking().CountAsync(a => a.SourceStatus == "Active", ct);
        var openIncidents = await db.Incidents.AsNoTracking().CountAsync(i => i.Status != "Closed", ct);
        var activeMaintenance = await db.NocRecords.AsNoTracking().CountAsync(
            x => x.Domain == "maintenance"
                && (x.Status == "In Progress" || (x.Status == "Scheduled" && x.EffectiveAt <= now && (x.ExpiresAt == null || x.ExpiresAt >= now))),
            ct);
        int? pendingApprovals = CanOperate(c)
            ? await db.NocRecords.AsNoTracking().CountAsync(x => x.Domain == "approval" && x.Status == "Pending", ct)
            : null;

        return Results.Ok(new
        {
            activeAlerts,
            openIncidents,
            activeMaintenance,
            pendingApprovals,
        });
    }

    internal static async Task<NocRecord?> FindActiveMaintenanceAsync(
        Store db,
        string site,
        string? assetName,
        DateTimeOffset at,
        CancellationToken ct)
    {
        var active = await db.NocRecords.AsNoTracking()
            .Where(x => x.Domain == "maintenance"
                && (x.Status == "In Progress"
                    || (x.Status == "Scheduled" && x.EffectiveAt <= at && (x.ExpiresAt == null || x.ExpiresAt >= at))))
            .OrderByDescending(x => x.UpdatedAt)
            .Take(50)
            .ToListAsync(ct);

        foreach (var mw in active)
        {
            if (!string.IsNullOrWhiteSpace(mw.Site) && !string.Equals(mw.Site, site, StringComparison.OrdinalIgnoreCase))
                continue;

            string? scopedAsset = null;
            if (!string.IsNullOrEmpty(mw.MetadataJson))
            {
                try
                {
                    using var doc = JsonDocument.Parse(mw.MetadataJson);
                    if (doc.RootElement.TryGetProperty("assetName", out var prop) && prop.ValueKind == JsonValueKind.String)
                        scopedAsset = prop.GetString()?.Trim();
                }
                catch { /* ignore malformed metadata */ }
            }

            if (!string.IsNullOrWhiteSpace(scopedAsset) &&
                !string.Equals(scopedAsset, assetName, StringComparison.OrdinalIgnoreCase))
                continue;

            return mw;
        }
        return null;
    }

    private static async Task<IResult> GetActiveMaintenance(Store db, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var items = await db.NocRecords.AsNoTracking()
            .Where(x => x.Domain == "maintenance"
                && (x.Status == "In Progress"
                    || (x.Status == "Scheduled" && x.EffectiveAt <= now && (x.ExpiresAt == null || x.ExpiresAt >= now))))
            .OrderBy(x => x.ExpiresAt ?? DateTimeOffset.MaxValue)
            .Take(50)
            .ToListAsync(ct);

        return Results.Ok(new { checkedAt = now, count = items.Count, items = items.Select(ProjectRecord) });
    }

    internal static string? ExtractHostname(NocRecord record)
    {
        if (!string.IsNullOrEmpty(record.MetadataJson))
        {
            try
            {
                using var doc = JsonDocument.Parse(record.MetadataJson);
                if (doc.RootElement.TryGetProperty("hostname", out var h) && h.ValueKind == JsonValueKind.String)
                {
                    var candidate = h.GetString()?.Trim();
                    if (!string.IsNullOrEmpty(candidate)) return candidate;
                }
            }
            catch { /* ignore */ }
        }
        if (string.IsNullOrWhiteSpace(record.Reference)) return null;
        var tokens = record.Reference.Split([' ', '@', ',', ';', '/'], StringSplitOptions.RemoveEmptyEntries);
        foreach (var tok in tokens)
        {
            if (tok.Contains('.') && !tok.StartsWith("http", StringComparison.OrdinalIgnoreCase))
                return tok.Trim();
        }
        return record.Reference.Trim();
    }

    internal static bool IsValidHostname(string host)
    {
        if (host.Length is < 1 or > 253) return false;
        foreach (var ch in host)
        {
            if (!(char.IsAsciiLetterOrDigit(ch) || ch is '.' or '-')) return false;
        }
        return !host.StartsWith('-') && !host.EndsWith('-');
    }

    private static async Task<IResult> CheckDnsProbe(Guid id, HttpContext c, Store db, CancellationToken ct)
    {
        var record = await db.NocRecords.SingleOrDefaultAsync(x => x.Id == id && x.Domain == "dns-probe", ct);
        if (record is null) return Results.NotFound();

        var host = ExtractHostname(record);
        if (string.IsNullOrEmpty(host) || !IsValidHostname(host))
            return Results.BadRequest(new { error = "DNS probe requires a valid hostname in metadata.hostname or reference." });

        string? expectedIp = null;
        var existingMeta = new Dictionary<string, object?>(StringComparer.Ordinal);
        if (!string.IsNullOrEmpty(record.MetadataJson))
        {
            try
            {
                var parsed = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(record.MetadataJson);
                if (parsed is not null)
                {
                    foreach (var kv in parsed) existingMeta[kv.Key] = kv.Value;
                    if (parsed.TryGetValue("expectedIp", out var exp) && exp.ValueKind == JsonValueKind.String)
                        expectedIp = exp.GetString()?.Trim();
                }
            }
            catch { /* ignore */ }
        }

        var sw = Stopwatch.StartNew();
        string[] resolved = [];
        string? error = null;
        try
        {
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(TimeSpan.FromSeconds(5));
            var addresses = await System.Net.Dns.GetHostAddressesAsync(host, timeoutCts.Token);
            resolved = addresses.Select(a => a.ToString()).Distinct(StringComparer.OrdinalIgnoreCase).Take(8).ToArray();
        }
        catch (Exception ex)
        {
            error = SafeData.Text(ex.Message) ?? "DNS lookup failed";
        }
        sw.Stop();

        var matched = resolved.Length > 0 && (string.IsNullOrWhiteSpace(expectedIp) || resolved.Contains(expectedIp, StringComparer.OrdinalIgnoreCase));
        record.Status = matched ? "Healthy" : "Degraded";
        var now = DateTimeOffset.UtcNow;
        existingMeta["hostname"] = host;
        existingMeta["lastCheckedAt"] = now.ToString("O");
        existingMeta["latencyMs"] = Math.Round(sw.Elapsed.TotalMilliseconds, 1);
        existingMeta["resolvedIps"] = string.Join(", ", resolved);
        existingMeta["lastError"] = error ?? (resolved.Length == 0 ? "No DNS records returned" : matched ? "" : $"Expected {expectedIp}");
        var metaElem = JsonSerializer.SerializeToElement(existingMeta);
        record.MetadataJson = SafeData.Redact(metaElem)?.GetRawText();
        record.UpdatedAt = now;

        Operations.Record(db, c, "NocRecord", record.Id, "Checked dns-probe", $"{host} -> {record.Status} ({Math.Round(sw.Elapsed.TotalMilliseconds, 1)}ms)");
        await db.SaveChangesAsync(ct);

        return Results.Ok(new
        {
            record = ProjectRecord(record),
            hostname = host,
            latencyMs = Math.Round(sw.Elapsed.TotalMilliseconds, 1),
            resolvedIps = resolved,
            matched,
            error = existingMeta["lastError"],
            checkedAt = now,
        });
    }

    public sealed record CollectorSnapshotItem(
        string ExternalKey,
        string Title,
        string? Status,
        string? Reference,
        string? Summary,
        JsonElement? Metadata);

    public sealed record CollectorSnapshotInput(
        int SchemaVersion,
        string Collector,
        string? Category,
        DateTimeOffset? ObservedAt,
        CollectorSnapshotItem[] Items);

    private static string? CollectorToDomain(string collector) => collector.Trim().ToLowerInvariant() switch
    {
        "interfaces" => "net-interface",
        "infrastructure" => "infra-item",
        "containers" => "container-item",
        "databases" => "external-db",
        _ => null,
    };

    internal static async Task<IResult> IngestSnapshot(
        CollectorSnapshotInput input,
        HttpContext c,
        Store db,
        IngressQuota quota,
        CancellationToken ct)
    {
        var key = c.Request.Headers["X-Ingestion-Key"].ToString();
        if (key.Length != 64 || key.Any(x => !char.IsAsciiHexDigit(x))) return Results.Unauthorized();
        var integration = await db.Integrations.AsNoTracking().SingleOrDefaultAsync(x => x.KeyHash == Ingestion.Hash(key), ct);
        if (integration is null) return Results.Unauthorized();
        if (!quota.Allow(integration.Id)) return Results.StatusCode(429);

        var domain = input is null ? null : CollectorToDomain(input.Collector ?? "");
        if (input is null || input.SchemaVersion != 1 || domain is null || input.Items is null || input.Items.Length is 0 or > 100)
            return Results.BadRequest(new { error = "Invalid noc-snapshot payload (schemaVersion=1, collector in interfaces|infrastructure|containers|databases, 1..100 items)." });

        var now = DateTimeOffset.UtcNow;
        var observedAt = (input.ObservedAt ?? now).ToUniversalTime();
        if (observedAt > now.AddMinutes(5))
            return Results.BadRequest(new { error = "observedAt cannot be more than 5 minutes in the future." });

        var collectorName = (input.Collector ?? "").Trim().ToLowerInvariant();

        var category = string.IsNullOrWhiteSpace(input.Category) ? null : input.Category.Trim().ToLowerInvariant();
        var site = integration.Site;
        var existingRows = await db.NocRecords
            .Where(x => x.Domain == domain && x.Site == site)
            .ToListAsync(ct);

        var byRef = new Dictionary<string, NocRecord>(StringComparer.OrdinalIgnoreCase);
        foreach (var r in existingRows)
        {
            if (!string.IsNullOrWhiteSpace(r.Reference) && !byRef.ContainsKey(r.Reference))
                byRef[r.Reference] = r;
        }

        var upserted = 0;
        var rejected = 0;
        foreach (var item in input.Items)
        {
            var extKey = item.ExternalKey?.Trim();
            var title = item.Title?.Trim();
            if (string.IsNullOrEmpty(extKey) || extKey.Length > 200 || string.IsNullOrEmpty(title) || title.Length > 200)
            {
                rejected++;
                continue;
            }

            var metaDict = new Dictionary<string, object?>(StringComparer.Ordinal);
            if (item.Metadata.HasValue && item.Metadata.Value.ValueKind == JsonValueKind.Object)
            {
                foreach (var prop in item.Metadata.Value.EnumerateObject())
                    metaDict[prop.Name] = prop.Value;
            }
            if (category is not null && !metaDict.ContainsKey("category")) metaDict["category"] = category;
            metaDict["collector"] = collectorName;
            metaDict["externalKey"] = extKey;
            metaDict["sourceInstance"] = integration.Instance;
            metaDict["observedAt"] = observedAt.ToString("O");
            var cleanMeta = SafeData.Redact(JsonSerializer.SerializeToElement(metaDict))?.GetRawText();
            if (cleanMeta is { Length: > 4000 })
            {
                rejected++;
                continue;
            }

            var status = string.IsNullOrWhiteSpace(item.Status) ? "Healthy" : item.Status.Trim();
            if (status.Length > 48) status = status[..48];
            var summary = string.IsNullOrWhiteSpace(item.Summary) ? null : SafeData.Text(item.Summary.Trim());
            if (summary is { Length: > 2000 }) summary = summary[..2000];

            if (byRef.TryGetValue(extKey, out var existing))
            {
                existing.Title = SafeData.Text(title) ?? title;
                existing.Status = status;
                existing.Summary = summary;
                existing.MetadataJson = cleanMeta;
                existing.UpdatedAt = now;
            }
            else
            {
                var created = new NocRecord
                {
                    Id = Guid.NewGuid(),
                    Domain = domain,
                    Site = site,
                    Title = SafeData.Text(title) ?? title,
                    Status = status,
                    Owner = integration.Name,
                    Reference = extKey,
                    Summary = summary,
                    MetadataJson = cleanMeta,
                    CreatedBy = $"collector:{integration.Instance}",
                    CreatedAt = now,
                    UpdatedAt = now,
                };
                db.NocRecords.Add(created);
                byRef[extKey] = created;
            }
            upserted++;
        }

        await db.Integrations.Where(x => x.Id == integration.Id && x.KeyHash == integration.KeyHash)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.LastReceived, x => x.LastReceived > now ? x.LastReceived : now), ct);
        await db.SaveChangesAsync(ct);

        return Results.Ok(new { domain, site, observedAt, upserted, rejected });
    }

    private static async Task<IResult> GetCollectorSummary(Store db, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var staleCutoff = now.AddMinutes(-30);
        var domains = new[] { "net-interface", "infra-item", "container-item", "external-db" };
        var rows = await db.NocRecords.AsNoTracking()
            .Where(x => domains.Contains(x.Domain))
            .Select(x => new { x.Domain, x.Status, x.UpdatedAt })
            .ToListAsync(ct);

        var summary = domains.Select(d =>
        {
            var group = rows.Where(r => r.Domain == d).ToList();
            return new
            {
                domain = d,
                total = group.Count,
                fresh = group.Count(r => r.UpdatedAt >= staleCutoff),
                degraded = group.Count(r => r.Status is "Degraded" or "Down" or "Critical" or "Failed" or "Offline"),
                lastUpdatedAt = group.Count > 0 ? group.Max(r => r.UpdatedAt) : (DateTimeOffset?)null,
            };
        }).ToArray();

        return Results.Ok(new { checkedAt = now, collectors = summary });
    }

    private static string? ReadMetaString(string? metadataJson, string key)
    {
        if (string.IsNullOrEmpty(metadataJson)) return null;
        try
        {
            using var doc = JsonDocument.Parse(metadataJson);
            if (doc.RootElement.TryGetProperty(key, out var val) && val.ValueKind == JsonValueKind.String)
                return val.GetString()?.Trim();
        }
        catch { /* ignore */ }
        return null;
    }

    private static async Task<IResult> RunWorkflow(Guid id, HttpContext c, Store db, CancellationToken ct)
    {
        var wf = await db.NocRecords.SingleOrDefaultAsync(x => x.Id == id && x.Domain == "workflow", ct);
        if (wf is null) return Results.NotFound();

        var sw = Stopwatch.StartNew();
        var actionType = (ReadMetaString(wf.MetadataJson, "actionType") ?? "diagnostic-snapshot").ToLowerInvariant();
        string status = "Completed";
        string outputSummary;

        if (actionType == "check-all-dns")
        {
            var probes = await db.NocRecords.Where(x => x.Domain == "dns-probe").Take(10).ToListAsync(ct);
            var ok = 0;
            var deg = 0;
            foreach (var p in probes)
            {
                var host = ExtractHostname(p);
                if (string.IsNullOrEmpty(host) || !IsValidHostname(host)) { deg++; continue; }
                try
                {
                    using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    cts.CancelAfter(TimeSpan.FromSeconds(3));
                    var addrs = await Dns.GetHostAddressesAsync(host, cts.Token);
                    if (addrs.Length > 0) { ok++; p.Status = "Healthy"; } else { deg++; p.Status = "Degraded"; }
                }
                catch { deg++; p.Status = "Degraded"; }
                p.UpdatedAt = DateTimeOffset.UtcNow;
            }
            outputSummary = $"Checked {probes.Count} DNS probes: {ok} healthy, {deg} degraded.";
        }
        else if (actionType == "generate-digest")
        {
            var activeAlerts = await db.Alerts.AsNoTracking().CountAsync(a => a.SourceStatus == "Active", ct);
            var openInc = await db.Incidents.AsNoTracking().CountAsync(i => i.Status != "Closed", ct);
            var svcCount = await db.MonitoredServices.AsNoTracking().CountAsync(ct);
            outputSummary = $"NOC Digest: {svcCount} services, {activeAlerts} active alerts, {openInc} open incidents.";
        }
        else
        {
            var assets = await db.Assets.AsNoTracking().CountAsync(ct);
            var activeAlerts = await db.Alerts.AsNoTracking().CountAsync(a => a.SourceStatus == "Active", ct);
            var openInc = await db.Incidents.AsNoTracking().CountAsync(i => i.Status != "Closed", ct);
            var activeMw = await db.NocRecords.AsNoTracking().CountAsync(x => x.Domain == "maintenance" && x.Status == "In Progress", ct);
            outputSummary = $"Diagnostic snapshot: {assets} assets, {activeAlerts} active alerts, {openInc} open incidents, {activeMw} active maintenance.";
        }

        sw.Stop();
        var now = DateTimeOffset.UtcNow;
        var run = new NocRecord
        {
            Id = Guid.NewGuid(),
            Domain = "workflow-run",
            Site = wf.Site,
            Title = $"Run: {wf.Title}",
            Status = status,
            Owner = c.User.Identity?.Name ?? "operator",
            Reference = wf.Id.ToString(),
            Summary = outputSummary,
            MetadataJson = JsonSerializer.Serialize(new { actionType, durationMs = Math.Round(sw.Elapsed.TotalMilliseconds, 1), workflowTitle = wf.Title }),
            CreatedBy = c.User.Identity?.Name ?? "operator",
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.NocRecords.Add(run);
        Operations.Record(db, c, "NocRecord", run.Id, "Executed workflow", $"{wf.Title}: {outputSummary}");
        await db.SaveChangesAsync(ct);
        return Results.Ok(new { run = ProjectRecord(run), actionType, durationMs = Math.Round(sw.Elapsed.TotalMilliseconds, 1), outputSummary });
    }

    private static async Task<IResult> RunScheduledReport(Guid id, HttpContext c, Store db, CancellationToken ct)
    {
        var report = await db.NocRecords.SingleOrDefaultAsync(x => x.Id == id && x.Domain == "scheduled-report", ct);
        if (report is null) return Results.NotFound();

        var sw = Stopwatch.StartNew();
        var now = DateTimeOffset.UtcNow;
        var siteFilter = string.IsNullOrWhiteSpace(report.Site) ? null : report.Site;
        var assetsQ = db.Assets.AsNoTracking();
        var alertsQ = db.Alerts.AsNoTracking().Where(a => a.SourceStatus == "Active");
        var servicesQ = db.MonitoredServices.AsNoTracking();
        if (siteFilter is not null)
        {
            assetsQ = assetsQ.Where(a => a.Site == siteFilter);
            alertsQ = alertsQ.Where(a => a.Site == siteFilter);
            servicesQ = servicesQ.Where(s => s.Site == siteFilter);
        }

        var totalAssets = await assetsQ.CountAsync(ct);
        var problemAssets = await assetsQ.CountAsync(a => a.Status == "Problem", ct);
        var activeAlerts = await alertsQ.CountAsync(ct);
        var openIncidents = await db.Incidents.AsNoTracking().CountAsync(i => i.Status != "Closed", ct);
        var services = await servicesQ.CountAsync(ct);
        sw.Stop();

        var summaryText = $"{(siteFilter ?? "All sites")}: {totalAssets} assets ({problemAssets} problem), {services} services, {activeAlerts} active alerts, {openIncidents} open incidents.";
        var run = new NocRecord
        {
            Id = Guid.NewGuid(),
            Domain = "workflow-run",
            Site = report.Site,
            Title = $"Report: {report.Title}",
            Status = "Completed",
            Owner = c.User.Identity?.Name ?? "operator",
            Reference = report.Id.ToString(),
            Summary = summaryText,
            MetadataJson = JsonSerializer.Serialize(new { actionType = "scheduled-report", durationMs = Math.Round(sw.Elapsed.TotalMilliseconds, 1), totalAssets, problemAssets, services, activeAlerts, openIncidents }),
            CreatedBy = c.User.Identity?.Name ?? "operator",
            CreatedAt = now,
            UpdatedAt = now,
        };
        report.UpdatedAt = now;
        db.NocRecords.Add(run);
        Operations.Record(db, c, "NocRecord", run.Id, "Generated scheduled-report", $"{report.Title}: {summaryText}");
        await db.SaveChangesAsync(ct);

        return Results.Ok(new
        {
            generatedAt = now,
            reportTitle = report.Title,
            site = siteFilter ?? "All sites",
            metrics = new { totalAssets, problemAssets, services, activeAlerts, openIncidents },
            summary = summaryText,
            run = ProjectRecord(run),
        });
    }

    private static bool IsPrivateOrLoopback(IPAddress ip)
    {
        if (IPAddress.IsLoopback(ip)) return true;
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            if (b[0] == 10 || b[0] == 127 || b[0] == 0) return true;
            if (b[0] == 169 && b[1] == 254) return true;
            if (b[0] == 172 && b[1] is >= 16 and <= 31) return true;
            if (b[0] == 192 && b[1] == 168) return true;
            if (b[0] == 100 && b[1] is >= 64 and <= 127) return true;
        }
        else if (ip.AddressFamily == AddressFamily.InterNetworkV6)
        {
            if (ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal || ip.IsIPv6Multicast) return true;
            var b = ip.GetAddressBytes();
            if ((b[0] & 0xfe) == 0xfc) return true;
        }
        return false;
    }

    private static async Task<IResult> TestWebhookEndpoint(Guid id, HttpContext c, Store db, IHttpClientFactory httpFactory, CancellationToken ct)
    {
        var hook = await db.NocRecords.SingleOrDefaultAsync(x => x.Id == id && x.Domain == "webhook-endpoint", ct);
        if (hook is null) return Results.NotFound();

        var urlText = ReadMetaString(hook.MetadataJson, "url") ?? hook.Reference?.Trim();
        if (string.IsNullOrWhiteSpace(urlText) || !Uri.TryCreate(urlText, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
            return Results.BadRequest(new { error = "Webhook endpoint requires a valid http(s) URL." });

        IPAddress[] resolved;
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(4));
            resolved = await Dns.GetHostAddressesAsync(uri.DnsSafeHost, cts.Token);
        }
        catch
        {
            return Results.BadRequest(new { error = "Could not resolve webhook target host." });
        }

        if (resolved.Length == 0 || resolved.Any(IsPrivateOrLoopback))
            return Results.BadRequest(new { error = "Webhook target host resolves to a blocked loopback, link-local, or private address." });

        var now = DateTimeOffset.UtcNow;
        var payloadJson = JsonSerializer.Serialize(new
        {
            @event = "kosmos.webhook.test",
            webhookId = hook.Id,
            title = hook.Title,
            site = hook.Site,
            sentAt = now,
        });
        var signingKey = SHA256.HashData(Encoding.UTF8.GetBytes($"kosmos-webhook:{hook.Id}:{hook.CreatedAt:O}"));
        var signature = Convert.ToHexString(HMACSHA256.HashData(signingKey, Encoding.UTF8.GetBytes(payloadJson))).ToLowerInvariant();

        var sw = Stopwatch.StartNew();
        int? statusCode = null;
        string outcome = "Failed";
        string detail;
        try
        {
            var client = httpFactory.CreateClient("Notifications");
            using var req = new HttpRequestMessage(HttpMethod.Post, uri)
            {
                Content = new StringContent(payloadJson, Encoding.UTF8, "application/json"),
            };
            req.Headers.TryAddWithoutValidation("X-Kosmos-Event", "kosmos.webhook.test");
            req.Headers.TryAddWithoutValidation("X-Kosmos-Signature-256", "sha256=" + signature);
            using var resp = await client.SendAsync(req, ct);
            statusCode = (int)resp.StatusCode;
            outcome = resp.IsSuccessStatusCode ? "Completed" : "Failed";
            detail = $"HTTP {statusCode} from {uri.DnsSafeHost} ({Math.Round(sw.Elapsed.TotalMilliseconds, 1)}ms)";
        }
        catch (Exception ex)
        {
            detail = SafeData.Text(ex.Message) ?? "Webhook request failed";
        }
        sw.Stop();

        var run = new NocRecord
        {
            Id = Guid.NewGuid(),
            Domain = "workflow-run",
            Site = hook.Site,
            Title = $"Webhook test: {hook.Title}",
            Status = outcome,
            Owner = c.User.Identity?.Name ?? "admin",
            Reference = hook.Id.ToString(),
            Summary = detail,
            MetadataJson = JsonSerializer.Serialize(new { actionType = "webhook-test", statusCode, durationMs = Math.Round(sw.Elapsed.TotalMilliseconds, 1) }),
            CreatedBy = c.User.Identity?.Name ?? "admin",
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.NocRecords.Add(run);
        Operations.Record(db, c, "NocRecord", run.Id, "Tested webhook-endpoint", $"{hook.Title}: {detail}");
        await db.SaveChangesAsync(ct);

        return Results.Ok(new { outcome, statusCode, durationMs = Math.Round(sw.Elapsed.TotalMilliseconds, 1), detail, signaturePrefix = "sha256=" + signature[..12] + "…" });
    }

    private static async Task<IResult> GetWorkersStatus(Store db, NocWorkerState state, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var horizon = now.AddDays(30);
        var activeDnsProbes = await db.NocRecords.AsNoTracking()
            .CountAsync(x => x.Domain == "dns-probe" && x.Status != "Paused", ct);
        var activeScheduledReports = await db.NocRecords.AsNoTracking()
            .CountAsync(x => x.Domain == "scheduled-report" && x.Status == "Active", ct);
        var expiringContracts = await db.NocRecords.AsNoTracking()
            .CountAsync(x => (x.Domain == "warranty" || x.Domain == "license")
                && x.Status != "Archived" && x.Status != "Decommissioned"
                && x.ExpiresAt != null && x.ExpiresAt <= horizon, ct);

        return Results.Ok(new
        {
            enabled = state.Enabled,
            lastCycleAt = state.LastCycleAt,
            lastDnsSweepAt = state.LastDnsSweepAt,
            lastReportSweepAt = state.LastReportSweepAt,
            lastExpirySweepAt = state.LastExpirySweepAt,
            dnsCheckedLastCycle = state.DnsCheckedLastCycle,
            reportsGeneratedLastCycle = state.ReportsGeneratedLastCycle,
            expiryNoticesLastCycle = state.ExpiryNoticesLastCycle,
            lastError = state.LastError,
            activeDnsProbes,
            activeScheduledReports,
            expiringContracts,
        });
    }

    private static async Task<IResult> GetNetBirdConfig(Store db, NetBirdLiveStore nb, CancellationToken ct)
    {
        var (cfg, hasToken) = await nb.LoadConfigAsync(db, ct);
        return Results.Ok(new
        {
            configured = !string.IsNullOrWhiteSpace(cfg.BaseUrl) && hasToken,
            enabled = cfg.Enabled,
            baseUrl = cfg.BaseUrl,
            site = cfg.Site,
            sourceInstance = cfg.SourceInstance,
            freshnessThresholdSeconds = cfg.FreshnessThresholdSeconds,
            pollIntervalSeconds = cfg.PollIntervalSeconds,
            hasToken,
            lastSyncAt = nb.LastSyncAt,
            lastError = nb.LastError,
        });
    }

    private static async Task<IResult> UpdateNetBirdConfig(
        NetBirdConfigInput input,
        HttpContext c,
        Store db,
        NetBirdLiveStore nb,
        CancellationToken ct)
    {
        var (ok, error, cfg, hasToken) = await nb.SaveConfigAsync(db, c, input, ct);
        if (!ok || cfg is null) return Results.BadRequest(new { error = error ?? "Invalid NetBird config." });
        return Results.Ok(new
        {
            configured = !string.IsNullOrWhiteSpace(cfg.BaseUrl) && hasToken,
            enabled = cfg.Enabled,
            baseUrl = cfg.BaseUrl,
            site = cfg.Site,
            sourceInstance = cfg.SourceInstance,
            freshnessThresholdSeconds = cfg.FreshnessThresholdSeconds,
            pollIntervalSeconds = cfg.PollIntervalSeconds,
            hasToken,
            lastSyncAt = nb.LastSyncAt,
            lastError = nb.LastError,
        });
    }

    private static async Task<IResult> SyncNetBirdPeers(HttpContext c, Store db, NetBirdLiveStore nb, CancellationToken ct)
    {
        var (ok, error, peerCount) = await nb.SyncNowAsync(db, ct);
        if (!ok) return Results.BadRequest(new { error = error ?? "NetBird sync failed." });
        Operations.Record(db, c, "NetBird", Guid.Empty, "Synced NetBird peers", $"Fetched {peerCount} peers");
        await db.SaveChangesAsync(ct);
        return Results.Ok(await nb.QueryPeersAsync(db, null, ct));
    }

    private static async Task<IResult> GetNetBirdPeers(Store db, NetBirdLiveStore nb, CancellationToken ct, string? site)
        => Results.Ok(await nb.QueryPeersAsync(db, site, ct));

    private static bool MatchesAny(string? text, params string[] needles)
    {
        if (string.IsNullOrWhiteSpace(text)) return false;
        foreach (var n in needles)
            if (text.Contains(n, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    private sealed record FwHopAggRow(string Firewall, long Total, long Passed, long Blocked);
    private sealed record HpHopAggRow(string Firewall, long Total, long Errors5xx, long Warnings4xx, long Ok, long DurationSum, long DurationCount);
    private sealed record WanDestAggRow(string Ip, long Total, long Passed, long Blocked);

    private static async Task<IResult> GetIngressFlow(
        HttpContext c,
        Store db,
        GeoIp geo,
        QueryCache cache,
        FirewallRollupService rollups,
        CancellationToken ct,
        int? hours,
        string? site)
    {
        var windowHours = Math.Clamp(hours ?? 24, 1, 168);
        var siteFilter = string.IsNullOrWhiteSpace(site) ? null : site.Trim();
        var operate = CanOperate(c);

        var (payload, _) = await cache.GetOrCreateAsync(
            $"noc:ingress-flow:{windowHours}:{siteFilter ?? "*"}:{operate}",
            token => BuildIngressFlowAsync(db, geo, rollups, windowHours, siteFilter, operate, token),
            shouldCache: r => r.TotalActivity >= 50,
            ct: ct);
        return Results.Ok(payload);
    }

    private static async Task<(object Payload, long TotalActivity)> BuildIngressFlowAsync(
        Store db,
        GeoIp geo,
        FirewallRollupService rollups,
        int windowHours,
        string? siteFilter,
        bool operate,
        CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var since = now.AddHours(-windowHours);
        var (useRollup, rollupStartHour, currentHour) = operate
            ? await rollups.ResolveHybridWindowAsync(db, windowHours, now, ct)
            : (false, default, default);

        var assetSites = await db.Assets.AsNoTracking()
            .Where(a => a.Site != "")
            .Select(a => a.Site)
            .Distinct()
            .ToListAsync(ct);
        var serviceSites = await db.MonitoredServices.AsNoTracking()
            .Where(s => s.Site != "")
            .Select(s => s.Site)
            .Distinct()
            .ToListAsync(ct);
        var integrationSites = await db.Integrations.AsNoTracking()
            .Where(i => i.Site != "")
            .Select(i => i.Site)
            .Distinct()
            .ToListAsync(ct);
        var sites = assetSites
            .Concat(serviceSites)
            .Concat(integrationSites)
            .Where(s => !string.IsNullOrWhiteSpace(s))
            .Distinct(StringComparer.Ordinal)
            .OrderBy(s => s, StringComparer.Ordinal)
            .ToList();

        var alertsQ = db.Alerts.AsNoTracking().Where(a => a.SourceStatus == "Active");
        var assetsQ = db.Assets.AsNoTracking();
        var servicesQ = db.MonitoredServices.AsNoTracking();
        var nocQ = db.NocRecords.AsNoTracking();
        if (siteFilter is not null)
        {
            alertsQ = alertsQ.Where(a => a.Site == siteFilter);
            assetsQ = assetsQ.Where(a => a.Site == siteFilter);
            servicesQ = servicesQ.Where(s => s.Site == siteFilter);
            nocQ = nocQ.Where(n => n.Site == siteFilter);
        }

        var activeAlerts = await alertsQ.CountAsync(ct);
        var assetRows = await assetsQ.Select(a => new { a.Id, a.Name, a.Site, a.Status, a.Group }).ToListAsync(ct);
        var serviceRows = await servicesQ.Select(s => new { s.Id, s.Name, s.Site }).ToListAsync(ct);
        var nocRows = await nocQ
            .Where(n => n.Domain == "container-item" || n.Domain == "infra-item" || n.Domain == "dns-probe" || n.Domain == "external-db")
            .Select(n => new { n.Domain, n.Title, n.Status, n.Reference, n.MetadataJson })
            .ToListAsync(ct);

        long fwTotal = 0;
        long fwBlocked = 0;
        long fwPassed = 0;
        long fwOtherAction = 0;
        long unassignedFwTotal = 0;

        long haproxyRequests = 0;
        long haproxyErrors5xx = 0;
        long haproxyWarnings4xx = 0;
        long haproxyOk = 0;
        double? haproxyAvgMs = null;
        long unassignedHaproxyRequests = 0;

        long traefikRequests = 0;
        long traefikErrors5xx = 0;
        long traefikErrors4xx = 0;
        double? traefikAvgMs = null;
        int traefikServices = 0;
        long unassignedTraefikRequests = 0;

        int hpBindingsCount = 0;
        var firewallNodes = new List<object>();

        var firewallScope = siteFilter is null ? "deployment" : "site";
        var haproxyScope = siteFilter is null ? "deployment" : "site";
        var traefikScope = siteFilter is null ? "deployment" : "site";

        if (operate)
        {
            // Build verified firewall-name -> single-site attribution map from authenticated
            // OPNsense integrations and configured MonitoredService proxy bindings.
            // A firewall linked to more than one site is treated as shared/unassignable to a single site.
            var fwSiteCandidates = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
            void RegisterFwSite(string? fwName, string? mappedSite)
            {
                if (string.IsNullOrWhiteSpace(fwName) || string.IsNullOrWhiteSpace(mappedSite)) return;
                var key = fwName.Trim();
                if (!fwSiteCandidates.TryGetValue(key, out var set))
                {
                    set = new HashSet<string>(StringComparer.Ordinal);
                    fwSiteCandidates[key] = set;
                }
                set.Add(mappedSite.Trim());
            }

            var opnsenseIntegrations = await db.Integrations.AsNoTracking()
                .Where(i => i.Source == "opnsense" && i.Site != "")
                .Select(i => new { i.Instance, i.Name, i.Site })
                .ToListAsync(ct);
            foreach (var integ in opnsenseIntegrations)
            {
                RegisterFwSite(integ.Instance, integ.Site);
                RegisterFwSite(integ.Name, integ.Site);
            }

            var bindingSites = await (
                from b in db.ServiceProxyBackends.AsNoTracking()
                join s in db.MonitoredServices.AsNoTracking() on b.ServiceId equals s.Id
                select new { b.Firewall, s.Site }
            ).ToListAsync(ct);

            foreach (var bs in bindingSites)
            {
                RegisterFwSite(bs.Firewall, bs.Site);
            }

            hpBindingsCount = siteFilter is null
                ? bindingSites.Count
                : bindingSites.Count(b => string.Equals(b.Site, siteFilter, StringComparison.Ordinal));

            var verifiedFirewallSite = fwSiteCandidates
                .Where(kv => kv.Value.Count == 1)
                .ToDictionary(kv => kv.Key, kv => kv.Value.First(), StringComparer.OrdinalIgnoreCase);

            // 1. Firewall hop (Kind == "Firewall" ONLY; Lambda Hybrid Rollup + Live Current Hour)
            var fwAgg = useRollup
                ? await db.Database.SqlQuery<FwHopAggRow>($"""
                    WITH combined AS (
                        SELECT "Firewall",
                               "EventCount" AS total,
                               CASE WHEN "Action" = 'Passed' THEN "EventCount" ELSE 0 END AS passed,
                               CASE WHEN "Action" = 'Blocked' THEN "EventCount" ELSE 0 END AS blocked
                        FROM "FirewallHourlyRollups"
                        WHERE "Kind" = 'Firewall' AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT "Firewall",
                               COUNT(*)::bigint AS total,
                               COUNT(*) FILTER (WHERE "Action" = 'Passed')::bigint AS passed,
                               COUNT(*) FILTER (WHERE "Action" = 'Blocked')::bigint AS blocked
                        FROM "FirewallEvents"
                        WHERE "Kind" = 'Firewall' AND "ReceivedAt" >= {currentHour}
                        GROUP BY "Firewall"
                    )
                    SELECT "Firewall", SUM(total)::bigint AS "Total", SUM(passed)::bigint AS "Passed", SUM(blocked)::bigint AS "Blocked"
                    FROM combined
                    GROUP BY "Firewall"
                    """).ToListAsync(ct)
                : (await db.FirewallEvents.AsNoTracking()
                    .Where(f => f.ReceivedAt >= since && f.Kind == "Firewall")
                    .GroupBy(f => f.Firewall)
                    .Select(g => new
                    {
                        Firewall = g.Key,
                        Total = g.LongCount(),
                        Passed = g.LongCount(x => x.Action == "Passed"),
                        Blocked = g.LongCount(x => x.Action == "Blocked"),
                    })
                    .ToListAsync(ct))
                    .Select(x => new FwHopAggRow(x.Firewall, x.Total, x.Passed, x.Blocked))
                    .ToList();

            var includedFw = new List<(string Name, long Total, long Passed, long Blocked, long Other, string Scope, string? MappedSite)>();
            foreach (var row in fwAgg)
            {
                var name = string.IsNullOrWhiteSpace(row.Firewall) ? "OPNsense" : row.Firewall.Trim();
                verifiedFirewallSite.TryGetValue(name, out var mappedSite);
                var other = Math.Max(0L, row.Total - row.Passed - row.Blocked);

                if (siteFilter is not null)
                {
                    if (string.Equals(mappedSite, siteFilter, StringComparison.Ordinal))
                    {
                        includedFw.Add((name, row.Total, row.Passed, row.Blocked, other, "site", mappedSite));
                    }
                    else if (mappedSite is null)
                    {
                        unassignedFwTotal += row.Total;
                    }
                }
                else
                {
                    includedFw.Add((name, row.Total, row.Passed, row.Blocked, other, mappedSite is not null ? "site" : "deployment", mappedSite));
                }
            }

            fwTotal = includedFw.Sum(x => x.Total);
            fwPassed = includedFw.Sum(x => x.Passed);
            fwBlocked = includedFw.Sum(x => x.Blocked);
            fwOtherAction = includedFw.Sum(x => x.Other);

            if (siteFilter is not null)
            {
                firewallScope = includedFw.Count == 0 && unassignedFwTotal > 0 ? "unavailable"
                    : unassignedFwTotal > 0 ? "site-partial"
                    : "site";
            }

            foreach (var fg in includedFw.OrderByDescending(x => x.Total).Take(4))
            {
                var status = fg.Total > 0 ? "Healthy" : "Idle";
                firewallNodes.Add(new
                {
                    id = "fw:" + fg.Name,
                    name = fg.Name,
                    kind = "OPNsense / Gateway",
                    events = fg.Total,
                    passed = fg.Passed,
                    allowed = fg.Passed,
                    blocked = fg.Blocked,
                    otherAction = fg.Other,
                    scope = fg.Scope,
                    site = fg.MappedSite,
                    status,
                });
            }

            // 2. HAProxy hop (Kind == "HAProxy" ONLY; Lambda Hybrid Rollup + Live Current Hour)
            var hpAgg = useRollup
                ? await db.Database.SqlQuery<HpHopAggRow>($"""
                    WITH combined AS (
                        SELECT "Firewall",
                               "EventCount" AS total,
                               "Http5xxCount" AS e5,
                               "Http4xxCount" AS e4,
                               "HttpOkCount" AS ok,
                               "DurationSumMs" AS dsum,
                               "DurationCount" AS dcnt
                        FROM "FirewallHourlyRollups"
                        WHERE "Kind" = 'HAProxy' AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT "Firewall",
                               COUNT(*)::bigint AS total,
                               COUNT(*) FILTER (WHERE "HttpStatus" >= 500)::bigint AS e5,
                               COUNT(*) FILTER (WHERE "HttpStatus" >= 400 AND "HttpStatus" < 500)::bigint AS e4,
                               COUNT(*) FILTER (WHERE "HttpStatus" >= 200 AND "HttpStatus" < 400)::bigint AS ok,
                               COALESCE(SUM("DurationMs") FILTER (WHERE "DurationMs" IS NOT NULL), 0)::bigint AS dsum,
                               COUNT(*) FILTER (WHERE "DurationMs" IS NOT NULL)::bigint AS dcnt
                        FROM "FirewallEvents"
                        WHERE "Kind" = 'HAProxy' AND "ReceivedAt" >= {currentHour}
                        GROUP BY "Firewall"
                    )
                    SELECT "Firewall", SUM(total)::bigint AS "Total", SUM(e5)::bigint AS "Errors5xx",
                           SUM(e4)::bigint AS "Warnings4xx", SUM(ok)::bigint AS "Ok",
                           SUM(dsum)::bigint AS "DurationSum", SUM(dcnt)::bigint AS "DurationCount"
                    FROM combined
                    GROUP BY "Firewall"
                    """).ToListAsync(ct)
                : (await db.FirewallEvents.AsNoTracking()
                    .Where(f => f.ReceivedAt >= since && f.Kind == "HAProxy")
                    .GroupBy(f => f.Firewall)
                    .Select(g => new
                    {
                        Firewall = g.Key,
                        Total = g.LongCount(),
                        Errors5xx = g.LongCount(x => x.HttpStatus >= 500),
                        Warnings4xx = g.LongCount(x => x.HttpStatus >= 400 && x.HttpStatus < 500),
                        Ok = g.LongCount(x => x.HttpStatus >= 200 && x.HttpStatus < 400),
                        DurationSum = g.Where(x => x.DurationMs != null).Sum(x => (long)x.DurationMs!.Value),
                        DurationCount = g.LongCount(x => x.DurationMs != null),
                    })
                    .ToListAsync(ct))
                    .Select(x => new HpHopAggRow(x.Firewall, x.Total, x.Errors5xx, x.Warnings4xx, x.Ok, x.DurationSum, x.DurationCount))
                    .ToList();

            long hpDurationSum = 0;
            long hpDurationCount = 0;
            var hpMatchedAny = false;
            foreach (var row in hpAgg)
            {
                var name = string.IsNullOrWhiteSpace(row.Firewall) ? "OPNsense" : row.Firewall.Trim();
                verifiedFirewallSite.TryGetValue(name, out var mappedSite);

                if (siteFilter is not null)
                {
                    if (string.Equals(mappedSite, siteFilter, StringComparison.Ordinal))
                    {
                        hpMatchedAny = true;
                        haproxyRequests += row.Total;
                        haproxyErrors5xx += row.Errors5xx;
                        haproxyWarnings4xx += row.Warnings4xx;
                        haproxyOk += row.Ok;
                        hpDurationSum += row.DurationSum;
                        hpDurationCount += row.DurationCount;
                    }
                    else if (mappedSite is null)
                    {
                        unassignedHaproxyRequests += row.Total;
                    }
                }
                else
                {
                    haproxyRequests += row.Total;
                    haproxyErrors5xx += row.Errors5xx;
                    haproxyWarnings4xx += row.Warnings4xx;
                    haproxyOk += row.Ok;
                    hpDurationSum += row.DurationSum;
                    hpDurationCount += row.DurationCount;
                }
            }

            if (hpDurationCount > 0)
            {
                haproxyAvgMs = Math.Round((double)hpDurationSum / hpDurationCount, 1);
            }

            if (siteFilter is not null)
            {
                haproxyScope = !hpMatchedAny && unassignedHaproxyRequests > 0 ? "unavailable"
                    : unassignedHaproxyRequests > 0 ? "site-partial"
                    : "site";
            }

            // 3. Traefik hop (filtered strictly to traefik provider; full-window server-side aggregate)
            var traefikJoined =
                from t in db.TrafficTraceEvents.AsNoTracking()
                join i in db.Integrations.AsNoTracking() on t.IntegrationId equals i.Id
                where t.ReceivedAt >= since && (t.Provider == "traefik" || t.Provider == "")
                select new { t.Service, t.Status, t.DurationMs, i.Site };

            if (siteFilter is not null)
            {
                unassignedTraefikRequests = await traefikJoined
                    .Where(x => x.Site == "")
                    .LongCountAsync(ct);
            }

            var trScoped = siteFilter is null
                ? traefikJoined
                : traefikJoined.Where(x => x.Site == siteFilter);

            var trSummary = await trScoped
                .GroupBy(_ => 1)
                .Select(g => new
                {
                    Total = g.LongCount(),
                    Errors5xx = g.LongCount(x => x.Status >= 500),
                    Errors4xx = g.LongCount(x => x.Status >= 400 && x.Status < 500),
                    AvgMs = g.Average(x => x.DurationMs),
                })
                .SingleOrDefaultAsync(ct);

            if (trSummary is not null)
            {
                traefikRequests = trSummary.Total;
                traefikErrors5xx = trSummary.Errors5xx;
                traefikErrors4xx = trSummary.Errors4xx;
                traefikAvgMs = Math.Round(trSummary.AvgMs, 1);
                traefikServices = await trScoped
                    .Where(x => x.Service != "")
                    .Select(x => x.Service)
                    .Distinct()
                    .CountAsync(ct);
            }

            if (siteFilter is not null)
            {
                traefikScope = traefikRequests == 0 && unassignedTraefikRequests > 0 ? "unavailable"
                    : unassignedTraefikRequests > 0 ? "site-partial"
                    : "site";
            }
        }

        if (firewallNodes.Count == 0)
        {
            var fwAssets = assetRows.Where(a => MatchesAny(a.Name, "fw", "firewall", "opnsense", "pfsense", "gateway", "router")
                || MatchesAny(a.Group, "firewall", "gateway", "network")).Take(3).ToList();
            foreach (var fa in fwAssets)
            {
                firewallNodes.Add(new
                {
                    id = "asset:" + fa.Id,
                    name = fa.Name,
                    kind = fa.Group ?? "Gateway Asset",
                    events = 0L,
                    passed = 0L,
                    allowed = 0L,
                    blocked = 0L,
                    otherAction = 0L,
                    scope = string.IsNullOrWhiteSpace(fa.Site) ? "deployment" : "site",
                    site = string.IsNullOrWhiteSpace(fa.Site) ? null : fa.Site,
                    status = fa.Status == "Problem" ? "Degraded" : fa.Status == "Healthy" ? "Healthy" : "Idle",
                });
            }
        }

        if (firewallNodes.Count == 0)
        {
            firewallNodes.Add(new
            {
                id = "fw:edge",
                name = siteFilter is not null && firewallScope == "unavailable" ? "Unassigned Edge FW" : "Edge Firewall",
                kind = siteFilter is not null && firewallScope == "unavailable" ? "Site scope unavailable" : "OPNsense / Gateway",
                events = fwTotal,
                passed = fwPassed,
                allowed = fwPassed,
                blocked = fwBlocked,
                otherAction = fwOtherAction,
                scope = firewallScope,
                site = siteFilter,
                status = fwTotal > 0 ? "Healthy" : "Idle",
            });
        }

        var containerRows = nocRows.Where(n => n.Domain == "container-item").ToList();
        var k3sAssets = assetRows.Where(a => MatchesAny(a.Name, "k3s", "k8s", "kube", "ingress") || MatchesAny(a.Group, "k3s", "k8s", "container")).ToList();
        var k3sCount = containerRows.Count + k3sAssets.Count;
        var k3sDegraded = containerRows.Count(c => c.Status is "Degraded" or "Failed" or "Critical" or "Down")
            + k3sAssets.Count(a => a.Status == "Problem");

        var npmMatches = nocRows.Where(n => MatchesAny(n.Title, "npm", "nginx") || MatchesAny(n.Reference, "npm", "nginx")).ToList();
        var npmServices = serviceRows.Where(s => MatchesAny(s.Name, "npm", "nginx")).ToList();
        var npmAssets = assetRows.Where(a => MatchesAny(a.Name, "npm", "nginx")).ToList();
        var npmCount = npmMatches.Count + npmServices.Count + npmAssets.Count;
        var npmDegraded = npmMatches.Count(x => x.Status is "Degraded" or "Failed" or "Offline") + npmAssets.Count(a => a.Status == "Problem");

        var dnsCount = nocRows.Count(n => n.Domain == "dns-probe");
        var dbCount = nocRows.Count(n => n.Domain == "external-db");
        var otherCount = serviceRows.Count + dnsCount + dbCount;
        var otherDegraded = nocRows.Count(n => (n.Domain == "dns-probe" || n.Domain == "external-db") && n.Status is "Degraded" or "Offline" or "Failed");

        // V0250/V0251 Unified Ingress nodes & per-node live traffic breakdown for Traefik, NPM, and K3s
        var ingressNodesList = await db.IngressNodes.AsNoTracking()
            .Where(n => (siteFilter == null || n.Site == siteFilter) && n.Provider != "netbird-router")
            .OrderBy(n => n.Provider).ThenBy(n => n.NodeName)
            .ToListAsync(ct);
        var traefikNodes = ingressNodesList.Where(n => n.Provider == "traefik").ToList();
        var npmNodes = ingressNodesList.Where(n => n.Provider == "npm").ToList();
        var k3sNodes = ingressNodesList.Where(n => n.Provider == "k3s").ToList();

        long npmRequests = 0, npmErrors5xx = 0, npmErrors4xx = 0;
        double? npmAvgMs = null;
        long k3sRequests = 0, k3sErrors5xx = 0, k3sErrors4xx = 0;
        double? k3sAvgMs = null;
        var perNodeTraffic = new Dictionary<string, (long Total, long Errors5xx, long Errors4xx, double AvgMs)>(StringComparer.OrdinalIgnoreCase);
        var inboundPublicIps = new List<object>();
        var wanGateways = new List<object>();
        var anyGatewayDown = false;
        var anyGatewayAlarm = false;

        if (operate)
        {
            var providerTraffic = await (
                from t in db.TrafficTraceEvents.AsNoTracking()
                join i in db.Integrations.AsNoTracking() on t.IntegrationId equals i.Id
                where t.ReceivedAt >= since && (siteFilter == null || i.Site == siteFilter)
                group t by new { t.Provider, t.NodeName } into g
                select new
                {
                    g.Key.Provider,
                    g.Key.NodeName,
                    Total = g.LongCount(),
                    Errors5xx = g.LongCount(x => x.Status >= 500),
                    Errors4xx = g.LongCount(x => x.Status >= 400 && x.Status < 500),
                    AvgMs = g.Average(x => x.DurationMs),
                }).ToListAsync(ct);

            foreach (var row in providerTraffic)
            {
                var p = string.IsNullOrWhiteSpace(row.Provider) ? "traefik" : row.Provider.Trim().ToLowerInvariant();
                if (!string.IsNullOrWhiteSpace(row.NodeName))
                    perNodeTraffic[$"{p}:{row.NodeName.Trim()}"] = (row.Total, row.Errors5xx, row.Errors4xx, Math.Round(row.AvgMs, 1));
            }

            var npmRows = providerTraffic.Where(x => x.Provider == "npm").ToList();
            if (npmRows.Count > 0)
            {
                npmRequests = npmRows.Sum(x => x.Total);
                npmErrors5xx = npmRows.Sum(x => x.Errors5xx);
                npmErrors4xx = npmRows.Sum(x => x.Errors4xx);
                npmAvgMs = Math.Round(npmRows.Sum(x => x.AvgMs * x.Total) / Math.Max(1, npmRequests), 1);
            }
            var k3sRows = providerTraffic.Where(x => x.Provider == "k3s").ToList();
            if (k3sRows.Count > 0)
            {
                k3sRequests = k3sRows.Sum(x => x.Total);
                k3sErrors5xx = k3sRows.Sum(x => x.Errors5xx);
                k3sErrors4xx = k3sRows.Sum(x => x.Errors4xx);
                k3sAvgMs = Math.Round(k3sRows.Sum(x => x.AvgMs * x.Total) / Math.Max(1, k3sRequests), 1);
            }

            // Inbound Public WAN IPs observed on OPNsense filterlog (non-RFC1918 destination IPs)
            var destCandidates = useRollup
                ? await db.Database.SqlQuery<WanDestAggRow>($"""
                    WITH combined AS (
                        SELECT "DestinationIp" AS ip, "TotalCount" AS total, "PassedCount" AS passed, "BlockedCount" AS blocked
                        FROM "FirewallDestHourly"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "DestinationIp" <> ''
                          AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                        UNION ALL
                        SELECT "DestinationIp" AS ip,
                               COUNT(*)::bigint AS total,
                               COUNT(*) FILTER (WHERE "Action" = 'Passed')::bigint AS passed,
                               COUNT(*) FILTER (WHERE "Action" = 'Blocked')::bigint AS blocked
                        FROM "FirewallEvents"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "DestinationIp" <> '' AND "ReceivedAt" >= {currentHour}
                        GROUP BY "DestinationIp"
                    )
                    SELECT ip AS "Ip", SUM(total)::bigint AS "Total", SUM(passed)::bigint AS "Passed", SUM(blocked)::bigint AS "Blocked"
                    FROM combined
                    GROUP BY ip
                    ORDER BY SUM(total) DESC
                    LIMIT 24
                    """).ToListAsync(ct)
                : (await db.FirewallEvents.AsNoTracking()
                    .Where(f => f.ReceivedAt >= since && f.Kind == "Firewall" && f.Direction == "in" && f.DestinationIp != "")
                    .GroupBy(f => f.DestinationIp)
                    .Select(g => new
                    {
                        Ip = g.Key,
                        Total = g.LongCount(),
                        Passed = g.LongCount(x => x.Action == "Passed"),
                        Blocked = g.LongCount(x => x.Action == "Blocked"),
                    })
                    .OrderByDescending(x => x.Total)
                    .Take(24)
                    .ToListAsync(ct))
                    .Select(x => new WanDestAggRow(x.Ip, x.Total, x.Passed, x.Blocked))
                    .ToList();

            foreach (var d in destCandidates)
            {
                if (!IPAddress.TryParse(d.Ip, out var parsed) || IngressAgentRunner.IsPrivateOrLoopback(parsed)) continue;
                var ipStr = parsed.ToString();
                inboundPublicIps.Add(new { ip = ipStr, country = TrafficEvidence.ResolveCountry(geo, ipStr), events = d.Total, passed = d.Passed, blocked = d.Blocked });
                if (inboundPublicIps.Count >= 6) break;
            }

            // Live WAN Gateway health from OPNsense dpinger syslog
            var gwEvents = await db.FirewallEvents.AsNoTracking()
                .Where(f => f.ReceivedAt >= since && f.Kind == "Gateway")
                .OrderByDescending(f => f.ReceivedAt)
                .Take(100)
                .ToListAsync(ct);
            foreach (var g in gwEvents.GroupBy(x => string.IsNullOrWhiteSpace(x.Interface) ? "WAN" : x.Interface))
            {
                var latest = g.First();
                var st = latest.Action == "GatewayDown" ? "Degraded"
                    : latest.Action == "GatewayAlarm" ? "Warning"
                    : "Healthy";
                if (st == "Degraded") anyGatewayDown = true;
                else if (st == "Warning") anyGatewayAlarm = true;
                wanGateways.Add(new
                {
                    name = g.Key,
                    targetIp = latest.DestinationIp,
                    status = st,
                    action = latest.Action,
                    lastSeenAt = latest.ReceivedAt,
                    detail = latest.Signature,
                });
            }
        }

        static string SmartHealthStatus(bool offline, long reqs, long err5xx, long configErrs, int objects)
        {
            if (offline) return "Degraded";
            if (reqs >= 50 && (double)err5xx / reqs >= 0.05) return "Degraded";
            if ((reqs >= 20 && (double)err5xx / reqs >= 0.01) || configErrs > 0) return "Warning";
            if (reqs > 0 || objects > 0) return "Healthy";
            return "Idle";
        }

        var traefikRouteTotal = traefikNodes.Sum(n => n.RouteCount);
        var traefikNodeErrors = traefikNodes.Sum(n => n.ErrorCount);
        var npmRouteTotal = npmNodes.Sum(n => n.RouteCount);
        var npmNodeErrors = npmNodes.Sum(n => n.ErrorCount);
        var k3sRouteTotal = k3sNodes.Sum(n => n.RouteCount);
        var k3sNodeErrors = k3sNodes.Sum(n => n.ErrorCount);

        var traefikAllOffline = traefikNodes.Count > 0 && traefikNodes.All(n => now - n.LastHeartbeatAt > TimeSpan.FromMinutes(3));
        var npmAllOffline = npmNodes.Count > 0 && npmNodes.All(n => now - n.LastHeartbeatAt > TimeSpan.FromMinutes(3));
        var k3sAllOffline = k3sNodes.Count > 0 && k3sNodes.All(n => now - n.LastHeartbeatAt > TimeSpan.FromMinutes(3));

        var traefikStatus = SmartHealthStatus(traefikAllOffline, traefikRequests, traefikErrors5xx, traefikNodeErrors, Math.Max(traefikServices, traefikRouteTotal));
        var npmStatus = SmartHealthStatus(npmAllOffline, npmRequests, npmErrors5xx, npmDegraded + npmNodeErrors, Math.Max(npmCount, npmRouteTotal));
        var k3sStatus = SmartHealthStatus(k3sAllOffline, k3sRequests, k3sErrors5xx, k3sDegraded + k3sNodeErrors, Math.Max(k3sCount, k3sRouteTotal));
        var haproxyStatus = SmartHealthStatus(false, haproxyRequests, haproxyErrors5xx, 0, hpBindingsCount);

        var liveNodes = ingressNodesList.Select(n =>
        {
            perNodeTraffic.TryGetValue($"{n.Provider}:{n.NodeName}", out var tr);
            var offline = now - n.LastHeartbeatAt > TimeSpan.FromMinutes(3);
            var st = SmartHealthStatus(offline, tr.Total, tr.Errors5xx, n.ErrorCount, n.RouteCount);
            return new
            {
                id = n.Id,
                nodeName = n.NodeName,
                provider = n.Provider,
                site = n.Site,
                clusterGroup = n.ClusterGroup,
                version = n.Version,
                agentVersion = n.AgentVersion,
                offline,
                status = st,
                routes = n.RouteCount,
                files = n.FileCount,
                configErrors = n.ErrorCount,
                events = tr.Total,
                errors = tr.Errors5xx,
                warnings = tr.Errors4xx,
                avgLatencyMs = tr.Total > 0 ? (double?)tr.AvgMs : null,
                lastHeartbeatAt = n.LastHeartbeatAt,
            };
        }).ToArray();

        var sources = new object[]
        {
            new
            {
                id = "traefik",
                label = "Traefik",
                subtitle = traefikNodes.Count > 0
                    ? $"{traefikNodes.Count} node{(traefikNodes.Count > 1 ? "s" : "")} · {traefikRouteTotal} routes"
                    : traefikServices > 0 ? $"{traefikServices} routed service{(traefikServices > 1 ? "s" : "")}" : "Edge Reverse Proxy",
                metricKind = "observations",
                scope = traefikScope,
                events = traefikRequests,
                errors = traefikErrors5xx + traefikNodeErrors,
                warnings = traefikErrors4xx,
                avgLatencyMs = traefikAvgMs,
                objects = Math.Max(traefikServices, traefikRouteTotal),
                status = traefikStatus,
                connected = traefikNodes.Count > 0 || traefikRequests > 0,
                targetView = operate ? "ingress-fleet" : "noc-containers",
                targetSection = operate ? "traefik" : "ingress",
            },
            new
            {
                id = "npm",
                label = "NPM",
                subtitle = npmNodes.Count > 0 ? $"{npmNodes.Count} node · {npmRouteTotal} proxy hosts" : "Nginx Proxy Manager",
                metricKind = npmRequests > 0 ? "observations" : "inventory",
                scope = siteFilter is null ? "deployment" : "site",
                events = npmRequests,
                errors = npmErrors5xx + npmDegraded + npmNodeErrors,
                warnings = npmErrors4xx,
                avgLatencyMs = npmAvgMs,
                objects = Math.Max(npmCount, npmRouteTotal),
                status = npmStatus,
                connected = npmNodes.Count > 0 || npmRequests > 0 || npmCount > 0,
                targetView = operate ? "ingress-fleet" : "operations",
                targetSection = operate ? "npm" : "Service health",
            },
            new
            {
                id = "k3s",
                label = "K3s Ingress Cluster",
                subtitle = k3sNodes.Count > 0
                    ? $"{k3sNodes.Count} cluster{(k3sNodes.Count > 1 ? "s" : "")} · {k3sRouteTotal} ingresses"
                    : k3sCount > 0 ? $"{k3sCount} cluster object{(k3sCount > 1 ? "s" : "")}" : "Kubernetes Ingress",
                metricKind = k3sRequests > 0 ? "observations" : "inventory",
                scope = siteFilter is null ? "deployment" : "site",
                events = k3sRequests,
                errors = k3sErrors5xx + k3sDegraded + k3sNodeErrors,
                warnings = k3sErrors4xx,
                avgLatencyMs = k3sAvgMs,
                objects = Math.Max(k3sCount, k3sRouteTotal),
                status = k3sStatus,
                connected = k3sNodes.Count > 0 || k3sRequests > 0 || k3sCount > 0,
                targetView = operate ? "ingress-fleet" : "noc-containers",
                targetSection = operate ? "k3s" : "ingress",
            },
            new
            {
                id = "haproxy",
                label = "HAProxy / LB",
                subtitle = hpBindingsCount > 0 ? $"{hpBindingsCount} backend binding{(hpBindingsCount > 1 ? "s" : "")}" : "Load Balancers",
                metricKind = "observations",
                scope = haproxyScope,
                events = haproxyRequests,
                errors = haproxyErrors5xx,
                warnings = haproxyWarnings4xx,
                ok = haproxyOk,
                avgLatencyMs = haproxyAvgMs,
                objects = hpBindingsCount,
                status = haproxyStatus,
                connected = haproxyRequests > 0 || hpBindingsCount > 0 || traefikNodes.Count > 0,
                targetView = operate ? "firewall" : "service-dependency-map",
                targetSection = operate ? "HAProxy" : "",
            },
            new
            {
                id = "other",
                label = "Other Sources",
                subtitle = $"{serviceRows.Count} services · {dnsCount} DNS · {dbCount} DB",
                metricKind = "inventory",
                scope = siteFilter is null ? "deployment" : "site",
                events = 0L,
                errors = (long)otherDegraded,
                warnings = 0L,
                avgLatencyMs = (double?)null,
                objects = otherCount,
                status = otherDegraded > 0 ? "Warning" : otherCount > 0 ? "Healthy" : "Idle",
                connected = otherCount > 0,
                targetView = "service-dependency-map",
                targetSection = "",
            },
        };

        var proxyObservations = haproxyRequests + traefikRequests + npmRequests + k3sRequests;
        var internetStatus = anyGatewayDown || traefikStatus == "Degraded" || haproxyStatus == "Degraded" || npmStatus == "Degraded" || k3sStatus == "Degraded"
            ? "Degraded"
            : anyGatewayAlarm || activeAlerts > 0 ? "Warning"
            : fwTotal > 0 || proxyObservations > 0 || assetRows.Count > 0 ? "Healthy"
            : "Idle";

        var unassignedTotal = unassignedFwTotal + unassignedHaproxyRequests + unassignedTraefikRequests;
        var overallSiteScope = siteFilter is null
            ? "deployment"
            : unassignedTotal > 0 && fwTotal == 0 && proxyObservations == 0
                ? "unavailable"
                : unassignedTotal > 0
                    ? "site-partial"
                    : "site";

        object payload = new
        {
            hours = windowHours,
            site = siteFilter,
            sites,
            generatedAt = now,
            coverage = new
            {
                mode = "full-window-aggregate",
                hopSemantics = "per-hop-observations",
                windowHours,
                siteScope = overallSiteScope,
                firewallScope,
                haproxyScope,
                traefikScope,
                unassignedFirewallObservations = unassignedFwTotal,
                unassignedHaproxyObservations = unassignedHaproxyRequests,
                unassignedTraefikObservations = unassignedTraefikRequests,
            },
            internet = new
            {
                totalEvents = fwTotal,
                passedEvents = fwPassed,
                allowedEvents = fwPassed,
                blockedEvents = fwBlocked,
                otherActionEvents = fwOtherAction,
                proxyObservations,
                activeAlerts,
                status = internetStatus,
                inboundPublicIps,
                wanGateways,
            },
            firewalls = firewallNodes,
            sources,
            nodes = liveNodes,
            totals = new
            {
                assets = assetRows.Count,
                healthyAssets = assetRows.Count(a => a.Status == "Healthy"),
                problemAssets = assetRows.Count(a => a.Status == "Problem"),
                services = serviceRows.Count,
            },
        };
        return (payload, fwTotal + proxyObservations);
    }
}
