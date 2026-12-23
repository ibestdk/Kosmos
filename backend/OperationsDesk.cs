using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public static partial class Operations
{
    private const int CorrelationMinutes = 30;
    internal const string IncidentLinkLock = "SELECT pg_advisory_xact_lock(712904021)";
    private static readonly string[] ChecklistSteps = ["Triage evidence", "Verify recovery", "Record handoff and follow-up"];

    public sealed record CorrelationInput(Guid ZabbixId, Guid WazuhId);
    public sealed record DutyInput(int FromUtc, int UntilUtc, string? Primary, string? Escalation, int EscalateAfter);
    public sealed record WorkflowInput(bool Acknowledge, string[]? Checklist);
    public sealed record AnalysisReview(Guid AnalysisId, string Decision, string? Correction);

    private static void MapDesk(RouteGroupBuilder api)
    {
        api.MapGet("/operations/correlations", Correlations);
        api.MapPost("/operations/correlations", ConfirmCorrelation).RequireAuthorization("Operate");
        api.MapGet("/operations/duty", (Store db, CancellationToken ct) =>
            db.DutyHours.OrderBy(x => x.Hour).ToListAsync(ct));
        api.MapPut("/operations/duty", SetDuty).RequireAuthorization("Admin");
        api.MapGet("/operations/notices", GetNotices);
        NetworkRules.Map(api);
        api.MapPost("/incidents/{id:guid}/workflow", UpdateWorkflow).RequireAuthorization("Operate");
        api.MapPost("/incidents/{id:guid}/analysis-review", ReviewAnalysis).RequireAuthorization("Operate");
        MapServiceHealth(api);
    }

    private static IQueryable<Alert> UnlinkedAlerts(Store db, DateTimeOffset now) =>
        db.Alerts.Where(x => x.LastSeen >= now.AddHours(-24) && x.LastSeen <= now && x.Occurrences > 0 &&
            x.TeamStatus != "Suppressed" && !db.IncidentAlerts.Any(link => link.AlertId == x.Id));

    private static async Task<IResult> Correlations(Store db, CancellationToken ct)
    {
        var alerts = UnlinkedAlerts(db, DateTimeOffset.UtcNow);
        var pairs = await (
            from zabbix in alerts
            join wazuh in alerts on zabbix.AssetId equals wazuh.AssetId
            join asset in db.Assets on zabbix.AssetId equals asset.Id
            where zabbix.Source == "zabbix" && wazuh.Source == "wazuh" && zabbix.Demo == wazuh.Demo &&
                zabbix.LastSeen >= wazuh.LastSeen.AddMinutes(-CorrelationMinutes) &&
                zabbix.LastSeen <= wazuh.LastSeen.AddMinutes(CorrelationMinutes)
            orderby wazuh.LastSeen descending, zabbix.LastSeen descending, wazuh.Id, zabbix.Id
            select new { zabbix.Id, ZabbixTitle = zabbix.Title, ZabbixAt = zabbix.LastSeen, WazuhId = wazuh.Id,
                WazuhTitle = wazuh.Title, WazuhAt = wazuh.LastSeen, asset.Name, asset.Site, asset.Demo }
        ).Take(50).ToListAsync(ct);
        return Results.Ok(pairs);
    }

    private static async Task<IResult> ConfirmCorrelation(CorrelationInput input, Store db, HttpContext c, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(IncidentLinkLock, ct);
        var now = DateTimeOffset.UtcNow;
        var alerts = await UnlinkedAlerts(db, now).Where(x => x.Id == input.ZabbixId || x.Id == input.WazuhId).ToListAsync(ct);
        var zabbix = alerts.SingleOrDefault(x => x.Id == input.ZabbixId && x.Source == "zabbix");
        var wazuh = alerts.SingleOrDefault(x => x.Id == input.WazuhId && x.Source == "wazuh");
        if (zabbix is null || wazuh is null || zabbix.AssetId != wazuh.AssetId || zabbix.Demo != wazuh.Demo ||
            (zabbix.LastSeen - wazuh.LastSeen).Duration() > TimeSpan.FromMinutes(CorrelationMinutes))
            return Results.Conflict(new { error = "The alerts are already linked or no longer meet the correlation rule." });

        var asset = await db.Assets.FindAsync([zabbix.AssetId], ct);
        if (asset is null) return Results.Conflict();
        var incident = new Incident
        {
            Id = Guid.NewGuid(), Title = SafeData.Text($"Correlated alerts for {asset.Name}")!,
            Description = $"Operator confirmed related Zabbix and Wazuh alerts on the same asset within {CorrelationMinutes} minutes.",
            Priority = Math.Max(zabbix.Severity, wazuh.Severity), Demo = asset.Demo, OpenedAt = now
        };
        db.Incidents.Add(incident);
        db.IncidentAlerts.AddRange(alerts.Select(alert => new IncidentAlert { IncidentId = incident.Id, AlertId = alert.Id }));
        Record(db, c, "Incident", incident.Id, "Correlation confirmed", $"{zabbix.Id}, {wazuh.Id}");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Created($"/api/v1/incidents/{incident.Id}", incident);
    }

    private static async Task<IResult> SetDuty(DutyInput input, Store db, HttpContext c, UserManager<IdentityUser> users, CancellationToken ct)
    {
        if (input.FromUtc is < 0 or > 23 || input.UntilUtc is < 0 or > 23) return Results.BadRequest();
        var clear = string.IsNullOrWhiteSpace(input.Primary) && string.IsNullOrWhiteSpace(input.Escalation);
        if (!clear && (input.EscalateAfter is < 1 or > 1440 ||
            !Ingestion.Required(input.Primary, 100) || !Ingestion.Required(input.Escalation, 100)))
            return Results.BadRequest();
        var primary = clear ? null : await users.FindByNameAsync(input.Primary!);
        var escalation = clear ? null : await users.FindByNameAsync(input.Escalation!);
        if (!clear && (primary is null || escalation is null || primary.Id == escalation.Id ||
            !await CanOperate(users, primary) || !await CanOperate(users, escalation)))
            return Results.BadRequest(new { error = "Enter two distinct Operator or Admin accounts." });

        var length = (input.UntilUtc - input.FromUtc + 24) % 24;
        var hours = Enumerable.Range(0, length == 0 ? 24 : length).Select(x => (input.FromUtc + x) % 24).ToArray();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904022)", ct);
        await db.DutyHours.Where(x => hours.Contains(x.Hour)).ExecuteDeleteAsync(ct);
        if (!clear)
            db.DutyHours.AddRange(hours.Select(hour => new DutyHour { Hour = hour, Primary = primary!.UserName!,
                Escalation = escalation!.UserName!, EscalateAfter = input.EscalateAfter }));
        Record(db, c, "Duty", "schedule", clear ? "Coverage cleared" : "Coverage updated",
            $"{input.FromUtc:00}:00 to {input.UntilUtc:00}:00 UTC");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<bool> CanOperate(UserManager<IdentityUser> users, IdentityUser user) =>
        await users.IsInRoleAsync(user, "Admin") || await users.IsInRoleAsync(user, "Operator");

    private static async Task<IResult> GetNotices(Store db, HttpContext c, CancellationToken ct)
    {
        var user = c.User.Identity?.Name?.ToUpperInvariant();
        var isAdmin = c.User.IsInRole("Admin");
        var canOperate = isAdmin || c.User.IsInRole("Operator");
        var notices = await db.OperationsNotices
            .Where(x => (x.Recipient == null && canOperate) || (x.Recipient != null && (isAdmin || (canOperate && x.Recipient.ToUpper() == user))))
            .OrderByDescending(x => x.At).ThenBy(x => x.Key).Take(100)
            .Select(x => new { x.Key, x.Kind, x.Message, x.IncidentId, x.At, x.Recipient, x.EvidencePath, x.Severity })
            .ToListAsync(ct);
        var scopes = notices.ToDictionary(x => x.Key, x => ServiceImpact.NoticeScope(x.EvidencePath));
        var firewalls = scopes.Values.Where(x => x.HasValue).Select(x => x!.Value.Firewall).Distinct().ToArray();
        var backends = scopes.Values.Where(x => x.HasValue).Select(x => x!.Value.Backend).Distinct().ToArray();
        var bindings = firewalls.Length == 0 ? [] : await db.ServiceProxyBackends
            .Where(b => firewalls.Contains(b.Firewall) && backends.Contains(b.Backend))
            .Join(db.MonitoredServices, b => b.ServiceId, s => s.Id, (b, s) => new { b.Firewall, b.Backend, s.Id, s.Name, s.Site })
            .OrderBy(x => x.Site).ThenBy(x => x.Name).ToListAsync(ct);
        var byBackend = bindings.ToLookup(x => (x.Firewall, x.Backend));
        return Results.Ok(notices.Select(x => new
        {
            x.Key, x.Kind, x.Message, x.IncidentId, x.At, x.Recipient, x.EvidencePath, x.Severity,
            services = scopes[x.Key] is { } scope
                ? byBackend[(scope.Firewall, scope.Backend)].Select(s => new ServiceImpact.Link(s.Id, s.Name, s.Site, scope.From, scope.Until))
                : Array.Empty<ServiceImpact.Link>()
        }));
    }

    private static Task<Incident?> LockIncident(Guid id, Store db, CancellationToken ct) =>
        db.Incidents.FromSqlInterpolated($"SELECT * FROM \"Incidents\" WHERE \"Id\" = {id} FOR UPDATE").SingleOrDefaultAsync(ct);

    private static async Task<IResult> UpdateWorkflow(Guid id, WorkflowInput input, Store db, HttpContext c, CancellationToken ct)
    {
        if (input.Checklist is { } steps && (steps.Length > ChecklistSteps.Length ||
            steps.Any(step => !ChecklistSteps.Contains(step)))) return Results.BadRequest();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var incident = await LockIncident(id, db, ct);
        if (incident is null) return Results.NotFound();
        if (input.Acknowledge && incident.AcknowledgedAt is null)
        {
            if (incident.Status is "Closed" or "Resolved") return Results.Conflict();
            incident.AcknowledgedAt = DateTimeOffset.UtcNow;
            incident.AcknowledgedBy = c.User.Identity!.Name;
            incident.Owner ??= incident.AcknowledgedBy;
            Record(db, c, "Incident", id, "Acknowledged", null);
        }
        if (input.Checklist is not null)
        {
            var checklist = ChecklistSteps.Intersect(input.Checklist).ToArray();
            if (!incident.Checklist.SequenceEqual(checklist))
            {
                incident.Checklist = checklist;
                Record(db, c, "Incident", id, "Checklist updated", string.Join(", ", checklist));
            }
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> ReviewAnalysis(Guid id, AnalysisReview input, Store db, HttpContext c, CancellationToken ct)
    {
        var correction = input.Correction?.Trim();
        if (input.Decision is not ("Approved" or "Edited" or "Rejected") ||
            (input.Decision == "Edited" ? correction is not { Length: > 0 and <= 2000 } : !string.IsNullOrEmpty(correction)))
            return Results.BadRequest(new { error = "An edited review requires a correction of 1 to 2000 characters." });
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var incident = await LockIncident(id, db, ct);
        if (incident is null) return Results.NotFound();
        var current = await db.Analyses.Where(x => x.IncidentId == id)
            .OrderByDescending(x => x.CreatedAt).ThenByDescending(x => x.Id).FirstOrDefaultAsync(ct);
        if (current?.Id != input.AnalysisId || current.State != "Completed")
            return Results.Conflict(new { error = "Review the current completed analysis." });
        if (incident.ReviewedAnalysisId != input.AnalysisId || incident.AnalysisDecision != input.Decision || input.Decision == "Edited")
        {
            incident.ReviewedAnalysisId = input.AnalysisId;
            incident.AnalysisDecision = input.Decision;
            incident.AnalysisReviewedBy = c.User.Identity!.Name;
            Record(db, c, "Incident", id, $"AI recommendations {input.Decision.ToLowerInvariant()}", correction is null or "" ? input.AnalysisId.ToString() : $"{input.AnalysisId} · {correction}");
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }
}
