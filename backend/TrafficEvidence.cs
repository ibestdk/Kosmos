using System.Net;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class TrafficAssetBinding
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public Guid IntegrationId { get; set; }
    public Guid AssetId { get; set; }
    public string BackendAddress { get; set; } = "";
}

public sealed class ApplicationTraceEvent
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public Guid IntegrationId { get; set; }
    public Guid AssetId { get; set; }
    public string EventId { get; set; } = "";
    public string RequestId { get; set; } = "";
    public DateTimeOffset OccurredAt { get; set; }
    public DateTimeOffset ReceivedAt { get; set; }
    public int? Status { get; set; }
}

public static class TrafficEvidence
{
    public sealed record BindingInput(Guid IntegrationId, Guid AssetId, string BackendAddress);
    public sealed record ApplicationInput(string EventId, string RequestId, Guid AssetId, DateTimeOffset OccurredAt, int? Status);

    public static void Map(WebApplication app)
    {
        app.MapGet("/api/v1/traffic-bindings", async (Store db, CancellationToken ct) =>
            Results.Ok(await db.TrafficAssetBindings.AsNoTracking().ToListAsync(ct))).RequireAuthorization("Admin");
        app.MapPost("/api/v1/traffic-bindings", Bind).RequireAuthorization("Admin");
        app.MapDelete("/api/v1/traffic-bindings/{id:guid}", Unbind).RequireAuthorization("Admin");
        app.MapPost("/api/v1/ingest/application-trace", Ingest).RequireRateLimiting("ingress");
        app.MapGet("/api/v1/traffic-countries", Countries).RequireAuthorization("Operate");
    }

    private static async Task<IResult> Bind(BindingInput input, Store db, HttpContext context, CancellationToken ct)
    {
        var integration = await db.Integrations.FindAsync([input.IntegrationId], ct);
        var asset = await db.Assets.FindAsync([input.AssetId], ct);
        if (integration is null || integration.Source != "traefik" || asset is null || integration.Site != asset.Site ||
            !Ingestion.Required(input.BackendAddress, 255) ||
            !Uri.TryCreate("http://" + input.BackendAddress, UriKind.Absolute, out var uri) ||
            uri.UserInfo.Length != 0 || uri.AbsolutePath != "/" || uri.Query.Length != 0 || uri.Fragment.Length != 0)
            return Results.BadRequest();
        if (await db.TrafficAssetBindings.AnyAsync(x => x.IntegrationId == input.IntegrationId && x.BackendAddress == input.BackendAddress, ct))
            return Results.Conflict();
        var binding = new TrafficAssetBinding { IntegrationId = input.IntegrationId, AssetId = input.AssetId, BackendAddress = input.BackendAddress };
        db.TrafficAssetBindings.Add(binding);
        await AuthAudit.Write(context, "session", "Create traffic asset binding", "Success", subject: binding.Id.ToString());
        return Results.Ok(binding);
    }

    private static async Task<IResult> Unbind(Guid id, Store db, HttpContext context, CancellationToken ct)
    {
        var binding = await db.TrafficAssetBindings.FindAsync([id], ct);
        if (binding is null) return Results.NotFound();
        db.TrafficAssetBindings.Remove(binding);
        await AuthAudit.Write(context, "session", "Delete traffic asset binding", "Success", subject: id.ToString());
        return Results.NoContent();
    }

    private static async Task<IResult> Ingest(ApplicationInput input, HttpContext context, Store db, IngressQuota quota, CancellationToken ct)
    {
        var key = context.Request.Headers["X-Ingestion-Key"].ToString();
        if (key.Length != 64 || key.Any(c => !char.IsAsciiHexDigit(c))) return Results.Unauthorized();
        var integration = await db.Integrations.AsNoTracking().SingleOrDefaultAsync(x =>
            x.KeyHash == Ingestion.Hash(key) && x.Source == "application", ct);
        if (integration is null) return Results.Unauthorized();
        if (!quota.Allow(integration.Id)) return Results.StatusCode(429);
        if (!Ingestion.Required(input.EventId, 200) || input.EventId.Any(char.IsControl) ||
            !Ingestion.Required(input.RequestId, 128) || input.RequestId.Any(c => !(char.IsAsciiLetterOrDigit(c) || c is '_' or '.' or ':' or '-')) ||
            input.OccurredAt < DateTimeOffset.UtcNow.AddDays(-30) || input.OccurredAt > DateTimeOffset.UtcNow.AddMinutes(5) ||
            input.Status is < 100 or > 599 ||
            !await db.Assets.AnyAsync(x => x.Id == input.AssetId && x.Site == integration.Site, ct)) return Results.BadRequest();
        var id = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;
        var inserted = await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ApplicationTraceEvents" ("Id","IntegrationId","AssetId","EventId","RequestId","OccurredAt","ReceivedAt","Status")
            VALUES ({id},{integration.Id},{input.AssetId},{input.EventId},{input.RequestId},{input.OccurredAt.ToUniversalTime()},{now},{input.Status})
            ON CONFLICT ("IntegrationId","EventId") DO NOTHING
            """, ct);
        if (inserted != 0)
            await db.Integrations.Where(x => x.Id == integration.Id && x.KeyHash == integration.KeyHash)
                .ExecuteUpdateAsync(update => update.SetProperty(x => x.LastReceived, now), ct);
        return Results.Json(new { duplicate = inserted == 0 }, statusCode: inserted == 0 ? 200 : 202);
    }

    private static async Task<IResult> Countries(Store db, GeoIp geo, string? country, CancellationToken ct)
    {
        if (country is not null && country != "unknown" && (country.Length != 2 || country.Any(c => !char.IsAsciiLetter(c))))
            return Results.BadRequest();
        var start = DateTimeOffset.UtcNow.AddHours(-24);
        var groups = await db.FirewallEvents.AsNoTracking()
            .Where(x => x.Kind == "Firewall" && x.Direction == "in" && x.ReceivedAt >= start)
            .GroupBy(x => x.SourceIp)
            .Select(g => new { ip = g.Key, total = g.LongCount(), blocked = g.LongCount(x => x.Action == "Blocked"), last = g.Max(x => x.ReceivedAt) })
            .OrderByDescending(x => x.total).ThenBy(x => x.ip).Take(10001).ToListAsync(ct);
        var rows = groups.Take(10000).Select(x => new { x.ip, x.total, x.blocked, x.last,
            country = IPAddress.TryParse(x.ip, out var ip) && UptimeProbe.IsPublic(ip) ? geo.CountryCode(ip) : null }).ToList();
        var summaries = rows.GroupBy(x => x.country).Select(g => new { country = g.Key, count = g.Sum(x => x.total), addresses = g.Count() })
            .OrderByDescending(x => x.count).ToList();
        var filtered = rows.Where(x => country is null || (country == "unknown" ? x.country is null : x.country == country.ToUpperInvariant())).ToList();
        return Results.Ok(new { summaries, items = filtered.Take(500), truncated = groups.Count > 10000,
            totalAddresses = filtered.Count, hasDatabase = geo.HasCountryDatabase, dbIpAttribution = geo.CountryUsesDbIp });
    }
}
