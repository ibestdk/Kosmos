using System.Net;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class TrafficTraceEvent
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public Guid IntegrationId { get; set; }
    public string EventId { get; set; } = "";
    public DateTimeOffset OccurredAt { get; set; }
    public DateTimeOffset ReceivedAt { get; set; }
    public string RequestId { get; set; } = "";
    public string ClientIp { get; set; } = "";
    public string Host { get; set; } = "";
    public string Router { get; set; } = "";
    public string Service { get; set; } = "";
    public string BackendAddress { get; set; } = "";
    public int Status { get; set; }
    public double DurationMs { get; set; }
    public string Provider { get; set; } = "traefik";
    public string? NodeName { get; set; }
    public string? Method { get; set; }
    public string? Path { get; set; }
    public string? UserAgent { get; set; }
    public double? OriginDurationMs { get; set; }
    public double? OverheadMs { get; set; }
    public string? AttackTag { get; set; }
}

public static class TrafficTrace
{
    public sealed record Input(string EventId, DateTimeOffset OccurredAt, string RequestId,
        string ClientIp, string Host, string Router, string Service, string BackendAddress, int Status, double DurationMs);

    public static void Map(WebApplication app)
    {
        app.MapPost("/api/v1/ingest/traefik", Ingest).RequireRateLimiting("ingress");
        app.MapGet("/api/v1/traffic-trace", Search).RequireAuthorization("Operate");
    }

    private static async Task<IResult> Ingest(Input input, HttpContext context, Store db, IngressQuota quota, CancellationToken ct)
    {
        var key = context.Request.Headers["X-Ingestion-Key"].ToString();
        if (key.Length != 64 || key.Any(c => !char.IsAsciiHexDigit(c))) return Results.Unauthorized();
        var integration = await db.Integrations.AsNoTracking().SingleOrDefaultAsync(
            item => item.KeyHash == Ingestion.Hash(key) && item.Source == "traefik", ct);
        if (integration is null) return Results.Unauthorized();
        if (!quota.Allow(integration.Id)) return Results.StatusCode(429);
        if (!Ingestion.Required(input.EventId, 200) || !Ingestion.Required(input.RequestId, 128) ||
            input.RequestId.Any(c => !(char.IsAsciiLetterOrDigit(c) || c is '_' or '.' or ':' or '-')) ||
            !IPAddress.TryParse(input.ClientIp, out var client) ||
            new[] { input.EventId, input.Host, input.Router, input.Service, input.BackendAddress }.Any(value => value is not null && value.Any(char.IsControl)) ||
            !Ingestion.Required(input.Host, 253) || !Ingestion.Required(input.Router, 128) ||
            !Ingestion.Required(input.Service, 128) || !Ingestion.Required(input.BackendAddress, 255) ||
            !Uri.TryCreate("http://" + input.BackendAddress, UriKind.Absolute, out var backend) ||
            backend.UserInfo.Length != 0 || backend.AbsolutePath != "/" || backend.Query.Length != 0 || backend.Fragment.Length != 0 ||
            input.OccurredAt < DateTimeOffset.UtcNow.AddDays(-30) || input.OccurredAt > DateTimeOffset.UtcNow.AddMinutes(5) ||
            input.Status is < 100 or > 599 || !double.IsFinite(input.DurationMs) || input.DurationMs < 0)
            return Results.BadRequest();
        var now = DateTimeOffset.UtcNow;
        var id = Guid.NewGuid();
        var inserted = await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "TrafficTraceEvents" ("Id", "IntegrationId", "EventId", "OccurredAt", "ReceivedAt", "RequestId",
                "ClientIp", "Host", "Router", "Service", "BackendAddress", "Status", "DurationMs")
            VALUES ({id}, {integration.Id}, {input.EventId}, {input.OccurredAt.ToUniversalTime()}, {now}, {input.RequestId},
                {client.ToString()}, {input.Host}, {input.Router}, {input.Service}, {input.BackendAddress}, {input.Status}, {input.DurationMs})
            ON CONFLICT ("IntegrationId", "EventId") DO NOTHING
            """, ct);
        if (inserted != 0)
            await db.Integrations.Where(x => x.Id == integration.Id && x.KeyHash == integration.KeyHash)
                .ExecuteUpdateAsync(update => update.SetProperty(x => x.LastReceived, now), ct);
        return Results.Json(new { duplicate = inserted == 0 }, statusCode: inserted == 0 ? 200 : 202);
    }

    private static async Task<IResult> Search(Store db, GeoIp geo, string? q, CancellationToken ct)
    {
        if (q?.Length > 253) return Results.BadRequest();
        var start = DateTimeOffset.UtcNow.AddHours(-24);
        var items = db.TrafficTraceEvents.AsNoTracking().Where(x => x.ReceivedAt >= start);
        if (!string.IsNullOrWhiteSpace(q))
            items = items.Where(x => x.RequestId == q || x.ClientIp == q || x.Host == q);
        var rawTraces = await items.OrderByDescending(x => x.ReceivedAt).Take(100).ToListAsync(ct);
        var ids = rawTraces.Select(x => x.RequestId).Distinct().ToArray();
        var rawProxies = await db.FirewallEvents.AsNoTracking()
            .Where(x => x.Kind == "HAProxy" && x.RequestId != null && ids.Contains(x.RequestId) && x.ReceivedAt >= start)
            .OrderByDescending(x => x.ReceivedAt).ToListAsync(ct);
        var integrationIds = rawTraces.Select(x => x.IntegrationId).Distinct().ToArray();
        var bindings = await db.TrafficAssetBindings.AsNoTracking().Where(x => integrationIds.Contains(x.IntegrationId)).ToListAsync(ct);
        var assetIds = bindings.Select(x => x.AssetId).Distinct().ToArray();
        var assets = await db.Assets.AsNoTracking().Where(x => assetIds.Contains(x.Id)).Select(x => new { x.Id, x.Name, x.Site }).ToListAsync(ct);
        var applications = await db.ApplicationTraceEvents.AsNoTracking().Where(x => ids.Contains(x.RequestId) &&
            assetIds.Contains(x.AssetId) && x.ReceivedAt >= start).ToListAsync(ct);
        var traces = rawTraces.Select(x => new
        {
            x.Id, x.IntegrationId, x.EventId, x.OccurredAt, x.ReceivedAt, x.RequestId,
            x.ClientIp, clientCountry = TrafficEvidence.ResolveCountry(geo, x.ClientIp),
            x.Host, x.Router, x.Service, x.BackendAddress, x.Status, x.DurationMs,
        });
        var proxies = rawProxies.Select(x => new
        {
            x.Id, x.ReceivedAt, x.OccurredAt, x.Firewall, x.SourceIp,
            sourceCountry = TrafficEvidence.ResolveCountry(geo, x.SourceIp),
            x.Frontend, x.Backend, x.BackendServer, x.HttpStatus, x.DurationMs, x.RequestId,
        });
        return Results.Ok(new { traces, proxies, bindings, assets, applications });
    }
}
