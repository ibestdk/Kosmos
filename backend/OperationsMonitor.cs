using System.Net.Http.Headers;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class OperationsMonitor(IServiceScopeFactory scopes, IHttpClientFactory clients, IConfiguration config,
    OpenRouterSettings ai, HostHealthStore hostHealth, IHubContext<Updates> hub, ILogger<OperationsMonitor> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(15));
        do
        {
            try
            {
                await RunMonitor(ct);
                using var scope = scopes.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<Store>();
                await OperationsForwarding.Run(db, clients, config, ct);
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogWarning("Operations monitor cycle failed ({ErrorType})", ex.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(ct));
    }

    private async Task RunMonitor(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<Store>();
        var now = DateTimeOffset.UtcNow;
        var bucket = Operations.Minute(now);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(Operations.MonitorLock, ct);

        var sampled = await SampleServices(db, now, bucket, ct);
        await db.SaveChangesAsync(ct);

        var issues = await Operations.PipelineIssues(db, config, now, ct);

        // Self-health watchdog: offline Ingress / NetBird agents (> threshold minutes since last heartbeat)
        var offlineMinutes = Math.Clamp(config.GetValue("KOSMOS_AGENT_OFFLINE_MINUTES", 3), 1, 60);
        var offlineCutoff = now.AddMinutes(-offlineMinutes);
        var offlineNodes = await db.IngressNodes.AsNoTracking()
            .Where(n => n.LastHeartbeatAt > DateTimeOffset.MinValue && n.LastHeartbeatAt < offlineCutoff)
            .Select(n => new { n.Provider, n.NodeName, n.Site, n.LastHeartbeatAt })
            .ToListAsync(ct);
        foreach (var node in offlineNodes)
        {
            issues.Add(new(
                $"agent-offline:{node.Provider}:{node.NodeName}",
                "Agent offline",
                $"Agent '{node.NodeName}' ({node.Provider}, site {node.Site}) has not sent a heartbeat since {node.LastHeartbeatAt:yyyy-MM-dd HH:mm}Z (>{offlineMinutes}m).",
                null));
        }

        // Self-health watchdog: KOSMOS host VM disk & memory pressure
        var hostSnap = hostHealth.GetLatest();
        var diskWarnPct = Math.Clamp(config.GetValue("KOSMOS_HOST_DISK_WARN_PCT", 88), 50, 99);
        var diskCritPct = Math.Clamp(config.GetValue("KOSMOS_HOST_DISK_CRIT_PCT", 94), diskWarnPct, 99);
        var ramWarnPct = Math.Clamp(config.GetValue("KOSMOS_HOST_RAM_WARN_PCT", 92), 50, 99);
        if (hostSnap.DiskTotalGb > 0 && hostSnap.DiskPct >= diskWarnPct)
        {
            var severe = hostSnap.DiskPct >= diskCritPct;
            issues.Add(new(
                severe ? "host-disk-critical" : "host-disk-warning",
                severe ? "KOSMOS host disk critical" : "KOSMOS host disk warning",
                $"KOSMOS host disk ({hostSnap.DiskMount}) is at {hostSnap.DiskPct:0.1}% ({hostSnap.DiskUsedGb:0.1} / {hostSnap.DiskTotalGb:0.1} GiB).",
                null));
        }
        if (hostSnap.RamTotalGb > 0 && hostSnap.RamPct >= ramWarnPct)
        {
            issues.Add(new(
                "host-memory-pressure",
                "KOSMOS host memory pressure",
                $"KOSMOS host RAM is at {hostSnap.RamPct:0.1}% ({hostSnap.RamUsedGb:0.2} / {hostSnap.RamTotalGb:0.2} GiB).",
                null));
        }

        var services = sampled ? await Operations.ServiceSummaries(db, now, ct) : [];
        foreach (var service in services.Where(x => x.AtRisk || x.TargetMissed))
            issues.Add(new($"slo:{service.Id}", "Service SLO at risk", $"{service.Name} ({service.Site}) is consuming its availability budget.", null));

        var schedule = await db.DutyHours.FindAsync([now.Hour], ct);
        var open = db.Incidents.Where(x => !x.Demo && (x.Status == "Open" || x.Status == "In Progress"));
        var canAssign = schedule is not null;
        var unacknowledged = await db.Incidents.FromSqlInterpolated($"""
            SELECT * FROM "Incidents" i
            WHERE NOT i."Demo" AND i."Priority" >= 3 AND i."Status" IN ('Open', 'In Progress')
              AND i."AcknowledgedAt" IS NULL AND
              ((i."DutyDueAt" IS NULL AND {canAssign}) OR (i."DutyDueAt" <= {now} AND i."DutyEscalatedAt" IS NULL))
            ORDER BY i."OpenedAt"
            LIMIT 100 FOR UPDATE SKIP LOCKED
            """).ToListAsync(ct);
        if (schedule is null && await open.AnyAsync(x => x.Priority >= 3 && x.AcknowledgedAt == null && x.DutyDueAt == null, ct))
            issues.Add(new("duty:uncovered", "On-call coverage missing", "An unacknowledged high-priority incident has no configured on-call shift.", null));

        var prefix = $"health:{now:yyyyMMdd}:";
        var existing = await db.OperationsNotices.Where(x => x.Key.StartsWith(prefix)).Select(x => x.Key).ToHashSetAsync(ct);
        foreach (var issue in issues.Where(x => !existing.Contains(prefix + x.Key)))
            db.OperationsNotices.Add(new OperationsNotice { Key = prefix + issue.Key, Kind = issue.Kind, Message = issue.Message, At = now });

        RouteIncidents(db, unacknowledged, schedule, now);
        await NetworkRules.Queue(db, config, now, ct);
        var notices = db.ChangeTracker.Entries<OperationsNotice>().Where(x => x.State == EntityState.Added).Select(x => x.Entity).ToList();
        await Notifications.QueueOperations(db, notices, ct);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);

        if (notices.Count > 0) await hub.Clients.All.SendAsync("changed", cancellationToken: ct);

        var aiRuntime = await ai.Resolve(db, ct);
        if (aiRuntime.AutoTriage)
        {
            var recent = now.AddDays(-1);
            var candidates = await open.Where(x => x.Priority >= 3 && x.OpenedAt >= recent &&
                !db.Analyses.Any(y => y.IncidentId == x.Id) && db.IncidentAlerts.Any(y => y.IncidentId == x.Id))
                .OrderBy(x => x.OpenedAt).Take(10).Select(x => x.Id).ToListAsync(ct);
            foreach (var id in candidates) await AiApi.Queue(id, db, aiRuntime, null, ct);
        }

    }

    private static async Task<bool> SampleServices(Store db, DateTimeOffset now, DateTimeOffset bucket, CancellationToken ct)
    {
        var ids = await db.MonitoredServices.Where(s => !db.ServiceMinutes.Any(x => x.ServiceId == s.Id && x.At == bucket))
            .Select(x => x.Id).ToListAsync(ct);
        if (ids.Count == 0) return false;
        var cutoff = now.AddMinutes(-(double)await Operations.Number(db, "StaleMinutes", 15, ct));
        var rows = await db.ServiceDependencies.Where(x => ids.Contains(x.ServiceId)).Join(db.Assets,
            x => x.AssetId, asset => asset.Id, (dependency, asset) => new { dependency.ServiceId, asset.Status, asset.StatusAt })
            .ToListAsync(ct);
        var dependencies = rows.ToLookup(x => x.ServiceId);
        foreach (var id in ids)
        {
            var current = dependencies[id].Where(x => x.StatusAt >= cutoff && x.StatusAt <= now).ToArray();
            var status = current.Any(x => x.Status == "Problem") ? "Problem" :
                current.Length > 0 && current.Length == dependencies[id].Count() && current.All(x => x.Status == "Healthy") ? "Healthy" : "Unknown";
            db.ServiceMinutes.Add(new ServiceMinute { ServiceId = id, At = bucket, Status = status });
        }
        return true;
    }

    private static void RouteIncidents(Store db, List<Incident> incidents, DutyHour? shift, DateTimeOffset now)
    {
        foreach (var incident in incidents)
        {
            if (incident.DutyDueAt is null && shift is not null)
            {
                incident.Owner ??= shift.Primary;
                incident.DutyEscalation = string.Equals(incident.Owner, shift.Escalation, StringComparison.OrdinalIgnoreCase) ? shift.Primary : shift.Escalation;
                incident.DutyDueAt = now.AddMinutes(shift.EscalateAfter);
                Notice(db, incident, now, "assigned", "Incident awaiting acknowledgement", incident.Owner);
            }
            else if (incident.DutyDueAt <= now)
            {
                incident.DutyEscalatedAt = now;
                Notice(db, incident, now, "escalated", "Incident acknowledgement overdue", incident.DutyEscalation);
            }
        }
    }

    private static void Notice(Store db, Incident incident, DateTimeOffset now, string action, string kind, string? recipient)
    {
        db.OperationsNotices.Add(new OperationsNotice { Key = $"incident:{incident.Id}:{action}", Kind = kind,
            At = now, Recipient = recipient, IncidentId = incident.Id,
            Message = action == "assigned" ? "Open the incident to acknowledge and start triage." : "The incident is still awaiting acknowledgement." });
        db.Activities.Add(new Activity { Entity = "Incident", EntityId = incident.Id.ToString(), Actor = "system",
            Action = kind, Detail = recipient, At = now });
    }
}

