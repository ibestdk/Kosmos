using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class ServiceImpact
{
    private const int MaxBindings = 12;
    internal sealed record Binding(string Firewall, string Backend);
    internal sealed record Link(Guid Id, string Name, string Site, string? From, string? Until);
    private sealed record Settings(string? Owner, Binding[] Backends);
    private sealed record AttachInput(DateTimeOffset From, DateTimeOffset Until, Guid[] Events, Guid? IncidentId, string? Title, int Priority,
        bool AssignOwner = false);
    private sealed record ProxyPoint(DateTimeOffset At, string Firewall, string Backend, long Requests, long Errors, int? P95Ms);
    private sealed record HealthPoint(DateTimeOffset At, long Healthy, long Problem, long Unknown);
    private sealed record Event(Guid Id, DateTimeOffset At, string Source, string Title, string Detail, Guid? AlertId = null, string? Path = null);

    public static void Map(RouteGroupBuilder api)
    {
        var group = api.MapGroup("/operations/services/{id:guid}").RequireAuthorization("Operate");
        group.MapGet("/impact", Get);
        group.MapGet("/bindings", GetBindings);
        group.MapPut("/bindings", Save).RequireAuthorization("Admin");
        group.MapPost("/evidence", Attach);
        UptimeApi.Map(group);
    }

    private static async Task<IResult> GetBindings(Guid id, Store db, CancellationToken ct)
    {
        var result = await db.MonitoredServices.AsNoTracking().Where(service => service.Id == id)
            .Select(service => new
            {
                ServiceId = service.Id,
                Bindings = db.ServiceProxyBackends.Where(binding => binding.ServiceId == service.Id)
                    .OrderBy(binding => binding.Firewall).ThenBy(binding => binding.Backend)
                    .Take(MaxBindings)
                    .Select(binding => new Binding(binding.Firewall, binding.Backend)).ToArray()
            }).SingleOrDefaultAsync(ct);
        return result is null ? Results.NotFound() : Results.Ok(result);
    }

    private static async Task<IResult> Save(Guid id, Settings input, Store db, HttpContext http,
        UserManager<IdentityUser> users, CancellationToken ct)
    {
        if (input.Backends is not { Length: <= MaxBindings } ||
            input.Backends.Any(x => x is null || !Valid(x.Firewall, 200) || !Valid(x.Backend, 128)) ||
            input.Owner is not null && !Valid(input.Owner, 100)) return Results.BadRequest();
        var owner = input.Owner is null ? null : await users.FindByNameAsync(input.Owner.Trim());
        if (input.Owner is not null && owner is null)
            return Results.BadRequest(new { error = "Choose an existing KOSMOS username." });
        var requested = input.Backends.Select(x => new Binding(x.Firewall.Trim(), x.Backend.Trim())).ToHashSet();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(Operations.MonitorLock, ct);
        var service = await db.MonitoredServices.FindAsync([id], ct);
        if (service is null) return Results.NotFound();
        var existing = await db.ServiceProxyBackends.Where(x => x.ServiceId == id).ToListAsync(ct);
        var previous = existing.Select(x => new Binding(x.Firewall, x.Backend)).ToHashSet();
        db.ServiceProxyBackends.RemoveRange(existing.Where(x => !requested.Contains(new Binding(x.Firewall, x.Backend))));
        db.ServiceProxyBackends.AddRange(requested.Except(previous)
            .Select(x => new ServiceProxyBackend { ServiceId = id, Firewall = x.Firewall, Backend = x.Backend }));
        service.Owner = owner?.UserName;
        Operations.Record(db, http, "Service", id, "Impact settings updated", $"{requested.Count} backend bindings; owner={service.Owner}");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static bool Valid(string? input, int max) => Ingestion.Required(input, max) && !input!.Any(char.IsControl);

    private static bool ValidRange(DateTimeOffset from, DateTimeOffset until, DateTimeOffset now) =>
        from < until && until <= now && until - from <= TimeSpan.FromDays(7) && from >= now.AddDays(-30);

    private static async Task<IResult> Get(Guid id, int? hours, DateTimeOffset? from, DateTimeOffset? until, Store db, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        if (from.HasValue != until.HasValue) return Results.BadRequest();
        var end = until?.ToUniversalTime() ?? now;
        var start = from?.ToUniversalTime() ?? end.AddHours(-Math.Clamp(hours ?? 24, 1, 168));
        if (!ValidRange(start, end, now)) return Results.BadRequest(new { error = "Choose an available time window of up to 7 days." });
        var service = await db.MonitoredServices.AsNoTracking().SingleOrDefaultAsync(x => x.Id == id, ct);
        if (service is null) return Results.NotFound();
        var backends = await db.ServiceProxyBackends.Where(x => x.ServiceId == id).OrderBy(x => x.Firewall).ThenBy(x => x.Backend)
            .Select(x => new Binding(x.Firewall, x.Backend)).ToListAsync(ct);
        var cutoff = now.AddMinutes(-(double)await Operations.Number(db, "StaleMinutes", 15, ct));
        var assets = await db.ServiceDependencies.Where(x => x.ServiceId == id)
            .Join(db.Assets, x => x.AssetId, x => x.Id, (_, x) => new { x.Id, x.Name, x.StatusAt,
                Status = x.StatusAt == null || x.StatusAt > now ? "Unknown" : x.StatusAt < cutoff ? "Stale" : x.Status })
            .OrderBy(x => x.Name).ToListAsync(ct);
        var data = await Timeline(db, service, start, end, ct);
        return Results.Ok(new { service.Id, service.Name, service.Site, service.Owner, start, end, backends, assets,
            data.Step, data.Series, data.Events, data.Health });
    }

    private static async Task<(int Step, List<ProxyPoint> Series, List<HealthPoint> Health, Event[] Events)> Timeline(
        Store db, MonitoredService service, DateTimeOffset start, DateTimeOffset end, CancellationToken ct)
    {
        var length = (end - start).TotalHours;
        var step = length <= 1 ? 5 : length <= 24 ? 30 : length <= 72 ? 120 : 240;
        var span = step * 60;
        var series = await db.Database.SqlQuery<ProxyPoint>($"""
            SELECT date_bin({span} * INTERVAL '1 second', f."ReceivedAt", TIMESTAMPTZ 'epoch') AS "At",
                f."Firewall", f."Backend", COUNT(*) AS "Requests",
                COUNT(*) FILTER (WHERE f."HttpStatus" BETWEEN 500 AND 599) AS "Errors",
                (percentile_disc(0.95) WITHIN GROUP (ORDER BY f."DurationMs") FILTER (WHERE f."HttpStatus" BETWEEN 200 AND 399)) AS "P95Ms"
            FROM "ServiceProxyBackends" b JOIN "FirewallEvents" f ON f."Kind" = 'HAProxy'
                AND f."Firewall" = b."Firewall" AND f."Backend" = b."Backend"
            WHERE b."ServiceId" = {service.Id} AND f."ReceivedAt" >= {start} AND f."ReceivedAt" < {end}
                AND f."HttpStatus" BETWEEN 100 AND 599
            GROUP BY 1, 2, 3 ORDER BY 1, 2, 3
            """).ToListAsync(ct);
        var health = await db.Database.SqlQuery<HealthPoint>($"""
            SELECT date_bin({span} * INTERVAL '1 second', "At", TIMESTAMPTZ 'epoch') AS "At",
                COUNT(*) FILTER (WHERE "Status" = 'Healthy') AS "Healthy",
                COUNT(*) FILTER (WHERE "Status" = 'Problem') AS "Problem",
                COUNT(*) FILTER (WHERE "Status" = 'Unknown') AS "Unknown"
            FROM "ServiceMinutes" WHERE "ServiceId" = {service.Id} AND "At" >= {start} AND "At" < {end}
            GROUP BY 1 ORDER BY 1
            """).ToListAsync(ct);
        var alerts = await db.Alerts.AsNoTracking().Where(x => !x.Demo && (x.Source == "zabbix" || x.Source == "wazuh") &&
            x.LastSeen >= start && x.LastSeen < end && db.ServiceDependencies.Any(d => d.ServiceId == service.Id && d.AssetId == x.AssetId))
            .OrderByDescending(x => x.LastSeen).ThenBy(x => x.Id).Take(100)
            .Join(db.Assets, x => x.AssetId, a => a.Id, (x, a) => new { x.Id, x.LastSeen, x.Source, x.Title, x.SourceStatus, a.Name })
            .ToListAsync(ct);
        var events = alerts.Select(a => new Event(Key(a.Source, service.Id, default, a.Id.ToString()), a.LastSeen, a.Source == "zabbix" ? "Zabbix" : "Wazuh",
            a.Title, $"{a.Name} · {a.SourceStatus}", a.Id)).ToList();
        events.AddRange(series.Where(p => p.Errors > 0).OrderByDescending(p => p.At).Take(60).Select(p =>
        {
            var from = p.At < start ? start : p.At;
            var until = p.At.AddMinutes(step) > end ? end : p.At.AddMinutes(step);
            return new Event(Key("HAProxy", service.Id, p.At, p.Firewall, p.Backend), from, "HAProxy",
                $"{p.Backend} · {p.Errors} HTTP 5xx",
                FormattableString.Invariant($"{p.Firewall} · {p.Errors} / {p.Requests} requests ({100d * p.Errors / p.Requests:0.##}%)"),
                Path: "/" + QueryString.Create(new Dictionary<string, string?>
                {
                    ["view"] = "firewall", ["kind"] = "HAProxy", ["firewall"] = p.Firewall, ["backend"] = p.Backend, ["statusFamily"] = "5",
                    ["rangeFrom"] = from.ToString("O"), ["rangeUntil"] = until.ToString("O")
                }));
        }));
        events.AddRange(health.Where(p => p.Problem > 0).OrderByDescending(p => p.At).Take(60).Select(p =>
            new Event(Key("Dependencies", service.Id, p.At), p.At < start ? start : p.At, "Dependencies",
                $"{p.Problem} problem minutes", $"{p.Healthy} healthy · {p.Unknown} unknown minutes")));
        return (step, series, health, events.OrderByDescending(x => x.At).ThenBy(x => x.Id).ToArray());
    }

    private static Guid Key(string source, Guid service, DateTimeOffset at, string firewall = "", string backend = "") =>
        new(SHA256.HashData(Encoding.UTF8.GetBytes(System.Text.Json.JsonSerializer.Serialize(
            new[] { source, service.ToString(), at.ToString("O"), firewall, backend }))).AsSpan(0, 16));

    private static async Task<IResult> Attach(Guid id, AttachInput input, Store db, HttpContext c, UserManager<IdentityUser> users, CancellationToken ct)
    {
        var from = input.From.ToUniversalTime();
        var until = input.Until.ToUniversalTime();
        if (!ValidRange(from, until, DateTimeOffset.UtcNow) || input.Events is not { Length: > 0 and <= 50 } ||
            input.IncidentId is null && (!Valid(input.Title, 240) || input.Priority is < 0 or > 4)) return Results.BadRequest();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(Operations.IncidentLinkLock, ct);
        var service = await db.MonitoredServices.AsNoTracking().SingleOrDefaultAsync(x => x.Id == id, ct);
        if (service is null) return Results.NotFound();
        var incident = input.IncidentId is Guid target
            ? await db.Incidents.FromSqlInterpolated($"SELECT * FROM \"Incidents\" WHERE \"Id\" = {target} FOR UPDATE").SingleOrDefaultAsync(ct)
            : null;
        if (input.IncidentId is not null && incident is null) return Results.NotFound();
        if (incident?.Demo == true) return Results.BadRequest(new { error = "Production evidence cannot be attached to a demo incident." });
        var selected = input.Events.ToHashSet();
        var current = incident is null ? [] : await db.IncidentEvidence.Where(x => x.IncidentId == incident.Id)
            .Select(x => new { x.EventId, x.ServiceId }).ToListAsync(ct);
        selected.ExceptWith(current.Where(x => x.ServiceId == id).Select(x => x.EventId));
        var data = await Timeline(db, service, from, until, ct);
        var matches = data.Events.Where(x => selected.Contains(x.Id)).ToArray();
        if (matches.Length != selected.Count)
            return Results.Conflict(new { error = "Some selected records changed. Refresh the service timeline and try again." });
        // Alert snapshots use a service-specific ID, so the same alert can describe its impact on multiple services.
        if (current.Count + matches.Length > IpInvestigation.EvidenceLimit)
            return Results.Conflict(new { error = "The incident evidence limit was reached." });
        var links = incident is null ? [] : await db.IncidentAlerts.Where(x => x.IncidentId == incident.Id)
            .Select(x => x.AlertId).ToListAsync(ct);
        var newLinks = matches.Where(x => x.AlertId.HasValue).Select(x => x.AlertId!.Value).Distinct().Except(links).ToArray();
        if (links.Count + newLinks.Length > 200)
            return Results.Conflict(new { error = "The incident linked alert limit was reached." });
        if (incident is null)
        {
            var owner = service.Owner is null ? null : await users.FindByNameAsync(service.Owner);
            incident = new Incident { Id = Guid.NewGuid(), Title = SafeData.Text(input.Title!.Trim())!, Priority = input.Priority,
                OpenedAt = DateTimeOffset.UtcNow, Owner = owner?.UserName };
            db.Incidents.Add(incident);
            Operations.Record(db, c, "Incident", incident.Id, "Created from service", service.Name);
        }
        else if (input.AssignOwner)
        {
            var owner = service.Owner is null ? null : await users.FindByNameAsync(service.Owner);
            if (owner?.UserName is not { } name)
                return Results.Conflict(new { error = "The service has no available owner." });
            if (incident.Owner != name)
            {
                Operations.Record(db, c, "Incident", incident.Id, "Owner changed", $"{incident.Owner ?? "Unassigned"} → {name}");
                incident.Owner = name;
            }
        }
        db.IncidentAlerts.AddRange(newLinks.Select(alert => new IncidentAlert { IncidentId = incident.Id, AlertId = alert }));
        foreach (var item in matches)
            db.IncidentEvidence.Add(new IncidentEvidence { IncidentId = incident.Id, EventId = item.Id, ServiceId = id,
                Source = "Service · " + item.Source, At = item.At, Origin = service.Name,
                Summary = SafeData.Text(item.Title)!, Detail = SafeData.Text(item.Detail)! });
        if (matches.Length > 0)
            Operations.Record(db, c, "Incident", incident.Id, "Service evidence attached", $"{service.Name} · {matches.Length} records");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Ok(new { incidentId = incident.Id });
    }

    internal static (string Firewall, string Backend, string? From, string? Until)? NoticeScope(string? path)
    {
        if (path is null || !path.StartsWith("/?", StringComparison.Ordinal)) return null;
        var query = QueryHelpers.ParseQuery(path[1..]);
        return query["view"] == "firewall" && query["kind"] == "HAProxy" && query.ContainsKey("backend") && query.ContainsKey("firewall")
            ? (query["firewall"].ToString(), query["backend"].ToString(), query["rangeFrom"].ToString(), query["rangeUntil"].ToString())
            : null;
    }
}
