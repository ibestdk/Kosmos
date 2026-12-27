using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed record WarRoomChecklistToggle(string Step, bool Done);

internal static class IncidentWarRoom
{
    private static readonly string[] DefaultRunbookSteps =
    [
        "Confirm scope & affected sites/services",
        "Verify firewall / proxy error spikes (±15m)",
        "Notify stakeholders or publish status update",
        "Apply mitigation or failover routing",
        "Verify recovery metrics & close incident",
    ];

    public static void Map(WebApplication app)
    {
        var grp = app.MapGroup("/api/v1/noc/war-room").RequireAuthorization();
        grp.MapGet("", GetWarRoom);
        grp.MapPost("/{id:guid}/checklist", ToggleChecklist).RequireAuthorization("Operate");
    }

    private static async Task<IResult> GetWarRoom(
        HttpContext c,
        Store db,
        CancellationToken ct,
        Guid? incidentId)
    {
        var operate = c.User.IsInRole("Admin") || c.User.IsInRole("Operator");

        var queue = await db.Incidents.AsNoTracking()
            .OrderByDescending(i => i.Status == "Open" || i.Status == "In Progress")
            .ThenByDescending(i => i.Priority)
            .ThenByDescending(i => i.OpenedAt)
            .Take(15)
            .Select(i => new { i.Id, i.Title, i.Priority, i.Status, i.Owner, i.OpenedAt, i.AcknowledgedAt, i.ClosedAt, i.Checklist })
            .ToListAsync(ct);

        var target = incidentId.HasValue
            ? queue.FirstOrDefault(i => i.Id == incidentId.Value)
                ?? await db.Incidents.AsNoTracking()
                    .Where(i => i.Id == incidentId.Value)
                    .Select(i => new { i.Id, i.Title, i.Priority, i.Status, i.Owner, i.OpenedAt, i.AcknowledgedAt, i.ClosedAt, i.Checklist })
                    .SingleOrDefaultAsync(ct)
            : queue.FirstOrDefault();

        if (target is null)
        {
            return Results.Ok(new
            {
                incident = (object?)null,
                queue,
                alerts = Array.Empty<object>(),
                assets = Array.Empty<object>(),
                services = Array.Empty<object>(),
                correlated = (object?)null,
                checklist = DefaultRunbookSteps.Select(s => new { step = s, done = false }).ToArray(),
                timeline = Array.Empty<object>(),
            });
        }

        var alertIds = await db.IncidentAlerts.AsNoTracking()
            .Where(ia => ia.IncidentId == target.Id)
            .Select(ia => ia.AlertId)
            .ToListAsync(ct);

        var alerts = alertIds.Count == 0
            ? []
            : await db.Alerts.AsNoTracking()
                .Where(a => alertIds.Contains(a.Id))
                .OrderByDescending(a => a.Severity)
                .ThenByDescending(a => a.LastSeen)
                .Take(20)
                .Select(a => new { a.Id, a.Title, a.Source, a.Site, a.Severity, a.SourceStatus, a.AssetId, a.LastSeen })
                .ToListAsync(ct);

        var assetIds = alerts.Select(a => a.AssetId).Distinct().ToList();
        var assets = assetIds.Count == 0
            ? []
            : await db.Assets.AsNoTracking()
                .Where(a => assetIds.Contains(a.Id))
                .Select(a => new { a.Id, a.Name, a.Site, a.Status, a.Group })
                .ToListAsync(ct);

        var serviceIds = assetIds.Count == 0
            ? []
            : await db.ServiceDependencies.AsNoTracking()
                .Where(d => assetIds.Contains(d.AssetId))
                .Select(d => d.ServiceId)
                .Distinct()
                .ToListAsync(ct);

        var services = serviceIds.Count == 0
            ? []
            : await db.MonitoredServices.AsNoTracking()
                .Where(s => serviceIds.Contains(s.Id))
                .Select(s => new { s.Id, s.Name, s.Site, s.Target })
                .ToListAsync(ct);

        // ±15 minute auto-correlated telemetry window around incident opening
        var winFrom = target.OpenedAt.AddMinutes(-15);
        var winTo = target.OpenedAt.AddMinutes(15);
        var sites = alerts.Select(a => a.Site).Where(s => !string.IsNullOrWhiteSpace(s)).Distinct().ToList();

        var concurrentAlertsQ = db.Alerts.AsNoTracking().Where(a => a.LastSeen >= winFrom && a.LastSeen <= winTo);
        if (sites.Count > 0) concurrentAlertsQ = concurrentAlertsQ.Where(a => sites.Contains(a.Site));
        var concurrentAlerts = await concurrentAlertsQ.CountAsync(ct);

        long? firewallBlocks = null;
        long? haproxy5xx = null;
        long? traefik5xx = null;
        if (operate)
        {
            firewallBlocks = await db.FirewallEvents.AsNoTracking()
                .Where(f => f.ReceivedAt >= winFrom && f.ReceivedAt <= winTo && f.Kind == "Firewall" && f.Action == "Blocked")
                .LongCountAsync(ct);
            haproxy5xx = await db.FirewallEvents.AsNoTracking()
                .Where(f => f.ReceivedAt >= winFrom && f.ReceivedAt <= winTo && f.Kind == "HAProxy" && f.HttpStatus >= 500)
                .LongCountAsync(ct);
            traefik5xx = await db.TrafficTraceEvents.AsNoTracking()
                .Where(t => t.ReceivedAt >= winFrom && t.ReceivedAt <= winTo && t.Status >= 500)
                .LongCountAsync(ct);
        }

        var doneSet = new HashSet<string>(target.Checklist ?? [], StringComparer.OrdinalIgnoreCase);
        var steps = DefaultRunbookSteps
            .Concat(doneSet.Where(s => !DefaultRunbookSteps.Contains(s, StringComparer.OrdinalIgnoreCase)))
            .Select(s => new { step = s, done = doneSet.Contains(s) })
            .ToArray();

        var idStr = target.Id.ToString();
        var timeline = await db.Activities.AsNoTracking()
            .Where(a => a.Entity == "Incident" && a.EntityId == idStr)
            .OrderByDescending(a => a.At)
            .Take(20)
            .Select(a => new { a.Id, a.At, a.Actor, a.Action, a.Detail })
            .ToListAsync(ct);

        return Results.Ok(new
        {
            incident = target,
            queue,
            alerts,
            assets,
            services,
            correlated = new
            {
                windowFrom = winFrom,
                windowTo = winTo,
                concurrentAlerts,
                firewallBlocks,
                haproxy5xx,
                traefik5xx,
            },
            checklist = steps,
            timeline,
        });
    }

    private static async Task<IResult> ToggleChecklist(
        Guid id,
        WarRoomChecklistToggle input,
        HttpContext c,
        Store db,
        CancellationToken ct)
    {
        var step = (input.Step ?? "").Trim();
        if (string.IsNullOrWhiteSpace(step) || step.Length > 200)
            return Results.BadRequest(new { error = "Checklist step is required." });

        var incident = await db.Incidents.SingleOrDefaultAsync(i => i.Id == id, ct);
        if (incident is null) return Results.NotFound();

        var list = (incident.Checklist ?? []).ToList();
        list.RemoveAll(x => string.Equals(x, step, StringComparison.OrdinalIgnoreCase));
        if (input.Done) list.Add(step);
        incident.Checklist = list.ToArray();

        db.Activities.Add(new Activity
        {
            Entity = "Incident",
            EntityId = id.ToString(),
            Actor = c.User.Identity?.Name ?? "operator",
            Action = input.Done ? "WarRoomCheck" : "WarRoomUncheck",
            Detail = step,
            At = DateTimeOffset.UtcNow,
        });
        await db.SaveChangesAsync(ct);
        return Results.Ok(new { id = incident.Id, checklist = incident.Checklist });
    }
}
