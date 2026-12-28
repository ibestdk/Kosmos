using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public static partial class Operations
{
    private static readonly string[] TeamStates = ["New", "Acknowledged", "In Progress", "Resolved", "Suppressed"];
    private static readonly string[] IncidentStates = ["Open", "In Progress", "Resolved", "Closed"];
    private sealed record AlertHour(DateTimeOffset Bucket, int Count);
    public sealed record AlertEdit(Guid[] Ids, string? Status, string? Owner, bool ClearOwner, string? Comment);
    public sealed record IncidentInput(string Title, string? Description, int Priority, Guid[] AlertIds, string? Owner);
    public sealed record IncidentEdit(string? Status, string? Resolution, string? Owner, bool ClearOwner, string? Comment, Guid[]? AlertIds);

    public static void Map(WebApplication app)
    {
        var api = app.MapGroup("/api/v1").RequireAuthorization();
        MapDesk(api);
        api.MapGet("/overview", Overview);
        Dashboard.Map(api);
        IpInvestigation.Map(api);
        ThreatIntelligence.Map(api);
        api.MapGet("/alerts", Alerts);
        api.MapGet("/alerts/{id:guid}", AlertDetail);
        api.MapPost("/alerts/edit", EditAlerts).RequireAuthorization("Operate");
        api.MapGet("/assets", Assets);
        api.MapGet("/assets/{id:guid}", AssetDetail);
        NetworkTelemetry.Map(api);
        NocPlatform.Map(api);
        api.MapPost("/identities/{id:guid}/link", LinkIdentity).RequireAuthorization("Admin");
        api.MapGet("/incidents", Incidents);
        api.MapGet("/incidents/metrics", IncidentMetrics);
        api.MapPost("/incidents", CreateIncident).RequireAuthorization("Operate");
        api.MapGet("/incidents/{id:guid}", IncidentDetail);
        api.MapPost("/incidents/{id:guid}", EditIncident).RequireAuthorization("Operate");
        MapAdmin(api.MapGroup("").RequireAuthorization("Admin"));
    }

    private static async Task<IResult> Overview(Store db, CancellationToken ct, int? hours)
    {
        var now = DateTimeOffset.UtcNow;
        var length = Math.Clamp(hours ?? 24, 1, 168);
        var start = now.AddHours(-length);
        var freshness = now.AddMinutes(-(double)await Number(db, "StaleMinutes", 15, ct));
        var active = db.Alerts.Where(x => x.SourceStatus == "Active");
        var severity = await active.GroupBy(x => x.Severity).Select(g => new { severity = g.Key, count = g.Count() }).ToListAsync(ct);
        var states = await db.Assets.GroupBy(x => x.StatusAt == null || x.Status == "Unknown" ? "Unknown" :
            x.StatusAt < freshness ? "Stale" : x.Status).Select(g => new { status = g.Key, count = g.Count() }).ToListAsync(ct);
        var healthy = states.SingleOrDefault(x => x.status == "Healthy")?.count ?? 0;
        var fresh = healthy + (states.SingleOrDefault(x => x.status == "Problem")?.count ?? 0);
        var hourly = await db.Database.SqlQuery<AlertHour>($"""
            SELECT date_trunc('hour', "OccurredAt", 'UTC') AS "Bucket", COUNT(*)::integer AS "Count"
            FROM "Deliveries"
            WHERE "OccurredAt" >= {start} AND "OccurredAt" <= {now} AND "AlertId" IS NOT NULL AND "EventType" <> 'recovery'
            GROUP BY 1
            """).ToListAsync(ct);
        var trend = hourly.Select(x => new { date = x.Bucket.UtcDateTime.Date, hour = x.Bucket.Hour, count = x.Count });
        var top = await active.Join(db.Assets, a => a.AssetId, a => a.Id, (a, asset) => new { a.AssetId, asset.Name })
            .GroupBy(x => new { x.AssetId, x.Name }).Select(g => new { id = g.Key.AssetId, name = g.Key.Name, count = g.Count() })
            .OrderByDescending(x => x.count).Take(6).ToListAsync(ct);
        var day = new DateTimeOffset(now.UtcDateTime.Date, TimeSpan.Zero);
        var usage = db.Usage.Where(x => x.At >= day);
        var spent = await usage.SumAsync(x => x.Cost, ct);
        return Results.Ok(new
        {
            now, freshness, hours = length, active = severity.Sum(x => x.count), severity, states, assets = states.Sum(x => x.count),
            availability = fresh == 0 ? (double?)null : 100.0 * healthy / fresh,
            security = await db.Alerts.CountAsync(x => x.Source == "wazuh" && x.LastSeen >= start, ct),
            openIncidents = await db.Incidents.CountAsync(x => x.ClosedAt == null, ct),
            latestReceived = await db.Integrations.MaxAsync(x => x.LastReceived, ct),
            demo = await db.Integrations.AnyAsync(x => x.Demo, ct),
            trend, top,
            recentIncidents = await db.Incidents.OrderByDescending(x => x.OpenedAt).Take(6).ToListAsync(ct),
            integrations = await db.Integrations.Select(x => new { x.Id, x.Name, x.Source, x.LastReceived, x.LastProcessed, x.Demo }).ToListAsync(ct),
            ai = new { calls = await usage.CountAsync(ct), cost = await usage.AnyAsync(x => x.Cost == null, ct) ? (decimal?)null : spent ?? 0m }
        });
    }

    private static async Task<IResult> Alerts(Store db, CancellationToken ct, int? page, string? q, string? source,
        string? site, int? severity, string? status, string? team, string? agent, string? rule, int? hours, string? sort, Guid? asset,
        string? environment, string? group, string? tag)
    {
        var rows = db.Alerts.AsNoTracking();
        if (q is { Length: > 0 and <= 200 }) rows = rows.Where(x => EF.Functions.ILike(x.Title, Pattern(q)) ||
            EF.Functions.ILike(x.Description ?? "", Pattern(q)) || EF.Functions.ILike(x.Agent ?? "", Pattern(q)));
        if (source is not null) rows = rows.Where(x => x.Source == source);
        if (site is not null) rows = rows.Where(x => x.Site == site);
        if (severity is not null) rows = rows.Where(x => x.Severity == severity);
        if (status is not null) rows = rows.Where(x => x.SourceStatus == status);
        if (team is not null) rows = rows.Where(x => x.TeamStatus == team);
        if (agent is not null) rows = rows.Where(x => x.Agent == agent);
        if (rule is not null) rows = rows.Where(x => x.RuleId == rule);
        if (asset is not null) rows = rows.Where(x => x.AssetId == asset);
        if (environment is not null) rows = rows.Where(x => db.Assets.Any(a => a.Id == x.AssetId && a.Environment == environment));
        if (group is not null) rows = rows.Where(x => db.Assets.Any(a => a.Id == x.AssetId && a.Group == group));
        if (tag is not null) rows = rows.Where(x => db.Assets.Any(a => a.Id == x.AssetId && a.Tags.Contains(tag)));
        if (hours is > 0) { var start = DateTimeOffset.UtcNow.AddHours(-Math.Min(hours.Value, 8760)); rows = rows.Where(x => x.LastSeen >= start); }
        var order = sort switch
        {
            "oldest" => rows.OrderBy(x => x.LastSeen),
            "severity" => rows.OrderByDescending(x => x.Severity).ThenByDescending(x => x.LastSeen),
            _ => rows.OrderByDescending(x => x.LastSeen)
        };
        return await Page(order.ThenBy(x => x.Id), page, ct);
    }

    private static async Task<IResult> AlertDetail(Guid id, Store db, CancellationToken ct)
    {
        var alert = await db.Alerts.FindAsync([id], ct);
        if (alert is null) return Results.NotFound();
        var deliveries = await db.Deliveries.Where(x => x.AlertId == id).OrderByDescending(x => x.OccurredAt)
            .Take(20).Select(x => new { x.Id, x.OccurredAt, x.ReceivedAt, x.EventType, x.Payload }).ToListAsync(ct);
        return Results.Ok(new
        {
            alert,
            asset = await db.Assets.FindAsync([alert.AssetId], ct),
            activity = await Timeline(db, "Alert", id, ct),
            incidents = await db.IncidentAlerts.Where(x => x.AlertId == id).Join(db.Incidents, x => x.IncidentId, x => x.Id,
                (_, x) => new { x.Id, x.Title, x.Status }).ToListAsync(ct),
            deliveries = deliveries.Select(x => new { x.Id, x.OccurredAt, x.ReceivedAt, x.EventType,
                rawPayload = JsonSerializer.Deserialize<Ingestion.Event>(x.Payload, Ingestion.Json)?.RawPayload })
        });
    }

    private static async Task<IResult> EditAlerts(AlertEdit input, Store db, HttpContext c, UserManager<IdentityUser> users, CancellationToken ct)
    {
        if (input.Ids is not { Length: > 0 and <= 100 } || input.Status is { } status && !TeamStates.Contains(status) ||
            input.Comment?.Length > 4000 || !await ValidOwner(input.Owner, users)) return Results.BadRequest();
        var ids = input.Ids.Distinct().ToArray();
        var rows = await db.Alerts.Where(x => ids.Contains(x.Id)).ToListAsync(ct);
        if (rows.Count != ids.Length) return Results.NotFound();
        foreach (var alert in rows)
        {
            if (input.Status is not null && input.Status != alert.TeamStatus)
            {
                Record(db, c, "Alert", alert.Id, "Status changed", $"{alert.TeamStatus} → {input.Status}");
                alert.TeamStatus = input.Status;
            }
            if ((input.Owner is not null || input.ClearOwner) && input.Owner != alert.Owner)
            {
                Record(db, c, "Alert", alert.Id, "Owner changed", $"{alert.Owner ?? "Unassigned"} → {input.Owner ?? "Unassigned"}");
                alert.Owner = input.Owner;
            }
            if (!string.IsNullOrWhiteSpace(input.Comment)) Record(db, c, "Alert", alert.Id, "Comment", SafeData.Text(input.Comment));
        }
        await db.SaveChangesAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> Assets(Store db, CancellationToken ct, int? page, string? q, string? site, string? environment,
        string? group, string? tag, int? severity)
    {
        var rows = db.Assets.AsNoTracking();
        if (q is { Length: > 0 and <= 200 }) rows = rows.Where(x => EF.Functions.ILike(x.Name, Pattern(q)));
        if (site is not null) rows = rows.Where(x => x.Site == site);
        if (environment is not null) rows = rows.Where(x => x.Environment == environment);
        if (group is not null) rows = rows.Where(x => x.Group == group);
        if (tag is not null) rows = rows.Where(x => x.Tags.Contains(tag));
        if (severity is not null) rows = rows.Where(x => db.Alerts.Any(a => a.AssetId == x.Id && a.SourceStatus == "Active" && a.Severity == severity));
        var freshness = DateTimeOffset.UtcNow.AddMinutes(-(double)await Number(db, "StaleMinutes", 15, ct));
        return await Page(rows.OrderByDescending(x => x.LastSeen).ThenBy(x => x.Id).Select(x => new
        {
            x.Id, x.Name, x.Site, x.Environment, x.Group, x.Tags, x.Demo, x.LastSeen, x.StatusAt,
            status = x.StatusAt == null || x.Status == "Unknown" ? "Unknown" : x.StatusAt < freshness ? "Stale" : x.Status,
            metrics = db.Metrics.Where(m => m.AssetId == x.Id).OrderByDescending(m => m.OccurredAt).FirstOrDefault()
        }), page, ct);
    }

    private static async Task<IResult> AssetDetail(Guid id, Store db, CancellationToken ct)
    {
        var asset = await db.Assets.FindAsync([id], ct);
        if (asset is null) return Results.NotFound();
        var freshness = DateTimeOffset.UtcNow.AddMinutes(-(double)await Number(db, "StaleMinutes", 15, ct));
        var status = asset.StatusAt is null || asset.Status == "Unknown" ? "Unknown" : asset.StatusAt < freshness ? "Stale" : asset.Status;
        return Results.Ok(new
        {
            asset, status,
            identities = await db.Identities.Where(x => x.AssetId == id).OrderBy(x => x.Source).ToListAsync(ct),
            metrics = await db.Metrics.Where(x => x.AssetId == id).OrderByDescending(x => x.OccurredAt).Take(100).ToListAsync(ct),
            alerts = await db.Alerts.Where(x => x.AssetId == id).OrderByDescending(x => x.LastSeen).Take(30).ToListAsync(ct),
            incidents = await db.IncidentAlerts.Where(x => db.Alerts.Any(a => a.Id == x.AlertId && a.AssetId == id))
                .Select(x => x.IncidentId).Distinct().Join(db.Incidents, x => x, x => x.Id, (_, x) => x)
                .OrderByDescending(x => x.OpenedAt).Take(30).ToListAsync(ct)
        });
    }

    private static async Task<IResult> LinkIdentity(Guid id, LinkInput input, Store db, HttpContext c, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904012)", ct);
        var identity = await db.Identities.FindAsync([id], ct);
        var target = await db.Assets.FindAsync([input.TargetAssetId], ct);
        if (identity is null || target is null) return Results.NotFound();
        var origin = await db.Assets.FindAsync([identity.AssetId], ct);
        if (origin is null || origin.Site != target.Site || origin.Demo != target.Demo) return Results.BadRequest();
        if (origin.Id == target.Id) return Results.NoContent();
        var onlyIdentity = await db.Identities.CountAsync(x => x.AssetId == origin.Id, ct) == 1;
        identity.AssetId = target.Id;
        await db.Alerts.Where(x => x.IdentityId == id).ExecuteUpdateAsync(s => s.SetProperty(x => x.AssetId, target.Id), ct);
        if (onlyIdentity)
        {
            await db.Database.ExecuteSqlRawAsync(MonitorLock, ct);
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "ServiceDependencies" ("ServiceId","AssetId")
                SELECT "ServiceId", {target.Id} FROM "ServiceDependencies" WHERE "AssetId" = {origin.Id}
                ON CONFLICT ("ServiceId","AssetId") DO NOTHING
                """, ct);
            await db.Metrics.Where(x => x.AssetId == origin.Id).ExecuteUpdateAsync(s => s.SetProperty(x => x.AssetId, target.Id), ct);
            await db.Deliveries.Where(x => x.AssetId == origin.Id).ExecuteUpdateAsync(s => s.SetProperty(x => x.AssetId, target.Id), ct);
            if (target.StatusAt is null || origin.StatusAt > target.StatusAt) { target.Status = origin.Status; target.StatusAt = origin.StatusAt; }
            if (origin.LastSeen > target.LastSeen) target.LastSeen = origin.LastSeen;
            db.Assets.Remove(origin);
        }
        Record(db, c, "Asset", target.Id, "Source identity linked", $"{id} from {origin.Id}");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> Incidents(Store db, HttpContext http, string? q, string? status, bool? demo,
        bool? mine, int? minPriority, int? page, DateTimeOffset? from, DateTimeOffset? until, CancellationToken ct)
    {
        if (minPriority is < 0 or > 4) return Results.BadRequest();
        var username = mine == true ? http.User.Identity?.Name : null;
        if (mine == true && string.IsNullOrEmpty(username)) return Results.Forbid();
        var rows = FilterIncidents(db, q, status, demo, username, minPriority);
        if (from.HasValue || until.HasValue)
        {
            if (from is not { } start || until is not { } end || !ValidIncidentWindow(start, end))
                return InvalidIncidentWindow();
            rows = IncidentWindow(rows, start, end);
        }
        return await Page(rows.OrderByDescending(x => x.OpenedAt).ThenBy(x => x.Id), page, ct);
    }

    private static IQueryable<Incident> FilterIncidents(Store db, string? q, string? status, bool? demo,
        string? username, int? minPriority)
    {
        var rows = db.Incidents.AsNoTracking();
        if (q is { Length: > 0 and <= 200 }) rows = rows.Where(x => EF.Functions.ILike(x.Title, Pattern(q)));
        if (status is not null) rows = rows.Where(x => x.Status == status);
        if (demo is not null) rows = rows.Where(x => x.Demo == demo);
        if (minPriority is not null) rows = rows.Where(x => x.Priority >= minPriority);
        if (username is not null)
        {
            var normalized = username.ToUpperInvariant();
            rows = rows.Where(x => x.Owner != null && x.Owner.ToUpper() == normalized);
        }
        return rows;
    }

    private sealed record IncidentDurationSummary(long Total, long AcknowledgedSampleCount, long ResolvedSampleCount,
        double? MeanAcknowledgeSeconds, double? MeanResolveSeconds);

    private static bool ValidIncidentWindow(DateTimeOffset from, DateTimeOffset until) =>
        from < until && until <= DateTimeOffset.UtcNow && until - from <= TimeSpan.FromDays(90);

    private static IResult InvalidIncidentWindow() => Results.BadRequest(new
    {
        error = "Choose a UTC reporting window of at most 90 days ending no later than now."
    });

    private static IQueryable<Incident> IncidentWindow(IQueryable<Incident> rows, DateTimeOffset from, DateTimeOffset until)
    {
        from = from.ToUniversalTime();
        until = until.ToUniversalTime();
        return rows.Where(x => x.OpenedAt >= from && x.OpenedAt < until);
    }

    private static async Task<IResult> IncidentMetrics(Store db, HttpContext http, DateTimeOffset from, DateTimeOffset until,
        string? q, string? status, bool? demo, bool? mine, int? minPriority, CancellationToken ct)
    {
        if (minPriority is < 0 or > 4) return Results.BadRequest();
        if (!ValidIncidentWindow(from, until)) return InvalidIncidentWindow();
        var username = mine == true ? http.User.Identity?.Name : null;
        if (mine == true && string.IsNullOrEmpty(username)) return Results.Forbid();

        until = until.ToUniversalTime();
        var rows = IncidentWindow(FilterIncidents(db, q, status, demo, username, minPriority), from, until)
            .Select(x => new
            {
                Acknowledge = x.AcknowledgedAt >= x.OpenedAt && x.AcknowledgedAt <= until
                    ? (double?)(x.AcknowledgedAt!.Value - x.OpenedAt).TotalSeconds : null,
                Resolve = x.ClosedAt >= x.OpenedAt && x.ClosedAt <= until
                    ? (double?)(x.ClosedAt!.Value - x.OpenedAt).TotalSeconds : null,
            });
        var summary = await rows.GroupBy(_ => 1).Select(group => new IncidentDurationSummary(
            group.LongCount(), group.LongCount(row => row.Acknowledge != null), group.LongCount(row => row.Resolve != null),
            group.Average(row => row.Acknowledge), group.Average(row => row.Resolve))).SingleOrDefaultAsync(ct);
        return Results.Ok(new { from = from.ToUniversalTime(), until = until.ToUniversalTime(),
            summary = summary ?? new IncidentDurationSummary(0, 0, 0, null, null) });
    }

    private static async Task<IResult> CreateIncident(IncidentInput input, Store db, HttpContext c, UserManager<IdentityUser> users, CancellationToken ct)
    {
        if (!Ingestion.Required(input.Title, 240) || input.Description?.Length > 8000 || input.Priority is < 0 or > 4 ||
            input.AlertIds is not { Length: > 0 and <= 100 } || !await ValidOwner(input.Owner, users)) return Results.BadRequest();
        var ids = input.AlertIds.Distinct().ToArray();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(IncidentLinkLock, ct);
        var alerts = await db.Alerts.Where(x => ids.Contains(x.Id)).ToListAsync(ct);
        if (alerts.Count != ids.Length || alerts.Select(x => x.Demo).Distinct().Count() != 1) return Results.BadRequest();
        var incident = new Incident { Id = Guid.NewGuid(), Title = SafeData.Text(input.Title)!, Description = SafeData.Text(input.Description),
            Priority = input.Priority, Owner = input.Owner, OpenedAt = DateTimeOffset.UtcNow, Demo = alerts[0].Demo };
        db.Incidents.Add(incident);
        db.IncidentAlerts.AddRange(ids.Select(id => new IncidentAlert { IncidentId = incident.Id, AlertId = id }));
        Record(db, c, "Incident", incident.Id, "Created", $"{ids.Length} linked alerts");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Created($"/api/v1/incidents/{incident.Id}", incident);
    }

    private static async Task<IResult> IncidentDetail(Guid id, Store db, CancellationToken ct)
    {
        var incident = await db.Incidents.FindAsync([id], ct);
        if (incident is null) return Results.NotFound();
        var alerts = await db.IncidentAlerts.Where(x => x.IncidentId == id).Join(db.Alerts, x => x.AlertId, x => x.Id, (_, a) => a)
            .OrderByDescending(x => x.LastSeen).Take(200).ToListAsync(ct);
        var assets = alerts.Select(x => x.AssetId).Distinct().ToArray();
        var analysisRuns = await db.Analyses.Where(x => x.IncidentId == id).OrderByDescending(x => x.CreatedAt).ThenByDescending(x => x.Id)
            .Select(x => new { x.Id, x.Model, x.State, x.Result, x.Error, x.CreatedAt }).Take(20).ToListAsync(ct);
        return Results.Ok(new
        {
            incident, alerts, checklistSteps = ChecklistSteps,
            services = await AffectedServices(db, assets, id, ct),
            assets = await db.Assets.Where(x => assets.Contains(x.Id)).ToListAsync(ct),
            activity = await Timeline(db, "Incident", id, ct),
            analysis = analysisRuns.FirstOrDefault(),
            analysisHistory = analysisRuns.Skip(1)
        });
    }

    private static async Task<IResult> EditIncident(Guid id, IncidentEdit input, Store db, HttpContext c, UserManager<IdentityUser> users, CancellationToken ct)
    {
        if (input.Status is { } status && !IncidentStates.Contains(status) || input.Resolution?.Length > 8000 ||
            input.Comment?.Length > 4000 || input.AlertIds?.Length > 100 || !await ValidOwner(input.Owner, users)) return Results.BadRequest();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(IncidentLinkLock, ct);
        var incident = await db.Incidents.FromSqlInterpolated($"SELECT * FROM \"Incidents\" WHERE \"Id\" = {id} FOR UPDATE").SingleOrDefaultAsync(ct);
        if (incident is null) return Results.NotFound();
        if (input.Status is not null && input.Status != incident.Status)
        {
            Record(db, c, "Incident", id, "Status changed", $"{incident.Status} → {input.Status}");
            incident.Status = input.Status;
            incident.ClosedAt = input.Status is "Resolved" or "Closed" ? incident.ClosedAt ?? DateTimeOffset.UtcNow : null;
        }
        if ((input.Owner is not null || input.ClearOwner) && input.Owner != incident.Owner)
        {
            Record(db, c, "Incident", id, "Owner changed", $"{incident.Owner ?? "Unassigned"} → {input.Owner ?? "Unassigned"}");
            incident.Owner = input.Owner;
        }
        if (input.Resolution is not null && input.Resolution != incident.Resolution)
        {
            incident.Resolution = SafeData.Text(input.Resolution);
            Record(db, c, "Incident", id, "Resolution updated", null);
        }
        if (!string.IsNullOrWhiteSpace(input.Comment)) Record(db, c, "Incident", id, "Comment", SafeData.Text(input.Comment));
        if (input.AlertIds is { Length: > 0 })
        {
            var ids = input.AlertIds.Distinct().ToArray();
            if (await db.Alerts.CountAsync(x => ids.Contains(x.Id) && x.Demo == incident.Demo, ct) != ids.Length) return Results.BadRequest();
            var existing = await db.IncidentAlerts.Where(x => x.IncidentId == id).Select(x => x.AlertId).ToListAsync(ct);
            var added = ids.Except(existing).ToArray();
            if (existing.Count + added.Length > 200) return Results.BadRequest();
            db.IncidentAlerts.AddRange(added.Select(a => new IncidentAlert { IncidentId = id, AlertId = a }));
            if (added.Length > 0) Record(db, c, "Incident", id, "Alerts linked", string.Join(", ", added));
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    internal sealed record PageData<T>(List<T> Items, int Total, int Page, int PageSize);

    internal static async Task<IResult> Page<T>(IQueryable<T> rows, int? page, CancellationToken ct) =>
        Results.Ok(await GetPage(rows, page, ct));

    internal static async Task<PageData<T>> GetPage<T>(IQueryable<T> rows, int? page, CancellationToken ct)
    {
        var number = PageNumber(page);
        const int size = 25;
        return new(await rows.Skip((number - 1) * size).Take(size).ToListAsync(ct),
            await rows.CountAsync(ct), number, size);
    }

    private static int PageNumber(int? page) => Math.Clamp(page ?? 1, 1, 10000);
    private static string Pattern(string q) => "%" + q.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
    private static async Task<bool> ValidOwner(string? owner, UserManager<IdentityUser> users) =>
        owner is null || Ingestion.Required(owner, 100) && await users.FindByNameAsync(owner) is not null;

    private static async Task<object> Timeline(Store db, string entity, Guid id, CancellationToken ct)
    {
        var key = id.ToString();
        return await db.Activities.Where(x => x.Entity == entity && x.EntityId == key).OrderByDescending(x => x.At).ThenByDescending(x => x.Id).Take(100).Select(x => new { x.Id, x.Actor, x.Action, x.Detail, x.At }).ToListAsync(ct);
    }

    internal static void Record(Store db, HttpContext c, string entity, object id, string action, string? detail) =>
        db.Activities.Add(AuthAudit.Context(c, new Activity { Entity = entity, EntityId = id.ToString()!, Actor = c.User.Identity?.Name ?? "anonymous",
            Action = action, Detail = detail }));

    internal static async Task<decimal> Number(Store db, string key, decimal fallback, CancellationToken ct)
    {
        var setting = await db.Settings.FindAsync([key], ct);
        return decimal.TryParse(setting?.Value, System.Globalization.CultureInfo.InvariantCulture, out var number) ? number : fallback;
    }
}
