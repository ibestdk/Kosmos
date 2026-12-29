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
        app.MapGet("/api/v1/traffic-countries/export", ExportCountries).RequireAuthorization("Operate");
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

    private static bool ValidCountry(string? country) => country is null || country == "unknown" ||
        country.Length == 2 && country.All(char.IsAsciiLetter);

    internal static string? ResolveCountry(GeoIp geo, string value) =>
        IPAddress.TryParse(value, out var ip) && UptimeProbe.IsPublic(ip) ? geo.CountryCode(ip) : null;

    private static bool MatchesCountry(string? selected, string? actual) =>
        selected is null || (selected == "unknown" ? actual is null : actual == selected.ToUpperInvariant());

    private sealed record CountryIpSummaryRow(string Ip, long Total, long Blocked, DateTimeOffset Last);

    private static async Task<IResult> Countries(Store db, GeoIp geo, QueryCache cache, FirewallRollupService rollups, string? country, int? page, CancellationToken ct)
    {
        if (!ValidCountry(country) || page is < 1 or > 100000) return Results.BadRequest();
        var pageNumber = page ?? 1;
        var normCountry = country?.ToUpperInvariant() ?? "*";

        var (payload, _) = await cache.GetOrCreateAsync(
            $"traffic:countries:{normCountry}:{pageNumber}",
            async token =>
            {
                var now = DateTimeOffset.UtcNow;
                var start = now.AddHours(-24);
                var (useRollup, rollupStartHour, currentHour) = await rollups.ResolveHybridWindowAsync(db, 24, now, token);

                var stream = useRollup
                    ? db.Database.SqlQuery<CountryIpSummaryRow>($"""
                        WITH combined AS (
                            SELECT "SourceIp" AS ip, "TotalCount" AS total, "BlockedCount" AS blocked, "LastSeenAt" AS last_seen
                            FROM "FirewallSourceIpHourly"
                            WHERE "Kind" = 'Firewall' AND "Direction" = 'in'
                              AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                            UNION ALL
                            SELECT "SourceIp" AS ip,
                                   COUNT(*)::bigint AS total,
                                   COUNT(*) FILTER (WHERE "Action" = 'Blocked')::bigint AS blocked,
                                   MAX("ReceivedAt") AS last_seen
                            FROM "FirewallEvents"
                            WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "ReceivedAt" >= {currentHour}
                            GROUP BY "SourceIp"
                        )
                        SELECT ip AS "Ip", SUM(total)::bigint AS "Total", SUM(blocked)::bigint AS "Blocked", MAX(last_seen) AS "Last"
                        FROM combined
                        GROUP BY ip
                        ORDER BY SUM(total) DESC, ip ASC
                        """).AsAsyncEnumerable()
                    : db.Database.SqlQuery<CountryIpSummaryRow>($"""
                        SELECT "SourceIp" AS "Ip",
                               COUNT(*)::bigint AS "Total",
                               COUNT(*) FILTER (WHERE "Action" = 'Blocked')::bigint AS "Blocked",
                               MAX("ReceivedAt") AS "Last"
                        FROM "FirewallEvents"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in' AND "ReceivedAt" >= {start}
                        GROUP BY "SourceIp"
                        ORDER BY COUNT(*) DESC, "SourceIp" ASC
                        """).AsAsyncEnumerable();

                var summaries = new Dictionary<string, (long Count, int Addresses)>();
                var items = new List<object>();
                var totalAddresses = 0;
                long totalEvents = 0;
                await foreach (var row in stream.WithCancellation(token))
                {
                    totalEvents += row.Total;
                    var code = ResolveCountry(geo, row.Ip);
                    var key = code ?? "unknown";
                    var summary = summaries.GetValueOrDefault(key);
                    summaries[key] = (summary.Count + row.Total, summary.Addresses + 1);
                    if (!MatchesCountry(country, code)) continue;
                    if (totalAddresses >= (pageNumber - 1) * 500 && items.Count < 500)
                    {
                        var details = IPAddress.TryParse(row.Ip, out var parsed) && UptimeProbe.IsPublic(parsed) ? geo.Countries(parsed) : null;
                        items.Add(new { ip = row.Ip, total = row.Total, blocked = row.Blocked, last = row.Last, country = code, countrySources = details });
                    }
                    totalAddresses++;
                }
                object res = new
                {
                    summaries = summaries.Select(x => new { country = x.Key == "unknown" ? null : x.Key, count = x.Value.Count, addresses = x.Value.Addresses }).OrderByDescending(x => x.count).ToList(),
                    items,
                    page = pageNumber,
                    totalAddresses,
                    hasDatabase = geo.HasCountryDatabase,
                    maxMindAttribution = geo.UsesMaxMind,
                    dbIpAttribution = geo.CountryUsesDbIp
                };
                return (res, totalEvents);
            },
            shouldCache: r => r.totalEvents >= 50,
            ct: ct);

        return Results.Ok(payload);
    }

    private static IResult ExportCountries(Store db, GeoIp geo, string? country)
    {
        if (country is null || country == "unknown" || !ValidCountry(country)) return Results.BadRequest();
        if (!geo.HasCountryDatabase) return Results.Conflict(new { error = "GeoIP database is unavailable." });
        var start = DateTimeOffset.UtcNow.AddHours(-24);
        return Results.Stream(async stream =>
        {
            await using var writer = new StreamWriter(stream, new System.Text.UTF8Encoding(false), leaveOpen: true);
            var addresses = db.FirewallEvents.AsNoTracking()
                .Where(x => x.Kind == "Firewall" && x.Direction == "in" && x.ReceivedAt >= start)
                .Select(x => x.SourceIp).Distinct().OrderBy(x => x);
            await foreach (var ip in addresses.AsAsyncEnumerable())
                if (MatchesCountry(country, ResolveCountry(geo, ip))) await writer.WriteLineAsync(ip);
            await writer.FlushAsync();
        }, "text/plain; charset=utf-8", fileDownloadName: "country-ips.txt");
    }
}
