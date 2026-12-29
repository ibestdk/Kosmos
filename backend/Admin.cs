using System.Security.Claims;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public static partial class Operations
{
    public sealed record IntegrationInput(string Name, string Source, string Instance, string Site, string? SourceBaseUrl, bool Demo);
    public sealed record UserInput(string Username, string Password, string Role);
    public sealed record UserEdit(string Role);
    public sealed record SettingInput(string Key, decimal Value);
    public sealed record LinkInput(Guid TargetAssetId);
    public sealed record SiteInput(string Name, string Environment);

    private static void MapAdmin(RouteGroupBuilder admin)
    {
        AuthAudit.Map(admin);
        OpenRouterSettings.Map(admin);
        Notifications.Map(admin);
        admin.MapGet("/audit", ActivityAudit);
        admin.MapGet("/integrations", Integrations);
        admin.MapGet("/integrations/syslog-status", async (Store db, IConfiguration config, CancellationToken ct) =>
        {
            var enabled = config.GetValue<bool>("OPNSENSE_SYSLOG_ENABLED");
            var firewall = config["OPNSENSE_SYSLOG_FIREWALL"]?.Trim();
            var lastReceived = enabled && !string.IsNullOrEmpty(firewall)
                ? await db.FirewallEvents.Where(row => row.Firewall == firewall).OrderByDescending(row => row.ReceivedAt)
                    .Select(row => (DateTimeOffset?)row.ReceivedAt).FirstOrDefaultAsync(ct)
                : null;
            return Results.Ok(new { enabled, lastReceived });
        });
        admin.MapGet("/integrations/openvpn-status", async (OpenVpnAudit vpn) => Results.Ok(await vpn.Status()));
        admin.MapPost("/integrations", AddIntegration);
        admin.MapPost("/integrations/{id:guid}/credential/{action}", Credential);
        admin.MapGet("/jobs", Jobs);
        admin.MapPost("/jobs/{id:guid}/retry", Retry);
        admin.MapGet("/sites", async (Store db, CancellationToken ct) => await db.Sites.OrderBy(x => x.Name).ToListAsync(ct));
        admin.MapPost("/sites", AddSite);
        admin.MapGet("/users", Users);
        admin.MapPost("/users", AddUser);
        admin.MapPost("/users/{id}/role", EditUser);
        admin.MapGet("/settings", async (Store db, CancellationToken ct) => await db.Settings.OrderBy(x => x.Key).ToListAsync(ct));
        admin.MapPost("/settings", SetSetting);
        admin.MapDelete("/demo", ResetDemo);
    }

    private static async Task<IResult> ActivityAudit(Store db, string? entity, string? actor, string? action,
        DateTimeOffset? after, DateTimeOffset? before, int? page, CancellationToken ct)
    {
        if (entity?.Length > 128 || actor?.Length > 256 || action?.Length > 256 || after.HasValue != before.HasValue ||
            (after is { } start && before is { } end && (start >= end || end - start > TimeSpan.FromDays(90))))
            return Results.BadRequest(new { error = "Choose a valid UTC range of at most 90 days and check the audit filters." });
        var rows = db.Activities.AsNoTracking().Where(x => x.Entity != "Authentication");
        if (!string.IsNullOrEmpty(entity)) rows = rows.Where(x => x.Entity == entity);
        if (!string.IsNullOrEmpty(actor)) rows = rows.Where(x => x.Actor == actor);
        if (!string.IsNullOrEmpty(action)) rows = rows.Where(x => x.Action == action);
        if (after.HasValue && before.HasValue)
        {
            var from = after.Value.ToUniversalTime();
            var until = before.Value.ToUniversalTime();
            rows = rows.Where(x => x.At >= from && x.At < until);
        }
        return await Page(rows.OrderByDescending(x => x.At).ThenByDescending(x => x.Id), page, ct);
    }

    private static async Task<IResult> Integrations(Store db, CancellationToken ct)
    {
        var serverVersion = IngressAgentRunner.AgentVersion;
        var rows = await db.Integrations
            .OrderBy(x => x.Name)
            .Select(x => new
            {
                x.Id,
                x.Name,
                x.Source,
                x.Instance,
                x.Site,
                x.Environment,
                x.SourceBaseUrl,
                x.LastReceived,
                x.LastProcessed,
                x.Demo,
                keyActive = x.KeyHash != null,
                failures = db.Deliveries.Count(j => j.IntegrationId == x.Id && j.State == "Failed"),
            })
            .ToListAsync(ct);

        var nodes = await db.IngressNodes.AsNoTracking()
            .OrderByDescending(n => n.LastHeartbeatAt)
            .ToListAsync(ct);
        var nodesByIntegration = nodes.GroupBy(n => n.IntegrationId).ToDictionary(g => g.Key, g => g.ToList());
        var now = DateTimeOffset.UtcNow;

        var enriched = rows.Select(x =>
        {
            nodesByIntegration.TryGetValue(x.Id, out var linked);
            linked ??= [];
            var agentNodes = linked.Select(n =>
            {
                var av = string.IsNullOrWhiteSpace(n.AgentVersion) ? null : n.AgentVersion.Trim();
                var offline = now - n.LastHeartbeatAt > TimeSpan.FromMinutes(3);
                return new
                {
                    nodeName = n.NodeName,
                    provider = n.Provider,
                    agentVersion = av,
                    productVersion = string.IsNullOrWhiteSpace(n.Version) ? null : n.Version.Trim(),
                    status = offline ? "Offline" : n.Status,
                    lastHeartbeatAt = n.LastHeartbeatAt,
                    routeCount = n.RouteCount,
                    updateAvailable = av is not null && !string.Equals(av, serverVersion, StringComparison.OrdinalIgnoreCase),
                };
            }).ToArray();

            var primaryVersion = agentNodes.Select(n => n.agentVersion).FirstOrDefault(v => !string.IsNullOrWhiteSpace(v));
            var updateAvailable = agentNodes.Any(n => n.updateAvailable);

            return new
            {
                x.Id,
                x.Name,
                x.Source,
                x.Instance,
                x.Site,
                x.Environment,
                x.SourceBaseUrl,
                x.LastReceived,
                x.LastProcessed,
                x.Demo,
                x.keyActive,
                x.failures,
                serverVersion,
                agentVersion = primaryVersion,
                updateAvailable,
                agentNodes,
            };
        }).ToList();

        return Results.Ok(enriched);
    }

    private static async Task<IResult> AddIntegration(IntegrationInput input, Store db, HttpContext c, CancellationToken ct)
    {
        if (!Ingestion.Required(input.Name, 100) || !Ingestion.Required(input.Instance, 100) ||
            !Ingestion.Required(input.Site, 100) || input.Source is not ("zabbix" or "wazuh" or "traefik" or "npm" or "k3s" or "netbird-router" or "application") ||
            input.SourceBaseUrl is not null && (input.SourceBaseUrl.Length > 2000 || !SafeData.WebUri(input.SourceBaseUrl, out _)) ||
            input.Demo != input.Site.StartsWith("demo-", StringComparison.Ordinal) ||
            input.Demo != input.Instance.StartsWith("demo-", StringComparison.Ordinal)) return Results.BadRequest();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904012)", ct);
        var site = await db.Sites.FindAsync([input.Site], ct);
        if (site is null) return Results.BadRequest(new { error = "Create the site first." });
        if (await db.Integrations.AnyAsync(x => x.Source == input.Source && x.Instance == input.Instance && x.Site == input.Site, ct))
            return Results.Conflict(new { error = "An integration already owns this source, instance and site." });
        var key = Ingestion.NewKey();
        var integration = new Integration { Id = Guid.NewGuid(), Name = input.Name, Source = input.Source, Instance = input.Instance,
            Site = site.Name, Environment = site.Environment, SourceBaseUrl = input.SourceBaseUrl, KeyHash = Ingestion.Hash(key), Demo = input.Demo };
        db.Integrations.Add(integration);
        Record(db, c, "Integration", integration.Id, "Created", input.Source);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Ok(new { integration.Id, key });
    }

    private static async Task<IResult> Credential(Guid id, string action, Store db, HttpContext c, CancellationToken ct)
    {
        if (action is not ("rotate" or "revoke")) return Results.NotFound();
        var item = await db.Integrations.FindAsync([id], ct);
        if (item is null) return Results.NotFound();
        var key = action == "rotate" ? Ingestion.NewKey() : null;
        item.KeyHash = key is null ? null : Ingestion.Hash(key);
        Record(db, c, "Integration", id, action == "rotate" ? "Key rotated" : "Key revoked", null);
        await db.SaveChangesAsync(ct);
        return key is null ? Results.NoContent() : Results.Ok(new { id, key });
    }

    private static Task<IResult> Jobs(Store db, int? page, string? state, CancellationToken ct) =>
        Page(db.Deliveries.Where(x => x.State == (state ?? "Failed")).OrderByDescending(x => x.ReceivedAt).ThenBy(x => x.Id)
            .Select(x => new { x.Id, x.IntegrationId, x.ExternalEventId, x.EventType, x.State, x.ReceivedAt, x.Attempts, x.Error }), page, ct);

    private static async Task<IResult> Retry(Guid id, Store db, HttpContext c, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var count = await db.Deliveries.Where(x => x.Id == id && x.State == "Failed").ExecuteUpdateAsync(s => s
            .SetProperty(x => x.State, "Queued").SetProperty(x => x.Attempts, 0)
            .SetProperty(x => x.DueAt, DateTimeOffset.UtcNow).SetProperty(x => x.Error, (string?)null), ct);
        if (count == 0) return Results.NotFound();
        Record(db, c, "Delivery", id, "Retry requested", null);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> AddSite(SiteInput input, Store db, HttpContext c, CancellationToken ct)
    {
        if (!Ingestion.Required(input.Name, 100) || !Ingestion.Required(input.Environment, 100)) return Results.BadRequest();
        if (await db.Sites.AnyAsync(x => x.Name == input.Name, ct)) return Results.Conflict();
        db.Sites.Add(new Site { Name = input.Name, Environment = input.Environment });
        Record(db, c, "Site", input.Name, "Created", input.Environment);
        await db.SaveChangesAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> Users(UserManager<IdentityUser> users, Store db, int? page, CancellationToken ct)
    {
        var query = db.Users.OrderBy(x => x.UserName);
        var items = await query.Skip((PageNumber(page) - 1) * 25).Take(25).ToListAsync(ct);
        var rows = new List<object>();
        foreach (var u in items) rows.Add(new { u.Id, u.UserName, roles = await users.GetRolesAsync(u) });
        return Results.Ok(new { items = rows, total = await query.CountAsync(ct), page = PageNumber(page), pageSize = 25 });
    }

    private static async Task<IResult> AddUser(UserInput input, Store db, UserManager<IdentityUser> users, HttpContext c, CancellationToken ct)
    {
        if (!Ingestion.Required(input.Username, 100) || !Ingestion.Required(input.Password, 256) || !Bootstrap.Roles.Contains(input.Role))
            return Results.BadRequest();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var user = new IdentityUser(input.Username);
        var created = await users.CreateAsync(user, input.Password);
        if (!created.Succeeded) return Results.BadRequest(new { error = string.Join(" ", created.Errors.Select(x => x.Description)) });
        if (!(await users.AddToRoleAsync(user, input.Role)).Succeeded) return Results.BadRequest();
        Record(db, c, "User", user.Id, "Created", input.Role);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> EditUser(string id, UserEdit input, Store db, UserManager<IdentityUser> users, HttpContext c, CancellationToken ct)
    {
        if (!Bootstrap.Roles.Contains(input.Role) || id == c.User.FindFirstValue(ClaimTypes.NameIdentifier)) return Results.BadRequest();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904011)", ct);
        var user = await users.FindByIdAsync(id);
        if (user is null) return Results.NotFound();
        if ((await users.GetLoginsAsync(user)).Any(x => x.LoginProvider == Authentik.Scheme)) return Results.Conflict(new { error = "Manage this account through Authentik groups." });
        var prior = await users.GetRolesAsync(user);
        if (prior.Contains("Admin") && input.Role != "Admin" && (await users.GetUsersInRoleAsync("Admin")).Count <= 1)
            return Results.Conflict();
        if (!(await users.RemoveFromRolesAsync(user, prior)).Succeeded || !(await users.AddToRoleAsync(user, input.Role)).Succeeded ||
            !(await users.UpdateSecurityStampAsync(user)).Succeeded) return Results.Conflict();
        Record(db, c, "User", id, "Role changed", $"{string.Join(", ", prior)} → {input.Role}");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> SetSetting(SettingInput input, Store db, HttpContext c, CancellationToken ct)
    {
        var valid = input.Key switch
        {
            "GroupingMinutes" => input.Value is >= 1 and <= 1440,
            "StaleMinutes" => input.Value is >= 1 and <= 10080,
            "RawRetentionDays" or "MetricRetentionDays" => input.Value is >= 1 and <= 3650 && decimal.IsInteger(input.Value),
            "AuditRetentionDays" => input.Value is >= 30 and <= 3650 && decimal.IsInteger(input.Value),
            "AiDailyBudget" or "AiMonthlyBudget" => input.Value is >= 0 and <= 100000,
            _ => input.Key is { Length: <= 100 } && (input.Key.StartsWith("Severity:zabbix:") ||
                input.Key.StartsWith("Severity:wazuh:")) && input.Value is >= 0 and <= 4 && decimal.IsInteger(input.Value)
        };
        if (!valid) return Results.BadRequest();
        var value = input.Value.ToString(System.Globalization.CultureInfo.InvariantCulture);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "Settings" ("Key","Value") VALUES ({input.Key},{value})
            ON CONFLICT ("Key") DO UPDATE SET "Value"=EXCLUDED."Value"
            """, ct);
        Record(db, c, "Setting", input.Key, "Updated", value);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> ResetDemo(Store db, HttpContext c, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904012)", ct);
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904013)", ct);
        var demo = await db.Integrations.Where(x => x.Demo).Select(x => x.Id).ToListAsync(ct);
        await db.Integrations.Where(x => x.Demo).ExecuteDeleteAsync(ct);
        await db.Deliveries.Where(x => demo.Contains(x.IntegrationId)).ExecuteDeleteAsync(ct);
        var incidents = db.Incidents.Where(x => x.Demo).Select(x => x.Id);
        var analyses = db.Analyses.Where(x => incidents.Contains(x.IncidentId)).Select(x => x.Id);
        await db.Usage.Where(x => analyses.Contains(x.AnalysisId)).ExecuteDeleteAsync(ct);
        await db.Analyses.Where(x => incidents.Contains(x.IncidentId)).ExecuteDeleteAsync(ct);
        await db.Incidents.Where(x => x.Demo).ExecuteDeleteAsync(ct);
        await db.Alerts.Where(x => x.Demo).ExecuteDeleteAsync(ct);
        var assets = db.Assets.Where(x => x.Demo).Select(x => x.Id);
        await db.Metrics.Where(x => assets.Contains(x.AssetId)).ExecuteDeleteAsync(ct);
        await db.Identities.Where(x => assets.Contains(x.AssetId)).ExecuteDeleteAsync(ct);
        await db.Assets.Where(x => x.Demo).ExecuteDeleteAsync(ct);
        await db.Sites.Where(x => x.Name.StartsWith("demo-")).ExecuteDeleteAsync(ct);
        Record(db, c, "Demo", "demo", "Demo records removed", null);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }
}

public sealed class RetentionWorker(IServiceScopeFactory scopes, ILogger<RetentionWorker> log) : BackgroundService
{
    private const int StandardChunkSize = 10000;
    private const int FirewallChunkSize = 25000;

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        // Give initial startup and health probes breathing room before starting retention sweeps.
        await Task.Delay(TimeSpan.FromSeconds(30), ct);

        while (!ct.IsCancellationRequested)
        {
            var backlogRemaining = false;
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<Store>();
                db.Database.SetCommandTimeout(TimeSpan.FromMinutes(5));

                var now = DateTimeOffset.UtcNow;
                var raw = now.AddDays(-(double)await Operations.Number(db, "RawRetentionDays", 30, ct));
                var metric = now.AddDays(-(double)await Operations.Number(db, "MetricRetentionDays", 30, ct));
                await db.Deliveries.Where(x => x.State == "Processed" && x.ReceivedAt < raw && x.Payload != "{}")
                    .ExecuteUpdateAsync(s => s.SetProperty(x => x.Payload, "{}"), ct);
                await db.Metrics.Where(x => x.OccurredAt < metric).ExecuteDeleteAsync(ct);

                var operationsRetention = now.AddDays(-30);
                var ingressDays = Math.Clamp(
                    int.TryParse(Environment.GetEnvironmentVariable("INGRESS_LOG_RETENTION_DAYS"), out var envIngress) ? envIngress : 30,
                    1, 365);
                var netbirdDays = Math.Clamp(
                    int.TryParse(Environment.GetEnvironmentVariable("NETBIRD_FLOW_RETENTION_DAYS"), out var envNb) ? envNb : 30,
                    1, 365);
                var fwPassedDays = Math.Clamp(
                    int.TryParse(Environment.GetEnvironmentVariable("FIREWALL_PASSED_RETENTION_DAYS"), out var envFwPassed) ? envFwPassed : 3,
                    1, 365);
                var fwRawDays = Math.Clamp(
                    int.TryParse(Environment.GetEnvironmentVariable("FIREWALL_RAW_RETENTION_DAYS"), out var envFwRaw) ? envFwRaw : 14,
                    1, 365);
                var rollupDays = Math.Clamp(
                    int.TryParse(Environment.GetEnvironmentVariable("FIREWALL_ROLLUP_RETENTION_DAYS"), out var envRollup) ? envRollup : 30,
                    7, 365);

                var ingressCutoff = now.AddDays(-ingressDays);
                var netbirdCutoff = now.AddDays(-netbirdDays);
                var fwPassedCutoff = now.AddDays(-fwPassedDays);
                var fwRawCutoff = now.AddDays(-fwRawDays);
                var rollupCutoff = now.AddDays(-rollupDays);

                await db.ServiceMinutes.Where(x => x.At < operationsRetention).ExecuteDeleteAsync(ct);
                await db.NotificationDeliveries.Where(x => x.CreatedAt < operationsRetention).ExecuteDeleteAsync(ct);
                await db.OperationsNotices.Where(x => x.At < operationsRetention).ExecuteDeleteAsync(ct);
                await db.ApplicationTraceEvents.Where(x => x.ReceivedAt < ingressCutoff).ExecuteDeleteAsync(ct);
                await DeleteInChunksAsync(db, "TrafficTraceEvents", ingressCutoff, ct);
                await DeleteInChunksAsync(db, "NetBirdFlowEvents", netbirdCutoff, ct);
                await db.NetBirdManagementEvents.Where(x => x.OccurredAt < now.AddDays(-90)).ExecuteDeleteAsync(ct);
                await db.NetBirdResourceDnsCache.Where(x => x.LastSeenAt < netbirdCutoff).ExecuteDeleteAsync(ct);
                await db.FirewallHourlyRollups.Where(x => x.BucketHour < rollupCutoff).ExecuteDeleteAsync(ct);
                await db.FirewallSourceIpHourly.Where(x => x.BucketHour < rollupCutoff).ExecuteDeleteAsync(ct);
                await db.FirewallDestHourly.Where(x => x.BucketHour < rollupCutoff).ExecuteDeleteAsync(ct);
                await db.FirewallRollupHours.Where(x => x.BucketHour < rollupCutoff).ExecuteDeleteAsync(ct);

                // Tiered chunked FirewallEvents retention:
                // 1) High-volume routine Firewall/Passed packets (typically ~88% of rows): short retention (default 3d)
                // 2) Firewall/Blocked + Dns logs: medium retention (default 14d)
                // 3) Security/audit/proxy/gateway events (Suricata, HAProxy, Audit, Gateway, Kernel, OpenVPN, Configd): full 30d
                var (passedDeleted, passedMore) = await DeleteFirewallChunksAsync(db, "passed", fwPassedCutoff, maxChunks: 60, ct);
                var (rawDeleted, rawMore) = await DeleteFirewallChunksAsync(db, "raw", fwRawCutoff, maxChunks: 40, ct);
                var (opsDeleted, opsMore) = await DeleteFirewallChunksAsync(db, "all", operationsRetention, maxChunks: 40, ct);
                backlogRemaining = passedMore || rawMore || opsMore;

                var totalFwDeleted = passedDeleted + rawDeleted + opsDeleted;
                if (totalFwDeleted > 0)
                {
                    log.LogInformation(
                        "Retention trimmed {Total} FirewallEvents rows (passed={Passed}, raw={Raw}, expired={Expired}, backlog={Backlog})",
                        totalFwDeleted, passedDeleted, rawDeleted, opsDeleted, backlogRemaining);
                }

                await db.UptimeResults.Where(x => x.At < operationsRetention).ExecuteDeleteAsync(ct);
                await db.Database.ExecuteSqlRawAsync("SELECT public.kosmos_expire_audit()", ct);
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogWarning("Retention run failed ({Type})", ex.GetType().Name);
            }

            await Task.Delay(backlogRemaining ? TimeSpan.FromMinutes(10) : TimeSpan.FromHours(1), ct);
        }
    }

    private static async Task DeleteInChunksAsync(Store db, string table, DateTimeOffset cutoff, CancellationToken ct)
    {
        for (var i = 0; i < 20 && !ct.IsCancellationRequested; i++)
        {
            var deleted = table switch
            {
                "TrafficTraceEvents" => await db.Database.ExecuteSqlInterpolatedAsync($"""
                    DELETE FROM "TrafficTraceEvents"
                    WHERE "Id" IN (SELECT "Id" FROM "TrafficTraceEvents" WHERE "ReceivedAt" < {cutoff} ORDER BY "ReceivedAt" ASC LIMIT {StandardChunkSize})
                    """, ct),
                "NetBirdFlowEvents" => await db.Database.ExecuteSqlInterpolatedAsync($"""
                    DELETE FROM "NetBirdFlowEvents"
                    WHERE "Id" IN (SELECT "Id" FROM "NetBirdFlowEvents" WHERE "ReceivedAt" < {cutoff} ORDER BY "ReceivedAt" ASC LIMIT {StandardChunkSize})
                    """, ct),
                _ => 0,
            };
            if (deleted < StandardChunkSize) break;
            await Task.Delay(TimeSpan.FromMilliseconds(150), ct);
        }
    }

    private static async Task<(long Deleted, bool HasMore)> DeleteFirewallChunksAsync(
        Store db,
        string tier,
        DateTimeOffset cutoff,
        int maxChunks,
        CancellationToken ct)
    {
        long total = 0;
        var hasMore = false;
        for (var i = 0; i < maxChunks && !ct.IsCancellationRequested; i++)
        {
            var deleted = tier switch
            {
                "passed" => await db.Database.ExecuteSqlInterpolatedAsync($"""
                    DELETE FROM "FirewallEvents"
                    WHERE "Id" IN (
                        SELECT "Id" FROM "FirewallEvents"
                        WHERE "Kind" = 'Firewall' AND "Action" = 'Passed' AND "ReceivedAt" < {cutoff}
                        ORDER BY "ReceivedAt" ASC
                        LIMIT {FirewallChunkSize}
                    )
                    """, ct),
                "raw" => await db.Database.ExecuteSqlInterpolatedAsync($"""
                    DELETE FROM "FirewallEvents"
                    WHERE "Id" IN (
                        SELECT "Id" FROM "FirewallEvents"
                        WHERE "Kind" IN ('Firewall', 'Dns') AND "ReceivedAt" < {cutoff}
                        ORDER BY "ReceivedAt" ASC
                        LIMIT {FirewallChunkSize}
                    )
                    """, ct),
                _ => await db.Database.ExecuteSqlInterpolatedAsync($"""
                    DELETE FROM "FirewallEvents"
                    WHERE "Id" IN (
                        SELECT "Id" FROM "FirewallEvents"
                        WHERE "ReceivedAt" < {cutoff}
                        ORDER BY "ReceivedAt" ASC
                        LIMIT {FirewallChunkSize}
                    )
                    """, ct),
            };
            total += deleted;
            if (deleted < FirewallChunkSize)
            {
                hasMore = false;
                break;
            }
            hasMore = true;
            await Task.Delay(TimeSpan.FromMilliseconds(200), ct);
        }
        return (total, hasMore);
    }
}