internal static class OperationsForwarding
{
    private static bool Destination(IConfiguration config, string prefix, out Uri? uri)
    {
        var valid = Uri.TryCreate(config[prefix + "_URL"], UriKind.Absolute, out uri) && uri.Scheme == Uri.UriSchemeHttps &&
            uri.UserInfo.Length == 0 && uri.Query.Length == 0 && uri.Fragment.Length == 0 && !string.IsNullOrWhiteSpace(config[prefix + "_TOKEN"]) &&
            Ingestion.Required(config["OPERATIONS_INSTANCE_ID"], 80);
        return valid;
    }

    public static bool Enabled(IConfiguration config, string prefix) => Destination(config, prefix, out _);

    public static async Task Run(Store db, IHttpClientFactory clients, IConfiguration config, CancellationToken ct)
    {
        if (Destination(config, "OPERATIONS_AUDIT", out var audit))
            await ForwardAudit(db, clients, config, audit!, ct);
        if (Destination(config, "OPERATIONS_NOTIFY", out var notices))
            await ForwardNotices(db, clients, config, notices!, ct);
    }

    private static async Task ForwardAudit(Store db, IHttpClientFactory clients, IConfiguration config, Uri target, CancellationToken ct)
    {
        var rows = await db.Activities.AsNoTracking().Where(x => !db.AuditReceipts.Any(y => y.ActivityId == x.Id))
            .OrderBy(x => x.Id).Take(100).ToListAsync(ct);
        if (rows.Count == 0) return;
        if (!await Post(clients, target, config["OPERATIONS_AUDIT_TOKEN"]!, new { instance = config["OPERATIONS_INSTANCE_ID"], records = rows }, ct))
            return;
        var now = DateTimeOffset.UtcNow;
        var ids = rows.Select(x => x.Id).ToArray();
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "AuditReceipts" ("ActivityId","At")
            SELECT "Id", {now} FROM "Activities" WHERE "Id" = ANY({ids})
            ON CONFLICT ("ActivityId") DO NOTHING
            """, ct);
    }

    private static async Task ForwardNotices(Store db, IHttpClientFactory clients, IConfiguration config, Uri target, CancellationToken ct)
    {
        var rows = await db.OperationsNotices.Where(x => x.ForwardedAt == null).OrderBy(x => x.At).ThenBy(x => x.Key).Take(50).ToListAsync(ct);
        if (rows.Count == 0) return;
        if (!await Post(clients, target, config["OPERATIONS_NOTIFY_TOKEN"]!, new { instance = config["OPERATIONS_INSTANCE_ID"],
            notices = rows.Select(x => new { x.Key, x.Kind, x.Message, x.Recipient, x.IncidentId, x.At }) }, ct))
            return;
        var now = DateTimeOffset.UtcNow;
        foreach (var row in rows) row.ForwardedAt = now;
        await db.SaveChangesAsync(ct);
    }

    private static async Task<bool> Post(IHttpClientFactory clients, Uri target, string token, object payload, CancellationToken ct)
    {
        try
        {
            using var client = clients.CreateClient("OperationsForwarding");
            using var request = new HttpRequestMessage(HttpMethod.Post, target) { Content = JsonContent.Create(payload) };
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            return response.IsSuccessStatusCode;
        }
        catch (HttpRequestException) { return false; }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return false; }
    }
}
