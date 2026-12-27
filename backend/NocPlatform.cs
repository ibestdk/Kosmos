using System.Diagnostics;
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
        var firewallEvents = await db.FirewallEvents.AsNoTracking().CountAsync(ct);
        var trafficTraces = await db.TrafficTraceEvents.AsNoTracking().CountAsync(ct);
        var applicationTraces = await db.ApplicationTraceEvents.AsNoTracking().CountAsync(ct);
        var nocRecords = await db.NocRecords.AsNoTracking().CountAsync(ct);
        var lastRestore = await Operations.LastRestore(db, ct);

        return Results.Ok(new
        {
            status = canConnect ? "Healthy" : "Unavailable",
            engine = "PostgreSQL",
            pingMs = Math.Round(sw.Elapsed.TotalMilliseconds, 2),
            checkedAt = DateTimeOffset.UtcNow,
            lastRestore,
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

    private static string? ExtractHostname(NocRecord record)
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

    private static bool IsValidHostname(string host)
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

        var collectorName = input.Collector.Trim().ToLowerInvariant();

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
}
