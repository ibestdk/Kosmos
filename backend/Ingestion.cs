using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public static class Ingestion
{
    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    public sealed record AssetInput(string Id, string Name, string? Group);
    public sealed record MetricsInput(
        double? Cpu,
        double? Ram,
        double? Disk,
        double? NetworkBps,
        double? LatencyMs = null,
        double? PacketLossPct = null,
        string? Probe = null,
        string? Target = null,
        string? SourceKey = null);
    public sealed record SecurityInput(string? RuleId, int? RuleLevel, string? Agent, string? SourceIp, string? DestinationIp, string[]? Mitre);
    public sealed record Event(int SchemaVersion, string ExternalEventId, string SourceInstance, string EventType,
        DateTimeOffset OccurredAt, AssetInput Asset, string? Severity, string? Title, string? Description, string[]? Tags,
        string? SourceUrl, JsonElement? RawPayload, string? CorrelationKey, string? Status, MetricsInput? Metrics, SecurityInput? Security);

    public static void Map(WebApplication app)
    {
        app.MapPost("/api/v1/ingest/noc-snapshot", NocPlatform.IngestSnapshot).RequireRateLimiting("ingress");
        app.MapPost("/api/v1/ingest/{route}", Accept).RequireRateLimiting("ingress");
    }

    private static async Task<IResult> Accept(string route, Event e, HttpContext c, Store db, IngressQuota quota, CancellationToken ct)
    {
        var key = c.Request.Headers["X-Ingestion-Key"].ToString();
        if (key.Length != 64 || key.Any(x => !char.IsAsciiHexDigit(x))) return Results.Unauthorized();
        var integration = await db.Integrations.AsNoTracking().SingleOrDefaultAsync(x => x.KeyHash == Hash(key), ct);
        if (integration is null) return Results.Unauthorized();
        if (!quota.Allow(integration.Id)) return Results.StatusCode(429);
        var validRoute = route switch
        {
            "zabbix" => integration.Source == route && e.EventType is "problem" or "recovery",
            "wazuh" => integration.Source == route && e.EventType == "alert",
            "heartbeat" or "metrics" => route == e.EventType,
            _ => false
        };
        var now = DateTimeOffset.UtcNow;
        if (!validRoute || e.SchemaVersion != 1 || e.SourceInstance != integration.Instance ||
            !Required(e.ExternalEventId, 200) || e.Asset is null || !Required(e.Asset.Id, 200) || !Required(e.Asset.Name, 200) ||
            e.OccurredAt == default || e.OccurredAt > now.AddMinutes(5) || e.Asset.Group?.Length > 100 ||
            e.Tags?.Length > 32 || e.Tags?.Any(t => !Required(t, 80)) == true ||
            e.Description?.Length > 4000 || e.Title?.Length > 240 || e.SourceUrl?.Length > 2000 ||
            e.CorrelationKey?.Length > 240 || e.Severity?.Length > 32 ||
            (e.EventType is "problem" or "recovery" && !Required(e.CorrelationKey, 240)) ||
            (e.EventType is "problem" or "alert" && !Required(e.Title, 240)) ||
            (e.EventType == "heartbeat" && e.Status is not ("Healthy" or "Problem" or "Unknown")) ||
            (e.EventType == "metrics" && !ValidMetrics(e.Metrics)) ||
            e.Security is { } s && (s.RuleId?.Length > 100 || s.Agent?.Length > 200 || s.SourceIp?.Length > 64 ||
                s.DestinationIp?.Length > 64 || s.Mitre?.Length > 32 || s.Mitre?.Any(x => !Required(x, 24)) == true))
            return Results.BadRequest(new { error = "Invalid v1 envelope or event type for this integration." });

        e = e with
        {
            OccurredAt = e.OccurredAt.ToUniversalTime(),
            Title = SafeData.Text(e.Title),
            Description = SafeData.Text(e.Description),
            SourceUrl = SafeData.SourceLink(e.SourceUrl, integration.SourceBaseUrl),
            RawPayload = SafeData.Redact(e.RawPayload)
        };
        var payload = JsonSerializer.Serialize(e, Json);
        var id = Guid.NewGuid();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var updated = await db.Integrations.Where(x => x.Id == integration.Id && x.KeyHash == integration.KeyHash)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.LastReceived, x => x.LastReceived > now ? x.LastReceived : now), ct);
        if (updated == 0) return Results.Unauthorized();
        var inserted = await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "Deliveries" ("Id","IntegrationId","ExternalEventId","EventType","Payload","OccurredAt","ReceivedAt","DueAt","State","Attempts")
            VALUES ({id},{integration.Id},{e.ExternalEventId},{e.EventType},{payload},{e.OccurredAt},{now},{now},'Queued',0)
            ON CONFLICT ("IntegrationId","ExternalEventId","EventType") DO NOTHING
            """, ct);
        if (inserted == 0)
            id = await db.Deliveries.Where(x => x.IntegrationId == integration.Id && x.ExternalEventId == e.ExternalEventId &&
                x.EventType == e.EventType).Select(x => x.Id).SingleAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Json(new { deliveryId = id, duplicate = inserted == 0 }, statusCode: inserted == 0 ? 200 : 202);
    }

    private static bool FiniteInRange(double? value, double min, double max) =>
        value is null || (double.IsFinite(value.Value) && value.Value >= min && value.Value <= max);

    private static bool OptionalText(string? value, int maxLength) =>
        value is null || value.Trim().Length <= maxLength;

    internal static string? CleanProvenance(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static bool ValidMetrics(MetricsInput? m) => m is not null
        && (m.Cpu.HasValue || m.Ram.HasValue || m.Disk.HasValue || m.NetworkBps.HasValue || m.LatencyMs.HasValue || m.PacketLossPct.HasValue)
        && FiniteInRange(m.Cpu, 0, 100) && FiniteInRange(m.Ram, 0, 100)
        && FiniteInRange(m.Disk, 0, 100) && FiniteInRange(m.NetworkBps, 0, 1e15)
        && FiniteInRange(m.LatencyMs, 0, 600_000) && FiniteInRange(m.PacketLossPct, 0, 100)
        && OptionalText(m.Probe, 128) && OptionalText(m.Target, 200) && OptionalText(m.SourceKey, 240);

    internal static bool Required(string? s, int length) => !string.IsNullOrWhiteSpace(s) && s.Length <= length;
    internal static string Hash(string key) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)));
    internal static string NewKey() => Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
}

public sealed class IngressQuota
{
    private readonly Dictionary<Guid, int> counts = [];
    private long minute;
    public bool Allow(Guid integration)
    {
        lock (counts)
        {
            var current = DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 60;
            if (current != minute) { minute = current; counts.Clear(); }
            var count = counts.GetValueOrDefault(integration);
            if (count >= 300) return false;
            counts[integration] = count + 1;
            return true;
        }
    }
}

public static partial class SafeData
{
    [GeneratedRegex(@"(?i)(authorization|password|passwd|api[ _-]?key|secret|(?:access|refresh|id)[ _-]?token|cookie)\s*[:=]\s*(""[^""]*""|bearer\s+\S+|\S+)", RegexOptions.CultureInvariant)]
    private static partial Regex Secrets();

    [GeneratedRegex(@"(?i)\bBearer\s+[a-z0-9_\-.+/=]+|\beyJ[a-z0-9_\-]+\.[a-z0-9_\-]+\.[a-z0-9_\-]+", RegexOptions.CultureInvariant)]
    private static partial Regex Tokens();

    public static string? Text(string? value) => value is null ? null : Tokens().Replace(Secrets().Replace(value, "$1=[REDACTED]"), "[REDACTED]");

    public static JsonElement? Redact(JsonElement? value)
    {
        if (!value.HasValue || value.Value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined) return null;
        var node = JsonNode.Parse(value.Value.GetRawText());
        return JsonSerializer.SerializeToElement(Clean(node));
    }

    private static JsonNode? Clean(JsonNode? node)
    {
        if (node is JsonObject obj)
        {
            foreach (var (key, value) in obj.ToArray())
            {
                if (new[] { "password", "passwd", "secret", "token", "authorization", "cookie", "apikey", "privatekey" }
                    .Any(x => key.Replace("_", "").Replace("-", "").Contains(x, StringComparison.OrdinalIgnoreCase)))
                    obj[key] = "[REDACTED]";
                else
                {
                    var clean = Clean(value);
                    if (!ReferenceEquals(clean, value)) obj[key] = clean;
                }
            }
        }
        if (node is JsonArray array)
            for (var i = 0; i < array.Count; i++)
            {
                var clean = Clean(array[i]);
                if (!ReferenceEquals(clean, array[i])) array[i] = clean;
            }
        if (node is JsonValue leaf && leaf.TryGetValue<string>(out var s)) return JsonValue.Create(Text(s));
        return node;
    }

    public static bool WebUri(string? value, out Uri uri)
    {
        if (Uri.TryCreate(value, UriKind.Absolute, out var parsed) &&
            parsed.Scheme is "https" or "http" && parsed.UserInfo.Length == 0)
        {
            uri = parsed;
            return true;
        }
        uri = null!;
        return false;
    }

    public static string? SourceLink(string? value, string? root) =>
        WebUri(value, out var link) && WebUri(root, out var trusted) &&
        link.Scheme == trusted.Scheme && link.IdnHost == trusted.IdnHost && link.Port == trusted.Port
            ? link.AbsoluteUri : null;
}

public sealed class DeliveryWorker(IServiceScopeFactory factory, IHubContext<Updates> hub, ILogger<DeliveryWorker> log)
    : BackgroundService
{
    private const string Lock = "SELECT pg_advisory_xact_lock(712904012)";

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                if (await Process(stoppingToken))
                {
                    await hub.Clients.All.SendAsync("changed", stoppingToken);
                    continue;
                }
            }
            catch (Exception e) when (!stoppingToken.IsCancellationRequested)
            {
                log.LogWarning("Delivery worker unavailable ({ErrorType})", e.GetType().Name);
            }
            await Task.Delay(600, stoppingToken);
        }
    }

    private async Task<bool> Process(CancellationToken ct)
    {
        await using var scope = factory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<Store>();
        var now = DateTimeOffset.UtcNow;
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(Lock, ct);
        var job = await db.Deliveries.Where(x => x.State == "Queued" && x.DueAt <= now)
            .OrderBy(x => x.DueAt).ThenBy(x => x.ReceivedAt).FirstOrDefaultAsync(ct);
        if (job is null) return false;
        await tx.CreateSavepointAsync("delivery", ct);
        try
        {
            var integration = await db.Integrations.SingleAsync(x => x.Id == job.IntegrationId, ct);
            var e = JsonSerializer.Deserialize<Ingestion.Event>(job.Payload, Ingestion.Json)!;
            await Apply(db, integration, job, e, ct);
            integration.LastProcessed = now;
            job.State = "Processed";
            job.Attempts++;
            await db.SaveChangesAsync(ct);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            await tx.RollbackToSavepointAsync("delivery", ct);
            db.ChangeTracker.Clear();
            job = await db.Deliveries.SingleAsync(x => x.Id == job.Id, ct);
            job.Attempts++;
            job.Error = ex.GetType().Name;
            job.DueAt = now.AddSeconds(Math.Pow(2, job.Attempts));
            if (job.Attempts >= 5) job.State = "Failed";
            await db.SaveChangesAsync(ct);
            log.LogWarning("Delivery {DeliveryId} attempt {Attempts} failed ({ErrorType})", job.Id, job.Attempts, job.Error);
        }
        await tx.CommitAsync(ct);
        return true;
    }

    private static async Task Apply(Store db, Integration integration, Delivery job, Ingestion.Event e, CancellationToken ct)
    {
        var identity = await db.Identities.SingleOrDefaultAsync(x => x.Site == integration.Site && x.Source == integration.Source &&
            x.Instance == integration.Instance && x.ExternalId == e.Asset.Id, ct);
        Asset asset;
        if (identity is null)
        {
            asset = new Asset { Id = Guid.NewGuid(), Site = integration.Site, Environment = integration.Environment, Demo = integration.Demo };
            identity = new AssetIdentity { Id = Guid.NewGuid(), AssetId = asset.Id, Site = asset.Site,
                Source = integration.Source, Instance = integration.Instance, ExternalId = e.Asset.Id };
            db.Assets.Add(asset);
            db.Identities.Add(identity);
        }
        else asset = await db.Assets.SingleAsync(x => x.Id == identity.AssetId, ct);

        if (asset.LastSeen <= e.OccurredAt)
        {
            asset.LastSeen = e.OccurredAt;
            asset.Name = e.Asset.Name;
            asset.Group = e.Asset.Group ?? asset.Group;
            asset.Tags = e.Tags ?? asset.Tags;
        }
        job.AssetId = asset.Id;
        if (e.EventType == "heartbeat")
        {
            if (asset.StatusAt is null || e.OccurredAt > asset.StatusAt)
            {
                asset.Status = e.Status!;
                asset.StatusAt = e.OccurredAt;
            }
            return;
        }
        if (e.EventType == "metrics")
        {
            var m = e.Metrics!;
            db.Metrics.Add(new Metric { Id = Guid.NewGuid(), AssetId = asset.Id, OccurredAt = e.OccurredAt,
                Cpu = m.Cpu, Ram = m.Ram, Disk = m.Disk, NetworkBps = m.NetworkBps,
                LatencyMs = m.LatencyMs, PacketLossPct = m.PacketLossPct,
                Probe = Ingestion.CleanProvenance(m.Probe),
                Target = Ingestion.CleanProvenance(m.Target),
                SourceKey = Ingestion.CleanProvenance(m.SourceKey) });
            return;
        }

        var isZabbix = integration.Source == "zabbix";
        var key = isZabbix ? e.CorrelationKey! : e.Security?.RuleId ?? e.CorrelationKey ?? e.ExternalEventId;
        var groupMinutes = await Operations.Number(db, "GroupingMinutes", 15, ct);
        var start = e.OccurredAt.AddMinutes(-(double)groupMinutes);
        var end = e.OccurredAt.AddMinutes((double)groupMinutes);
        var candidates = db.Alerts.Where(x => x.IdentityId == identity.Id && x.GroupKey == key);
        if (!isZabbix) candidates = candidates.Where(x => x.LastSeen >= start && x.FirstSeen <= end);
        var alert = await candidates.OrderByDescending(x => x.LastSeen).FirstOrDefaultAsync(ct);
        var previousSeverity = alert?.Severity;
        if (alert is null)
        {
            alert = new Alert { Id = Guid.NewGuid(), IdentityId = identity.Id, AssetId = asset.Id, Source = integration.Source,
                Site = integration.Site, Demo = integration.Demo, GroupKey = key, FirstSeen = e.OccurredAt, LastSeen = e.OccurredAt,
                GroupingReason = isZabbix ? "Source asset and Zabbix problem ID" : $"Source asset and Wazuh rule within {groupMinutes} minutes" };
            db.Alerts.Add(alert);
        }

        var recovery = e.EventType == "recovery";
        if (!recovery)
        {
            alert.Occurrences++;
            if (alert.Occurrences == 1 || e.OccurredAt >= alert.LastSeen)
            {
                alert.Title = e.Title!;
                alert.Description = e.Description;
                alert.OriginalSeverity = e.Severity ?? e.Security?.RuleLevel?.ToString() ?? "Unknown";
                var mapped = await Operations.Number(db, "Severity:" + integration.Source + ":" + alert.OriginalSeverity, -1, ct);
                alert.Severity = mapped is >= 0 and <= 4 ? (int)mapped : Normalize(alert.OriginalSeverity, e.Security?.RuleLevel);
                alert.RuleId = e.Security?.RuleId;
                alert.RuleLevel = e.Security?.RuleLevel;
                alert.Agent = e.Security?.Agent;
                alert.SourceIp = e.Security?.SourceIp;
                alert.DestinationIp = e.Security?.DestinationIp;
                alert.Mitre = e.Security?.Mitre ?? [];
                alert.SourceUrl = e.SourceUrl;
            }
        }
        else if (alert.Title.Length == 0) alert.Title = e.Title ?? "Recovered Zabbix problem";
        if (e.OccurredAt < alert.FirstSeen) alert.FirstSeen = e.OccurredAt;
        if (e.OccurredAt > alert.LastSeen) alert.LastSeen = e.OccurredAt;
        if (e.OccurredAt > alert.StateAt || (recovery && e.OccurredAt == alert.StateAt))
        {
            alert.StateAt = e.OccurredAt;
            alert.SourceStatus = recovery ? "Recovered" : "Active";
        }
        job.AlertId = alert.Id;
        var suppressedByMaintenance = false;
        if (!recovery && alert.SourceStatus == "Active")
        {
            var mw = await NocPlatform.FindActiveMaintenanceAsync(db, integration.Site, asset.Name, e.OccurredAt, ct);
            if (mw is not null)
            {
                suppressedByMaintenance = true;
                alert.TeamStatus = "Suppressed";
                var reason = $"Maintenance window: {mw.Title}";
                alert.GroupingReason = reason.Length <= 200 ? reason : reason[..200];
            }
        }
        if (!suppressedByMaintenance && !alert.Demo && !recovery && alert.SourceStatus == "Active" && (previousSeverity is null || alert.Severity > previousSeverity))
            await Notifications.QueueAlerts(db, alert, ct);
    }

    private static int Normalize(string severity, int? level) => level switch
    {
        >= 13 => 4, >= 10 => 3, >= 7 => 2, >= 4 => 1, >= 0 => 0,
        _ => severity.ToLowerInvariant() switch
        {
            "critical" or "disaster" or "5" => 4,
            "high" or "4" => 3, "medium" or "average" or "3" => 2,
            "low" or "warning" or "2" => 1, _ => 0
        }
    };
}
