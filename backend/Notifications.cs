using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal sealed class Notifications(IDataProtectionProvider protection, IConfiguration config)
{
    internal static readonly string[] Providers = ["Email", "Teams", "Slack", "LINE", "Discord", "Telegram", "GoogleChat", "PagerDuty", "Webhook"];
    internal static readonly string[] EventKinds = ["Alerts", "Incidents", "Health", "Network"];
    private readonly IConfiguration configuration = config;
    private readonly IDataProtector protector = protection.CreateProtector("Kosmos.NotificationDestination.v1");

    public sealed record ChannelInput(string Name, string Provider, string? Target, string? Secret, int MinSeverity, string[] Events);
    public sealed record StateInput(bool Enabled);

    public static void Map(RouteGroupBuilder admin)
    {
        admin.MapGet("/notifications", List);
        admin.MapPost("/notifications", Create);
        admin.MapPut("/notifications/{id:guid}", Update);
        admin.MapPut("/notifications/{id:guid}/state", SetState);
        admin.MapPost("/notifications/{id:guid}/test", Test).RequireRateLimiting("login");
        admin.MapGet("/notifications/deliveries", History);
    }

    private static async Task<IResult> List(Store db, IConfiguration config, CancellationToken ct) =>
        Results.Ok(new
        {
            providers = Providers, smtpReady = NotificationTransport.SmtpConfigured(config),
            channels = await db.NotificationChannels.OrderBy(x => x.Name).Select(x =>
                new { x.Id, x.Name, x.Provider, x.Enabled, x.MinSeverity, x.Events, x.CreatedAt }).ToListAsync(ct)
        });

    private static Task<IResult> Create(ChannelInput input, Store db, Notifications service, HttpContext c, CancellationToken ct) =>
        Save(null, input, db, service, c, ct);

    private static Task<IResult> Update(Guid id, ChannelInput input, Store db, Notifications service, HttpContext c, CancellationToken ct) =>
        Save(id, input, db, service, c, ct);

    private static async Task<IResult> Save(Guid? id, ChannelInput input, Store db, Notifications service, HttpContext c, CancellationToken ct)
    {
        var name = SafeData.Text(input.Name?.Trim());
        if (!Ingestion.Required(name, 120) || !Providers.Contains(input.Provider) || input.MinSeverity is < 0 or > 4 ||
            input.Events is not { Length: >= 1 } || input.Events.Length > EventKinds.Length ||
            input.Events.Any(x => !EventKinds.Contains(x))) return Results.BadRequest();
        var suppliesDestination = !string.IsNullOrWhiteSpace(input.Target) || !string.IsNullOrWhiteSpace(input.Secret);
        if (suppliesDestination && !c.Request.IsHttps)
            return Results.BadRequest(new { error = "Use the HTTPS version of Kosmos to configure a notification destination." });
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904026)", ct);
        var channel = id is { } existingId ? await db.NotificationChannels.FindAsync([existingId], ct) : null;
        if (id.HasValue && channel is null) return Results.NotFound();
        if (channel is null && await db.NotificationChannels.CountAsync(ct) >= 50)
            return Results.Conflict(new { error = "This deployment supports up to 50 notification channels." });
        if (channel is not null && channel.Provider != input.Provider)
            return Results.BadRequest(new { error = "Create another channel to switch providers." });
        var newChannel = channel is null;
        channel ??= new NotificationChannel { Id = Guid.NewGuid(), Provider = input.Provider, CreatedAt = DateTimeOffset.UtcNow };
        if (suppliesDestination || newChannel)
        {
            var destination = new NotificationTransport.Destination(Blank(input.Target), Blank(input.Secret));
            if (!NotificationTransport.Valid(input.Provider, destination, service.configuration))
                return Results.BadRequest(new { error = "Check the destination, credential and host configuration for this provider." });
            channel.ProtectedConfiguration = service.protector.Protect(JsonSerializer.Serialize(destination));
        }
        channel.Name = name!;
        channel.Events = input.Events.Distinct().ToArray();
        channel.MinSeverity = input.MinSeverity;
        if (newChannel) db.NotificationChannels.Add(channel);
        Operations.Record(db, c, "Notification", channel.Id, newChannel ? "Channel created" : "Channel updated", channel.Provider);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Ok(new { channel.Id });
    }

    private static string? Blank(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    internal NotificationTransport.Destination? Destination(NotificationChannel channel)
    {
        try
        {
            return JsonSerializer.Deserialize<NotificationTransport.Destination>(protector.Unprotect(channel.ProtectedConfiguration));
        }
        catch (Exception ex) when (ex is CryptographicException or JsonException) { return null; }
    }

    private static async Task<IResult> SetState(Guid id, StateInput input, Store db, Notifications service, HttpContext c, CancellationToken ct)
    {
        var channel = await db.NotificationChannels.FindAsync([id], ct);
        if (channel is null) return Results.NotFound();
        if (input.Enabled && (service.Destination(channel) is not { } destination ||
            !NotificationTransport.Valid(channel.Provider, destination, service.configuration)))
            return Results.Conflict(new { error = "Configure a valid destination before enabling delivery." });
        channel.Enabled = input.Enabled;
        if (!input.Enabled)
            await db.NotificationDeliveries.Where(x => x.ChannelId == id && x.Status == "Queued" && x.Kind != "Test")
                .ExecuteUpdateAsync(s => s.SetProperty(x => x.Status, "Cancelled"), ct);
        Operations.Record(db, c, "Notification", id, input.Enabled ? "Channel enabled" : "Channel disabled", channel.Provider);
        await db.SaveChangesAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> Test(Guid id, Store db, HttpContext c, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904026)", ct);
        if (!await db.NotificationChannels.AnyAsync(x => x.Id == id, ct)) return Results.NotFound();
        var now = DateTimeOffset.UtcNow;
        if (await db.NotificationDeliveries.AnyAsync(x => x.ChannelId == id && x.Kind == "Test" && x.CreatedAt > now.AddMinutes(-1), ct))
            return Results.StatusCode(429);
        var job = NewDelivery(id, $"test:{Guid.NewGuid()}", "Test", "KOSMOS core notification test", 1, null, now);
        db.NotificationDeliveries.Add(job);
        Operations.Record(db, c, "Notification", id, "Test notification queued", job.Id.ToString());
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Json(new { job.Id }, statusCode: 202);
    }

    private static Task<IResult> History(Store db, int? page, CancellationToken ct) =>
        Operations.Page(db.NotificationDeliveries.Join(db.NotificationChannels, x => x.ChannelId, y => y.Id, (job, channel) =>
            new { job.Id, channel.Name, channel.Provider, job.CreatedAt, job.Kind, job.Status, job.Attempts, job.Error })
            .OrderByDescending(x => x.CreatedAt).ThenBy(x => x.Id), page, ct);

    internal static async Task QueueAlerts(Store db, Alert alert, CancellationToken ct)
    {
        var key = $"alert:{alert.Id}:{alert.Severity}";
        var channels = await db.NotificationChannels.Where(x => x.Enabled && x.MinSeverity <= alert.Severity &&
            x.Events.Contains("Alerts") && !db.NotificationDeliveries.Any(y => y.ChannelId == x.Id && y.EventKey == key))
            .Select(x => x.Id).ToListAsync(ct);
        var severity = new[] { "Informational", "Low", "Medium", "High", "Critical" }[alert.Severity];
        db.NotificationDeliveries.AddRange(channels.Select(id =>
            NewDelivery(id, key, "Alerts", $"KOSMOS core {severity} {alert.Source.ToUpperInvariant()} alert", alert.Severity, alert.Id, DateTimeOffset.UtcNow)));
    }

    internal static async Task QueueOperations(Store db, List<OperationsNotice> notices, CancellationToken ct)
    {
        if (notices.Count == 0) return;
        var channels = await db.NotificationChannels.Where(x => x.Enabled).ToListAsync(ct);
        foreach (var notice in notices)
        {
            var kind = notice.Key.StartsWith("firewall:", StringComparison.Ordinal) ||
                notice.Key.StartsWith(NetworkRules.Prefix, StringComparison.Ordinal) ||
                notice.Key.StartsWith(UptimeWorker.Prefix, StringComparison.Ordinal) ? "Network" :
                notice.IncidentId.HasValue ? "Incidents" : "Health";
            var severity = notice.Severity ?? (kind == "Incidents" ? 3 : 2);
            db.NotificationDeliveries.AddRange(channels.Where(x => x.Events.Contains(kind) &&
                (notice.Severity is null || x.MinSeverity <= severity)).Select(channel =>
                NewDelivery(channel.Id, notice.Key, kind, $"KOSMOS core · {notice.Kind}", severity, notice.IncidentId, notice.At)));
        }
    }

    private static NotificationDelivery NewDelivery(Guid channel, string key, string kind, string text, int severity, Guid? subject, DateTimeOffset now) =>
        new() { Id = Guid.NewGuid(), ChannelId = channel, EventKey = key, Kind = kind, Text = text, Severity = severity,
            SubjectId = subject, CreatedAt = now, DueAt = now };
}

