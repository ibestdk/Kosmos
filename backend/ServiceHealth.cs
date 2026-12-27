using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public static partial class Operations
{
    internal const string MonitorLock = "SELECT pg_advisory_xact_lock(712904023)";
    private const string RestoreDrillEntity = "RestoreDrill";
    private const string RestoreVerifiedAction = "Restore verified";
    public sealed record ServiceInput(string Name, string Site, decimal Target, Guid[] AssetIds);
    public sealed record RestoreInput(string Reference);

    private static void MapServiceHealth(RouteGroupBuilder api)
    {
        ServiceImpact.Map(api);
        api.MapGet("/operations/services", GetServices);
        api.MapPost("/operations/services", CreateService).RequireAuthorization("Admin");
        api.MapPut("/operations/services/{id:guid}", SaveService).RequireAuthorization("Admin");
        api.MapDelete("/operations/services/{id:guid}", DeleteService).RequireAuthorization("Admin");
        api.MapGet("/operations/health", GetPipelineHealth).RequireAuthorization("Operate");
        api.MapGet("/operations/restore-drills", GetRestoreDrills).RequireAuthorization("Operate");
        api.MapPost("/operations/restore-drills", RecordRestore).RequireAuthorization("Admin");
    }

    internal static DateTimeOffset Minute(DateTimeOffset now) => now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMinute));

    internal static async Task<object> AffectedServices(Store db, Guid[] assetIds, Guid incidentId, CancellationToken ct) =>
        await db.MonitoredServices.Where(x => db.ServiceDependencies.Any(y => y.ServiceId == x.Id && assetIds.Contains(y.AssetId)) ||
                db.IncidentEvidence.Any(e => e.IncidentId == incidentId && e.ServiceId == x.Id))
            .OrderBy(x => x.Name).Select(x => new { x.Id, x.Name, x.Site }).ToListAsync(ct);

    internal sealed record ServiceSummary(Guid Id, string Name, string Site, string? Owner, decimal Target, DateTimeOffset CreatedAt,
        string Status, decimal? Availability, int Observed, int Expected, decimal? BurnHour, decimal? BurnSixHours, bool AtRisk, bool TargetMissed);

    internal static async Task<List<ServiceSummary>> ServiceSummaries(Store db, DateTimeOffset now, CancellationToken ct)
    {
        var minute = Minute(now);
        var since = minute.AddDays(-30).AddMinutes(1);
        var hour = minute.AddMinutes(-59);
        var sixHours = minute.AddMinutes(-359);
        var services = await db.MonitoredServices.AsNoTracking().OrderBy(x => x.Name).ToListAsync(ct);
        var metrics = await db.ServiceMinutes.Where(x => x.At >= since && x.At <= minute).GroupBy(x => x.ServiceId)
            .Select(g => new
            {
                Id = g.Key, Seen = g.Count(x => x.Status != "Unknown"), Bad = g.Count(x => x.Status == "Problem"),
                SeenHour = g.Count(x => x.At >= hour && x.Status != "Unknown"), BadHour = g.Count(x => x.At >= hour && x.Status == "Problem"),
                SeenSix = g.Count(x => x.At >= sixHours && x.Status != "Unknown"), BadSix = g.Count(x => x.At >= sixHours && x.Status == "Problem"),
                Current = g.OrderByDescending(x => x.At).Select(x => new { x.At, x.Status }).First()
            }).ToDictionaryAsync(x => x.Id, ct);
        return services.Select(service =>
        {
            var sample = metrics.GetValueOrDefault(service.Id);
            var expected = (int)Math.Max(0, (minute - (Minute(service.CreatedAt) > since ? Minute(service.CreatedAt) : since)).TotalMinutes + 1);
            var budget = (100m - service.Target) / 100m;
            decimal? availability = sample is { Seen: > 0 } ? 100m - 100m * sample.Bad / sample.Seen : null;
            decimal? burnHour = sample is { SeenHour: >= 48 } ? (decimal)sample.BadHour / sample.SeenHour / budget : null;
            decimal? burnSix = sample is { SeenSix: >= 288 } ? (decimal)sample.BadSix / sample.SeenSix / budget : null;
            return new ServiceSummary(service.Id, service.Name, service.Site, service.Owner, service.Target, service.CreatedAt,
                sample is not null && sample.Current.At >= minute.AddMinutes(-1) ? sample.Current.Status : "Unknown",
                availability, sample?.Seen ?? 0, expected, burnHour, burnSix, burnHour >= 6 && burnSix >= 6,
                expected >= 60 && (sample?.Seen ?? 0) >= expected * .8 && availability < service.Target);
        }).ToList();
    }

    private static async Task<IResult> GetServices(Store db, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var services = await ServiceSummaries(db, now, ct);
        var cutoff = now.AddMinutes(-(double)await Number(db, "StaleMinutes", 15, ct));
        var dependencies = await db.ServiceDependencies.Join(db.Assets, x => x.AssetId, x => x.Id,
            (x, asset) => new { x.ServiceId, asset.Id, asset.Name, asset.StatusAt,
                Status = asset.StatusAt == null || asset.StatusAt > now ? "Unknown" : asset.StatusAt < cutoff ? "Stale" : asset.Status })
            .OrderBy(x => x.Name).ToListAsync(ct);
        var byService = dependencies.ToLookup(x => x.ServiceId);
        return Results.Ok(services.Select(service => new { service, dependencies = byService[service.Id] }));
    }

    private static Task<IResult> CreateService(ServiceInput input, Store db, HttpContext c, CancellationToken ct) =>
        SaveService(Guid.Empty, input, db, c, ct);

    private static async Task<IResult> SaveService(Guid id, ServiceInput input, Store db, HttpContext c, CancellationToken ct)
    {
        var name = SafeData.Text(input.Name?.Trim());
        if (!Ingestion.Required(name, 120) || !Ingestion.Required(input.Site, 120) || input.Target is < 90 or > 99.999m ||
            input.AssetIds is not { Length: >= 1 and <= 50 }) return Results.BadRequest();

        var dependencies = input.AssetIds.Distinct().ToArray();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // Coordinate with identity merges before validating and installing dependency links.
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904012)", ct);
        await db.Database.ExecuteSqlRawAsync(MonitorLock, ct);
        if (await db.Assets.CountAsync(x => dependencies.Contains(x.Id) && x.Site == input.Site && !x.Demo, ct) != dependencies.Length)
            return Results.BadRequest(new { error = "Choose real assets from the specified site." });

        var service = id == Guid.Empty ? null : await db.MonitoredServices.FindAsync([id], ct);
        if (id != Guid.Empty && service is null) return Results.NotFound();
        if (await db.MonitoredServices.AnyAsync(x => x.Site == input.Site && x.Name == name && x.Id != id, ct))
            return Results.Conflict(new { error = "A service with that name already exists at this site." });
        if (service is null && await db.MonitoredServices.CountAsync(ct) >= 100)
            return Results.Conflict(new { error = "This deployment supports up to 100 monitored services." });
        var create = service is null;
        service ??= new MonitoredService { Id = Guid.NewGuid(), CreatedAt = DateTimeOffset.UtcNow };
        var previous = await db.ServiceDependencies.Where(x => x.ServiceId == service.Id).Select(x => x.AssetId).ToListAsync(ct);
        if (!previous.ToHashSet().SetEquals(dependencies))
        {
            await db.ServiceDependencies.Where(x => x.ServiceId == service.Id).ExecuteDeleteAsync(ct);
            await db.ServiceMinutes.Where(x => x.ServiceId == service.Id).ExecuteDeleteAsync(ct);
            db.ServiceDependencies.AddRange(dependencies.Select(asset => new ServiceDependency { ServiceId = service.Id, AssetId = asset }));
            service.CreatedAt = DateTimeOffset.UtcNow;
        }
        service.Name = name!;
        service.Site = input.Site;
        service.Target = input.Target;
        if (create) db.MonitoredServices.Add(service);
        Record(db, c, "Service", service.Id, create ? "Created" : "Updated", service.Name);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Ok(service);
    }

    private static async Task<IResult> DeleteService(Guid id, Store db, HttpContext c, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(MonitorLock, ct);
        if (await db.MonitoredServices.Where(x => x.Id == id).ExecuteDeleteAsync(ct) == 0) return Results.NotFound();
        Record(db, c, "Service", id, "Removed", null);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> GetRestoreDrills(Store db, CancellationToken ct) =>
        Results.Ok(await RestoreDrillRecords(db).AsNoTracking()
            .OrderByDescending(x => x.At).ThenByDescending(x => x.Id).Take(50)
            .Select(x => new { x.Id, VerifiedAt = x.At, Outcome = x.Action, Notes = x.Detail, x.Actor })
            .ToListAsync(ct));

    private static IQueryable<Activity> RestoreDrillRecords(Store db) =>
        db.Activities.Where(x => x.Entity == RestoreDrillEntity && x.Action == RestoreVerifiedAction);

    private static async Task<IResult> RecordRestore(RestoreInput input, HttpContext c, Store db, CancellationToken ct)
    {
        if (!Ingestion.Required(input.Reference, 500)) return Results.BadRequest();
        Record(db, c, RestoreDrillEntity, "database", RestoreVerifiedAction, SafeData.Text(input.Reference));
        await db.SaveChangesAsync(ct);
        return Results.NoContent();
    }

    internal static async Task<DateTimeOffset?> LastRestore(Store db, CancellationToken ct) =>
        await RestoreDrillRecords(db).MaxAsync(x => (DateTimeOffset?)x.At, ct);

    internal static async Task<List<PipelineIssue>> PipelineIssues(Store db, IConfiguration config, DateTimeOffset now, CancellationToken ct)
    {
        var staleMinutes = Math.Clamp(config.GetValue("OPERATIONS_INGEST_STALE_MINUTES", 30), 1, 10080);
        var staleAt = now.AddMinutes(-staleMinutes);
        var integrations = await db.Integrations.Where(x => !x.Demo && x.KeyHash != null &&
            (x.LastReceived == null || x.LastReceived < staleAt)).OrderBy(x => x.Name).Take(100).ToListAsync(ct);
        var issues = integrations.Select(x => new PipelineIssue($"ingest:{x.Id}", "Source silent",
            $"{x.Name} ({x.Site}) has no recent deliveries. Check its heartbeat and forwarding.", x.LastReceived)).ToList();
        var jobs = db.Deliveries.Where(x => x.State == "Failed" ||
            (x.State == "Queued" && x.ReceivedAt < now.AddMinutes(-5))).Join(db.Integrations.Where(x => !x.Demo),
            x => x.IntegrationId, x => x.Id, (x, _) => x);
        var count = await jobs.CountAsync(ct);
        if (count > 0) issues.Add(new("ingest:queue", "Delivery backlog", $"{count} deliveries are failed or have waited more than five minutes.",
            await jobs.MinAsync(x => (DateTimeOffset?)x.ReceivedAt, ct)));
        if (OperationsForwarding.Enabled(config, "OPERATIONS_AUDIT"))
        {
            var oldest = await db.Activities.Where(x => !db.AuditReceipts.Any(y => y.ActivityId == x.Id)).MinAsync(x => (DateTimeOffset?)x.At, ct);
            if (oldest < now.AddMinutes(-10))
                issues.Add(new("audit:lag", "Audit forwarding lag", "Audit records are pending in the configured collector pipeline.", oldest));
        }
        if (OperationsForwarding.Enabled(config, "OPERATIONS_NOTIFY"))
        {
            var oldest = await db.OperationsNotices.Where(x => x.ForwardedAt == null).MinAsync(x => (DateTimeOffset?)x.At, ct);
            if (oldest < now.AddMinutes(-10))
                issues.Add(new("notify:lag", "Notification forwarding lag", "Check delivery to the configured notification endpoint.", oldest));
        }
        var restore = await LastRestore(db, ct);
        var interval = Math.Clamp(config.GetValue("OPERATIONS_RESTORE_INTERVAL_DAYS", 90), 1, 365);
        if (restore is null || restore < now.AddDays(-interval))
            issues.Add(new("backup:drill", "Restore drill due", "Run a restore into an isolated database and record the evidence reference.", restore));
        return issues;
    }

    internal sealed record PipelineIssue(string Key, string Kind, string Message, DateTimeOffset? Since);

    private static async Task<IResult> GetPipelineHealth(Store db, IConfiguration config, OpenRouterSettings ai, CancellationToken ct) =>
        Results.Ok(new
        {
            issues = await PipelineIssues(db, config, DateTimeOffset.UtcNow, ct),
            lastRestore = await LastRestore(db, ct),
            auditForwarding = OperationsForwarding.Enabled(config, "OPERATIONS_AUDIT"),
            notificationForwarding = OperationsForwarding.Enabled(config, "OPERATIONS_NOTIFY"),
            autoTriage = (await ai.Resolve(db, ct)).AutoTriage
        });
}
