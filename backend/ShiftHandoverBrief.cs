using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed record ShiftHandoverSignoffInput(
    string ShiftName,
    string IncomingEngineer,
    string? Site,
    string? Notes,
    bool? ChecklistVerified);

internal sealed class ShiftHandoverMeta
{
    public string ShiftName { get; set; } = "";
    public string OutgoingEngineer { get; set; } = "";
    public string IncomingEngineer { get; set; } = "";
    public bool ChecklistVerified { get; set; }
    public int OpenIncidentsCount { get; set; }
    public int ActiveHighAlertsCount { get; set; }
    public int DegradedProbesCount { get; set; }
    public int ProblemAssetsCount { get; set; }
    public string Notes { get; set; } = "";
}

internal static class ShiftHandoverBrief
{
    public const string Domain = "shift-handover";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public static void Map(WebApplication app)
    {
        var api = app.MapGroup("/api/v1/noc/shift-handover").RequireAuthorization();
        api.MapGet("/brief", GetBrief);
        api.MapPost("/signoff", CreateSignoff).RequireAuthorization("Operate");
    }

    private static ShiftHandoverMeta ParseMeta(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return new ShiftHandoverMeta();
        try
        {
            return JsonSerializer.Deserialize<ShiftHandoverMeta>(json, JsonOptions) ?? new ShiftHandoverMeta();
        }
        catch
        {
            return new ShiftHandoverMeta();
        }
    }

    private static async Task<IResult> GetBrief(Store db, string? site, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var siteFilter = string.IsNullOrWhiteSpace(site) ? null : site.Trim();

        var sites = await db.Assets.AsNoTracking()
            .Where(a => a.Site != "")
            .Select(a => a.Site)
            .Distinct()
            .OrderBy(s => s)
            .ToListAsync(ct);

        var alertsQ = db.Alerts.AsNoTracking().Where(a => a.SourceStatus == "Active" && a.Severity >= 3);
        if (siteFilter is not null) alertsQ = alertsQ.Where(a => a.Site == siteFilter);
        var activeHighAlertsTotal = await alertsQ.CountAsync(ct);
        var activeHighAlerts = await alertsQ
            .OrderByDescending(a => a.Severity)
            .ThenByDescending(a => a.LastSeen)
            .Take(12)
            .Select(a => new
            {
                id = a.Id,
                title = a.Title,
                site = a.Site,
                source = a.Source,
                severity = a.Severity,
                owner = a.Owner,
                occurrences = a.Occurrences,
                lastSeen = a.LastSeen,
            })
            .ToListAsync(ct);

        var openIncidentsRows = await db.Incidents.AsNoTracking()
            .Where(i => i.Status != "Closed")
            .OrderByDescending(i => i.Priority)
            .ThenByDescending(i => i.OpenedAt)
            .Take(20)
            .ToListAsync(ct);

        var openIncidents = openIncidentsRows.Select(i => new
        {
            id = i.Id,
            title = i.Title,
            priority = i.Priority,
            status = i.Status,
            owner = i.Owner,
            acknowledged = i.AcknowledgedAt != null,
            checklistDone = i.Checklist?.Length ?? 0,
            openedAt = i.OpenedAt,
        }).ToList();

        var maintQ = db.NocRecords.AsNoTracking()
            .Where(r => r.Domain == "maintenance" && r.Status != "Completed" && r.Status != "Cancelled");
        if (siteFilter is not null) maintQ = maintQ.Where(r => r.Site == siteFilter || r.Site == "");
        var upcomingMaintenance = await maintQ
            .OrderByDescending(r => r.UpdatedAt)
            .Take(10)
            .Select(r => new
            {
                id = r.Id,
                title = r.Title,
                site = r.Site,
                status = r.Status,
                reference = r.Reference,
                summary = r.Summary,
                updatedAt = r.UpdatedAt,
            })
            .ToListAsync(ct);

        var probesQ = db.NocRecords.AsNoTracking().Where(r => r.Domain == NocSyntheticProbeService.Domain);
        if (siteFilter is not null) probesQ = probesQ.Where(r => r.Site == siteFilter || r.Site == "");
        var probeRows = await probesQ.Take(100).ToListAsync(ct);
        var degradedProbes = new List<object>();
        foreach (var pr in probeRows)
        {
            var m = NocSyntheticProbeService.ParseMeta(pr.MetadataJson);
            var sslWarn = m.SslDaysRemaining.HasValue && m.SslDaysRemaining.Value <= 14;
            var badStatus = string.Equals(pr.Status, "Down", StringComparison.OrdinalIgnoreCase)
                || string.Equals(pr.Status, "Degraded", StringComparison.OrdinalIgnoreCase);
            if (badStatus || sslWarn)
            {
                degradedProbes.Add(new
                {
                    id = pr.Id,
                    title = pr.Title,
                    site = pr.Site,
                    status = pr.Status,
                    target = pr.Reference ?? "",
                    sslDaysRemaining = m.SslDaysRemaining,
                    lastLatencyMs = m.LastLatencyMs,
                    lastError = m.LastError,
                });
            }
        }

        var assetsQ = db.Assets.AsNoTracking().Where(a => a.Status == "Problem" || a.Status == "Stale");
        if (siteFilter is not null) assetsQ = assetsQ.Where(a => a.Site == siteFilter);
        var problemAssetsCount = await assetsQ.CountAsync(ct);
        var problemAssets = await assetsQ
            .OrderBy(a => a.Status == "Problem" ? 0 : 1)
            .ThenByDescending(a => a.LastSeen)
            .Take(12)
            .Select(a => new
            {
                id = a.Id,
                name = a.Name,
                site = a.Site,
                status = a.Status,
                lastSeen = a.LastSeen,
            })
            .ToListAsync(ct);

        var signoffQ = db.NocRecords.AsNoTracking().Where(r => r.Domain == Domain);
        if (siteFilter is not null) signoffQ = signoffQ.Where(r => r.Site == siteFilter || r.Site == "All Sites");
        var signoffRows = await signoffQ.OrderByDescending(r => r.CreatedAt).Take(12).ToListAsync(ct);
        var recentSignoffs = signoffRows.Select(r =>
        {
            var m = ParseMeta(r.MetadataJson);
            return new
            {
                id = r.Id,
                shiftName = string.IsNullOrWhiteSpace(m.ShiftName) ? r.Title : m.ShiftName,
                site = r.Site,
                outgoingEngineer = string.IsNullOrWhiteSpace(m.OutgoingEngineer) ? r.CreatedBy : m.OutgoingEngineer,
                incomingEngineer = m.IncomingEngineer,
                checklistVerified = m.ChecklistVerified,
                openIncidentsCount = m.OpenIncidentsCount,
                activeHighAlertsCount = m.ActiveHighAlertsCount,
                degradedProbesCount = m.DegradedProbesCount,
                problemAssetsCount = m.ProblemAssetsCount,
                notes = string.IsNullOrWhiteSpace(m.Notes) ? r.Summary : m.Notes,
                signedAt = r.CreatedAt,
            };
        }).ToList();

        return Results.Ok(new
        {
            generatedAt = now,
            site = siteFilter,
            sites,
            kpis = new
            {
                activeHighAlerts = activeHighAlertsTotal,
                openIncidents = openIncidents.Count,
                unacknowledgedIncidents = openIncidents.Count(i => !i.acknowledged),
                upcomingMaintenance = upcomingMaintenance.Count,
                degradedProbes = degradedProbes.Count,
                problemAssets = problemAssetsCount,
            },
            activeHighAlerts,
            openIncidents,
            upcomingMaintenance,
            degradedProbes,
            problemAssets,
            recentSignoffs,
        });
    }