public sealed class NotificationWorker(IServiceScopeFactory scopes, IHttpClientFactory clients, IConfiguration config,
    ILogger<NotificationWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                if (await Process(ct)) continue;
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogWarning("Notification processing failed ({Type})", ex.GetType().Name);
            }
            await Task.Delay(TimeSpan.FromSeconds(3), ct);
        }
    }

    private async Task<bool> Process(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<Store>();
        var notifications = scope.ServiceProvider.GetRequiredService<Notifications>();
        var now = DateTimeOffset.UtcNow;
        if (!await db.NotificationDeliveries.AnyAsync(x => x.Status == "Queued" && x.DueAt <= now, ct)) return false;
        await db.Database.OpenConnectionAsync(ct);
        await using var advisory = db.Database.GetDbConnection().CreateCommand();
        advisory.CommandText = "SELECT pg_try_advisory_lock(712904027)";
        if (await advisory.ExecuteScalarAsync(ct) is not true) return false;
        try
        {
            var job = await db.NotificationDeliveries.Where(x => x.Status == "Queued" && x.DueAt <= now)
                .OrderBy(x => x.DueAt).ThenBy(x => x.Id).FirstOrDefaultAsync(ct);
            if (job is null) return false;
            var channel = await db.NotificationChannels.FindAsync([job.ChannelId], ct);
            if (channel is null || !channel.Enabled && job.Kind != "Test")
            {
                job.Status = "Cancelled";
                await db.SaveChangesAsync(ct);
                return true;
            }
            // Record the attempt before contacting a receiver. A crash can repeat an uncertain send with the same delivery ID.
            job.Attempts++;
            job.DueAt = now.AddSeconds(Math.Min(900, 20 * Math.Pow(2, Math.Min(job.Attempts, 6))));
            if (job.Attempts > 5)
            {
                job.Status = "Failed";
                job.Error ??= "Delivery attempt limit reached.";
                await db.SaveChangesAsync(ct);
                return true;
            }
            await db.SaveChangesAsync(ct);
            var result = notifications.Destination(channel) is { } destination
                ? await NotificationTransport.Send(channel.Provider, destination, job, clients, config, ct)
                : new(false, false, "Destination credential is unavailable.");
            job.Error = result.Error;
            job.Status = result.Sent ? "Delivered" : result.Retry && job.Attempts < 5 ? "Queued" : "Failed";
            await db.SaveChangesAsync(ct);
            return true;
        }
        finally
        {
            advisory.CommandText = "SELECT pg_advisory_unlock(712904027)";
            await advisory.ExecuteScalarAsync(CancellationToken.None);
        }
    }
}