    private static async Task<IResult> CreateSignoff(ShiftHandoverSignoffInput input, HttpContext ctx, Store db, CancellationToken ct)
    {
        var shiftName = (input.ShiftName ?? "").Trim();
        if (string.IsNullOrWhiteSpace(shiftName) || shiftName.Length > 80)
            return Results.BadRequest(new { error = "Shift name is required (max 80 characters)." });

        var incoming = (input.IncomingEngineer ?? "").Trim();
        if (string.IsNullOrWhiteSpace(incoming) || incoming.Length > 80)
            return Results.BadRequest(new { error = "Incoming engineer name is required (max 80 characters)." });

        var site = string.IsNullOrWhiteSpace(input.Site) ? "All Sites" : input.Site.Trim();
        if (site.Length > 80) site = site[..80];
        var notes = (input.Notes ?? "").Trim();
        if (notes.Length > 1000) notes = notes[..1000];

        var outgoing = ctx.User.Identity?.Name ?? "operator";
        var now = DateTimeOffset.UtcNow;

        var openIncidentsCount = await db.Incidents.AsNoTracking().CountAsync(i => i.Status != "Closed", ct);
        var activeHighAlertsCount = await db.Alerts.AsNoTracking().CountAsync(a => a.SourceStatus == "Active" && a.Severity >= 3, ct);
        var problemAssetsCount = await db.Assets.AsNoTracking().CountAsync(a => a.Status == "Problem" || a.Status == "Stale", ct);
        var probeRows = await db.NocRecords.AsNoTracking().Where(r => r.Domain == NocSyntheticProbeService.Domain).Take(100).ToListAsync(ct);
        var degradedProbesCount = probeRows.Count(pr =>
        {
            var m = NocSyntheticProbeService.ParseMeta(pr.MetadataJson);
            return string.Equals(pr.Status, "Down", StringComparison.OrdinalIgnoreCase)
                || string.Equals(pr.Status, "Degraded", StringComparison.OrdinalIgnoreCase)
                || (m.SslDaysRemaining.HasValue && m.SslDaysRemaining.Value <= 14);
        });

        var meta = new ShiftHandoverMeta
        {
            ShiftName = shiftName,
            OutgoingEngineer = outgoing,
            IncomingEngineer = incoming,
            ChecklistVerified = input.ChecklistVerified == true,
            OpenIncidentsCount = openIncidentsCount,
            ActiveHighAlertsCount = activeHighAlertsCount,
            DegradedProbesCount = degradedProbesCount,
            ProblemAssetsCount = problemAssetsCount,
            Notes = notes,
        };

        var rec = new NocRecord
        {
            Id = Guid.CreateVersion7(),
            Domain = Domain,
            Site = site,
            Title = shiftName,
            Reference = $"{outgoing} -> {incoming}",
            Status = "Signed Off",
            Summary = string.IsNullOrWhiteSpace(notes)
                ? $"Handover {outgoing} -> {incoming} ({openIncidentsCount} open incidents, {activeHighAlertsCount} high/critical alerts)"
                : notes,
            MetadataJson = JsonSerializer.Serialize(meta, JsonOptions),
            CreatedBy = outgoing,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.NocRecords.Add(rec);
        await db.SaveChangesAsync(ct);

        return Results.Created($"/api/v1/noc/shift-handover/{rec.Id}", new
        {
            id = rec.Id,
            shiftName,
            site,
            outgoingEngineer = outgoing,
            incomingEngineer = incoming,
            checklistVerified = meta.ChecklistVerified,
            openIncidentsCount,
            activeHighAlertsCount,
            degradedProbesCount,
            problemAssetsCount,
            notes,
            signedAt = now,
        });
    }
}
