using System.Data;
using System.IO.Compression;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;

namespace Kosmos;

internal static class IngressPlatform
{
    private const long MaxBatchBodyBytes = 1024 * 1024; // 1 MB compressed/raw
    private const long MaxBatchDecompressedBytes = 4 * 1024 * 1024; // 4 MB anti-zip-bomb cap
    private const long MaxSnapshotBodyBytes = 4 * 1024 * 1024; // 4 MB compressed/raw
    private const long MaxSnapshotDecompressedBytes = 12 * 1024 * 1024; // 12 MB anti-zip-bomb cap
    private const int MaxBatchEvents = 500;
    private const int MaxSnapshotRoutes = 4000;
    private const int MaxSnapshotFiles = 4000;

    internal sealed record BatchLogItem(
        string EventId,
        DateTimeOffset OccurredAt,
        string? RequestId,
        string ClientIp,
        string Host,
        string? Method,
        string? Path,
        string? UserAgent,
        string? Router,
        string? Service,
        string? BackendAddress,
        int Status,
        double DurationMs,
        double? OriginDurationMs,
        double? OverheadMs);

    internal sealed record BatchLogInput(
        string Provider,
        string NodeName,
        string? ClusterGroup,
        string? AgentVersion,
        long? SpoolBytes,
        long? DroppedEvents,
        BatchLogItem[] Events);

    internal sealed record SnapshotRouteInput(
        string RouteKey,
        string Name,
        string? ProjectGroup,
        string? SourceFile,
        string? Protocol,
        string[]? Domains,
        string? Rule,
        string[]? EntryPoints,
        string? ServiceName,
        string[]? BackendTargets,
        string[]? Middlewares,
        bool TlsEnabled,
        string? CertResolver,
        DateTimeOffset? CertExpiresAt,
        string? Status,
        string[]? Errors,
        string[]? Warnings,
        int? ReadyEndpoints,
        int? TotalEndpoints);

    internal sealed record SnapshotFileInput(
        string RelativePath,
        string? ProjectGroup,
        string Sha256,
        long SizeBytes,
        bool IsBackupStray,
        bool SyntaxValid,
        string? SyntaxError);

    internal sealed record SnapshotInput(
        string Provider,
        string NodeName,
        string? ClusterGroup,
        string? Version,
        string? AgentVersion,
        int ServiceCount,
        int MiddlewareCount,
        long? SpoolBytes,
        long? DroppedEvents,
        SnapshotRouteInput[]? Routes,
        SnapshotFileInput[]? Files,
        JsonElement? Summary);

    internal sealed record NodePolicyInput(string? ClusterGroup, string? DriftMode);

    public static void Map(WebApplication app)
    {
        app.MapGet("/api/v1/ingest/agent/version", GetAgentVersion).RequireRateLimiting("ingress-batch");
        app.MapPost("/api/v1/ingest/ingress/batch", IngestBatch).RequireRateLimiting("ingress-batch");
        app.MapPost("/api/v1/ingest/ingress/snapshot", IngestSnapshot).RequireRateLimiting("ingress-batch");

        var api = app.MapGroup("/api/v1/ingress").RequireAuthorization("Operate");
        api.MapGet("/fleet", GetFleet);
        api.MapGet("/routes", GetRoutes);
        api.MapGet("/audit", GetAudit);
        api.MapGet("/drift", GetDrift);
        api.MapGet("/logs", GetLogs);
        api.MapPut("/nodes/{id:guid}/policy", UpdateNodePolicy).RequireAuthorization("Admin");
    }

    internal static async Task<(T? Value, IResult? Error)> ReadBoundedJsonAsync<T>(
        HttpContext context,
        long maxRawBytes,
        long maxDecompressedBytes,
        CancellationToken ct)
    {
        var sizeFeature = context.Features.Get<IHttpMaxRequestBodySizeFeature>();
        if (sizeFeature is { IsReadOnly: false })
            sizeFeature.MaxRequestBodySize = maxRawBytes;

        if (context.Request.ContentLength is long len && len > maxRawBytes)
            return (default, Results.StatusCode(413));

        var encoding = context.Request.Headers.ContentEncoding.ToString();
        var isGzip = string.Equals(encoding, "gzip", StringComparison.OrdinalIgnoreCase);

        try
        {
            await using var rawBuffer = new MemoryStream();
            var buffer = new byte[16 * 1024];
            long totalRaw = 0;
            int read;
            while ((read = await context.Request.Body.ReadAsync(buffer, ct)) > 0)
            {
                totalRaw += read;
                if (totalRaw > maxRawBytes) return (default, Results.StatusCode(413));
                rawBuffer.Write(buffer, 0, read);
            }
            rawBuffer.Position = 0;

            Stream jsonStream = rawBuffer;
            MemoryStream? decompressed = null;
            if (isGzip)
            {
                decompressed = new MemoryStream();
                await using var gz = new GZipStream(rawBuffer, CompressionMode.Decompress, leaveOpen: true);
                long totalOut = 0;
                while ((read = await gz.ReadAsync(buffer, ct)) > 0)
                {
                    totalOut += read;
                    if (totalOut > maxDecompressedBytes)
                    {
                        await decompressed.DisposeAsync();
                        return (default, Results.StatusCode(413));
                    }
                    decompressed.Write(buffer, 0, read);
                }
                decompressed.Position = 0;
                jsonStream = decompressed;
            }

            try
            {
                var parsed = await JsonSerializer.DeserializeAsync<T>(jsonStream, Ingestion.Json, ct);
                if (parsed is null) return (default, Results.BadRequest(new { error = "Empty JSON payload." }));
                return (parsed, null);
            }
            finally
            {
                if (decompressed is not null) await decompressed.DisposeAsync();
            }
        }
        catch (InvalidDataException)
        {
            return (default, Results.BadRequest(new { error = "Invalid gzip stream." }));
        }
        catch (JsonException)
        {
            return (default, Results.BadRequest(new { error = "Malformed JSON payload." }));
        }
    }

    internal static async Task<Integration?> AuthenticateIntegrationAsync(
        HttpContext context, Store db, string[] allowedSources, CancellationToken ct)
    {
        var key = context.Request.Headers["X-Ingestion-Key"].ToString();
        if (key.Length != 64 || key.Any(c => !char.IsAsciiHexDigit(c))) return null;
        var hash = Ingestion.Hash(key);
        return await db.Integrations.AsNoTracking()
            .SingleOrDefaultAsync(x => x.KeyHash == hash && allowedSources.Contains(x.Source), ct);
    }

    private static async Task<IResult> GetAgentVersion(
        HttpContext context,
        Store db,
        IConfiguration config,
        CancellationToken ct)
    {
        var integration = await AuthenticateIntegrationAsync(context, db, ["traefik", "npm", "k3s", "netbird-router"], ct);
        if (integration is null) return Results.Unauthorized();

        var version = IngressAgentRunner.AgentVersion;
        var repo = (config["KOSMOS_IMAGE_REPOSITORY"] ?? "ghcr.io/ibestdk/kosmos").Trim().TrimEnd('/');
        return Results.Ok(new
        {
            version,
            imageRepository = repo,
            agentImage = $"{repo}-api:{version}",
            source = integration.Source,
            instance = integration.Instance,
            checkedAt = DateTimeOffset.UtcNow,
        });
    }

    private static async Task<IResult> IngestBatch(
        HttpContext context,
        Store db,
        IHubContext<Updates> hub,
        SignalRThrottle throttle,
        CancellationToken ct)
    {
        var integration = await AuthenticateIntegrationAsync(context, db, ["traefik", "npm", "k3s"], ct);
        if (integration is null) return Results.Unauthorized();

        var (input, error) = await ReadBoundedJsonAsync<BatchLogInput>(context, MaxBatchBodyBytes, MaxBatchDecompressedBytes, ct);
        if (error is not null || input is null) return error ?? Results.BadRequest();

        var provider = (input.Provider ?? integration.Source).Trim().ToLowerInvariant();
        if (provider is not ("traefik" or "npm" or "k3s"))
            return Results.BadRequest(new { error = "Provider must be traefik, npm, or k3s." });
        if (!Ingestion.Required(input.NodeName, 120))
            return Results.BadRequest(new { error = "NodeName is required." });
        if (input.Events is null || input.Events.Length == 0 || input.Events.Length > MaxBatchEvents)
            return Results.BadRequest(new { error = $"Events batch must contain 1..{MaxBatchEvents} entries." });

        var now = DateTimeOffset.UtcNow;
        var nodeName = input.NodeName.Trim();
        var clusterGroup = string.IsNullOrWhiteSpace(input.ClusterGroup) ? $"{provider}-default" : input.ClusterGroup.Trim();

        // Upsert node heartbeat
        var node = await db.IngressNodes.SingleOrDefaultAsync(
            n => n.IntegrationId == integration.Id && n.Provider == provider && n.NodeName == nodeName, ct);
        if (node is null)
        {
            node = new IngressNode
            {
                Id = Guid.CreateVersion7(),
                IntegrationId = integration.Id,
                Site = integration.Site,
                Provider = provider,
                NodeName = nodeName,
                ClusterGroup = clusterGroup,
                DriftMode = provider == "traefik" ? "ActiveActive" : "SplitRole",
                AgentVersion = (input.AgentVersion ?? "").Trim(),
                Status = "Online",
                LastHeartbeatAt = now,
                SpoolBytes = Math.Max(0, input.SpoolBytes ?? 0),
                DroppedEvents = Math.Max(0, input.DroppedEvents ?? 0),
            };
            db.IngressNodes.Add(node);
        }
        else
        {
            node.LastHeartbeatAt = now;
            node.Status = node.ErrorCount > 0 ? "Degraded" : "Online";
            if (!string.IsNullOrWhiteSpace(input.AgentVersion)) node.AgentVersion = input.AgentVersion.Trim();
            if (input.SpoolBytes.HasValue) node.SpoolBytes = Math.Max(0, input.SpoolBytes.Value);
            if (input.DroppedEvents.HasValue) node.DroppedEvents = Math.Max(0, input.DroppedEvents.Value);
        }

        var accepted = 0;
        var duplicates = 0;
        var rejected = 0;
        var suspicious = 0;

        var seenEventIds = new HashSet<string>(StringComparer.Ordinal);
        var ids = new List<Guid>(input.Events.Length);
        var eventIds = new List<string>(input.Events.Length);
        var occurredAts = new List<DateTimeOffset>(input.Events.Length);
        var requestIds = new List<string>(input.Events.Length);
        var clientIps = new List<string>(input.Events.Length);
        var hosts = new List<string>(input.Events.Length);
        var routers = new List<string>(input.Events.Length);
        var services = new List<string>(input.Events.Length);
        var backends = new List<string>(input.Events.Length);
        var statuses = new List<int>(input.Events.Length);
        var durations = new List<double>(input.Events.Length);
        var methods = new List<string>(input.Events.Length);
        var paths = new List<string>(input.Events.Length);
        var userAgents = new List<string?>(input.Events.Length);
        var originDurations = new List<double?>(input.Events.Length);
        var overheads = new List<double?>(input.Events.Length);
        var attackTags = new List<string?>(input.Events.Length);

        foreach (var item in input.Events)
        {
            if (item is null ||
                !Ingestion.Required(item.EventId, 200) ||
                !IPAddress.TryParse(item.ClientIp?.Trim(), out var client) ||
                !Ingestion.Required(item.Host, 253) ||
                item.Status is < 100 or > 599 ||
                !double.IsFinite(item.DurationMs) || item.DurationMs < 0 ||
                item.OccurredAt < now.AddDays(-35) || item.OccurredAt > now.AddMinutes(5))
            {
                rejected++;
                continue;
            }

            var evId = item.EventId.Trim();
            if (!seenEventIds.Add(evId))
            {
                duplicates++;
                continue;
            }

            var reqId = string.IsNullOrWhiteSpace(item.RequestId)
                ? ""
                : new string(item.RequestId.Trim().Take(128).Where(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '.' or ':' or '-').ToArray());
            var method = string.IsNullOrWhiteSpace(item.Method) ? "GET" : item.Method.Trim().ToUpperInvariant();
            if (method.Length > 16) method = method[..16];
            var path = IngressAuditEngine.SanitizePath(item.Path);
            var ua = string.IsNullOrWhiteSpace(item.UserAgent) ? null : (item.UserAgent.Trim().Length > 256 ? item.UserAgent.Trim()[..256] : item.UserAgent.Trim());
            var router = (item.Router ?? "").Trim();
            if (router.Length > 128) router = router[..128];
            var service = (item.Service ?? "").Trim();
            if (service.Length > 128) service = service[..128];
            var backend = (item.BackendAddress ?? "").Trim();
            if (backend.Length > 255) backend = backend[..255];
            var attackTag = IngressAuditEngine.DetectAttackTag(method, path, ua, item.Status);
            if (attackTag is not null) suspicious++;

            ids.Add(Guid.CreateVersion7());
            eventIds.Add(evId);
            occurredAts.Add(item.OccurredAt.ToUniversalTime());
            requestIds.Add(reqId);
            clientIps.Add(client.ToString());
            hosts.Add(item.Host.Trim().ToLowerInvariant());
            routers.Add(router);
            services.Add(service);
            backends.Add(backend);
            statuses.Add(item.Status);
            durations.Add(item.DurationMs);
            methods.Add(method);
            paths.Add(path);
            userAgents.Add(ua);
            originDurations.Add(item.OriginDurationMs);
            overheads.Add(item.OverheadMs);
            attackTags.Add(attackTag);
        }

        if (ids.Count > 0)
        {
            var conn = (NpgsqlConnection)db.Database.GetDbConnection();
            if (conn.State != ConnectionState.Open) await conn.OpenAsync(ct);

            await using var cmd = conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO "TrafficTraceEvents" (
                    "Id", "IntegrationId", "EventId", "OccurredAt", "ReceivedAt", "RequestId",
                    "ClientIp", "Host", "Router", "Service", "BackendAddress", "Status", "DurationMs",
                    "Provider", "NodeName", "Method", "Path", "UserAgent", "OriginDurationMs", "OverheadMs", "AttackTag"
                )
                SELECT
                    u.id, @integrationId, u.event_id, u.occurred_at, @now, u.request_id,
                    u.client_ip, u.host, u.router, u.service, u.backend_address, u.status, u.duration_ms,
                    @provider, @nodeName, u.method, u.path, u.user_agent, u.origin_duration_ms, u.overhead_ms, u.attack_tag
                FROM unnest(
                    @ids, @eventIds, @occurredAts, @requestIds,
                    @clientIps, @hosts, @routers, @services, @backends, @statuses, @durations,
                    @methods, @paths, @userAgents, @originDurations, @overheads, @attackTags
                ) AS u(
                    id, event_id, occurred_at, request_id,
                    client_ip, host, router, service, backend_address, status, duration_ms,
                    method, path, user_agent, origin_duration_ms, overhead_ms, attack_tag
                )
                ON CONFLICT ("IntegrationId", "EventId") DO NOTHING
                """;
            cmd.Parameters.Add(new NpgsqlParameter("integrationId", NpgsqlDbType.Uuid) { Value = integration.Id });
            cmd.Parameters.Add(new NpgsqlParameter("now", NpgsqlDbType.TimestampTz) { Value = now });
            cmd.Parameters.Add(new NpgsqlParameter("provider", NpgsqlDbType.Text) { Value = provider });
            cmd.Parameters.Add(new NpgsqlParameter("nodeName", NpgsqlDbType.Text) { Value = nodeName });
            cmd.Parameters.Add(new NpgsqlParameter("ids", NpgsqlDbType.Array | NpgsqlDbType.Uuid) { Value = ids.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("eventIds", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = eventIds.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("occurredAts", NpgsqlDbType.Array | NpgsqlDbType.TimestampTz) { Value = occurredAts.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("requestIds", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = requestIds.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("clientIps", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = clientIps.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("hosts", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = hosts.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("routers", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = routers.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("services", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = services.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("backends", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = backends.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("statuses", NpgsqlDbType.Array | NpgsqlDbType.Integer) { Value = statuses.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("durations", NpgsqlDbType.Array | NpgsqlDbType.Double) { Value = durations.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("methods", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = methods.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("paths", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = paths.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("userAgents", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = userAgents.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("originDurations", NpgsqlDbType.Array | NpgsqlDbType.Double) { Value = originDurations.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("overheads", NpgsqlDbType.Array | NpgsqlDbType.Double) { Value = overheads.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("attackTags", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = attackTags.ToArray() });

            var inserted = await cmd.ExecuteNonQueryAsync(ct);
            accepted = inserted;
            duplicates += ids.Count - inserted;
        }

        await db.SaveChangesAsync(ct);
        if (accepted > 0)
        {
            await db.Integrations.Where(x => x.Id == integration.Id)
                .ExecuteUpdateAsync(u => u.SetProperty(x => x.LastReceived, now).SetProperty(x => x.LastProcessed, now), ct);
            await throttle.TrySendAsync(
                hub,
                $"ingress:{provider}:{nodeName}",
                "overview.changed",
                new { source = "ingress", provider, nodeName, accepted, suspicious },
                TimeSpan.FromSeconds(5),
                ct);
        }

        return Results.Ok(new { accepted, duplicates, rejected, suspicious, nodeId = node.Id });
    }

    private static async Task<IResult> IngestSnapshot(
        HttpContext context,
        Store db,
        IHubContext<Updates> hub,
        CancellationToken ct)
    {
        var integration = await AuthenticateIntegrationAsync(context, db, ["traefik", "npm", "k3s"], ct);
        if (integration is null) return Results.Unauthorized();

        var (input, error) = await ReadBoundedJsonAsync<SnapshotInput>(context, MaxSnapshotBodyBytes, MaxSnapshotDecompressedBytes, ct);
        if (error is not null || input is null) return error ?? Results.BadRequest();

        var provider = (input.Provider ?? integration.Source).Trim().ToLowerInvariant();
        if (provider is not ("traefik" or "npm" or "k3s"))
            return Results.BadRequest(new { error = "Provider must be traefik, npm, or k3s." });
        if (!Ingestion.Required(input.NodeName, 120))
            return Results.BadRequest(new { error = "NodeName is required." });

        var rawRoutes = input.Routes ?? [];
        var rawFiles = input.Files ?? [];
        if (rawRoutes.Length > MaxSnapshotRoutes || rawFiles.Length > MaxSnapshotFiles)
            return Results.BadRequest(new { error = "Snapshot exceeds maximum allowed routes or config files." });

        var now = DateTimeOffset.UtcNow;
        var nodeName = input.NodeName.Trim();
        var clusterGroup = string.IsNullOrWhiteSpace(input.ClusterGroup) ? $"{provider}-default" : input.ClusterGroup.Trim();

        await using var tx = await db.Database.BeginTransactionAsync(ct);

        var node = await db.IngressNodes.SingleOrDefaultAsync(
            n => n.IntegrationId == integration.Id && n.Provider == provider && n.NodeName == nodeName, ct);
        if (node is null)
        {
            node = new IngressNode
            {
                Id = Guid.CreateVersion7(),
                IntegrationId = integration.Id,
                Site = integration.Site,
                Provider = provider,
                NodeName = nodeName,
                ClusterGroup = clusterGroup,
                DriftMode = provider == "traefik" ? "ActiveActive" : "SplitRole",
            };
            db.IngressNodes.Add(node);
            await db.SaveChangesAsync(ct);
        }

        // Replace routes for this node cleanly
        await db.IngressRoutes.Where(r => r.NodeId == node.Id).ExecuteDeleteAsync(ct);
        var seenRouteKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var normalizedRoutes = new List<IngressRoute>(rawRoutes.Length);
        foreach (var r in rawRoutes)
        {
            if (r is null || string.IsNullOrWhiteSpace(r.RouteKey) || !seenRouteKeys.Add(r.RouteKey.Trim())) continue;
            var domains = (r.Domains is { Length: > 0 } ? r.Domains : IngressAuditEngine.ExtractDomainsFromRule(r.Rule))
                .Where(d => !string.IsNullOrWhiteSpace(d))
                .Select(d => d.Trim().ToLowerInvariant())
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .OrderBy(d => d, StringComparer.Ordinal)
                .ToArray();
            var errors = (r.Errors ?? []).Where(x => !string.IsNullOrWhiteSpace(x)).Select(x => x.Trim()).ToArray();
            var warnings = (r.Warnings ?? []).Where(x => !string.IsNullOrWhiteSpace(x)).Select(x => x.Trim()).ToArray();
            var backends = (r.BackendTargets ?? []).Where(x => !string.IsNullOrWhiteSpace(x)).Select(x => x.Trim()).Distinct().OrderBy(x => x).ToArray();
            var middlewares = (r.Middlewares ?? []).Where(x => !string.IsNullOrWhiteSpace(x)).Select(x => x.Trim()).Distinct().OrderBy(x => x).ToArray();
            var entryPoints = (r.EntryPoints ?? []).Where(x => !string.IsNullOrWhiteSpace(x)).Select(x => x.Trim()).Distinct().OrderBy(x => x).ToArray();
            var status = string.IsNullOrWhiteSpace(r.Status)
                ? (errors.Length > 0 ? "Error" : warnings.Length > 0 ? "Warning" : "Enabled")
                : r.Status.Trim();
            var routeHash = IngressAuditEngine.ComputeSha256(
                $"{r.Rule}|{r.ServiceName}|{string.Join(",", backends)}|{string.Join(",", middlewares)}|{string.Join(",", entryPoints)}|{r.TlsEnabled}|{status}");

            normalizedRoutes.Add(new IngressRoute
            {
                Id = Guid.CreateVersion7(),
                NodeId = node.Id,
                Provider = provider,
                RouteKey = r.RouteKey.Trim(),
                Name = string.IsNullOrWhiteSpace(r.Name) ? r.RouteKey.Trim() : r.Name.Trim(),
                ProjectGroup = (r.ProjectGroup ?? "").Trim(),
                SourceFile = (r.SourceFile ?? "").Trim(),
                Protocol = string.IsNullOrWhiteSpace(r.Protocol) ? "http" : r.Protocol.Trim().ToLowerInvariant(),
                Domains = domains,
                Rule = (r.Rule ?? "").Trim(),
                EntryPoints = entryPoints,
                ServiceName = (r.ServiceName ?? "").Trim(),
                BackendTargets = backends,
                Middlewares = middlewares,
                TlsEnabled = r.TlsEnabled,
                CertResolver = (r.CertResolver ?? "").Trim(),
                CertExpiresAt = r.CertExpiresAt?.ToUniversalTime(),
                Status = status,
                Errors = errors,
                Warnings = warnings,
                ReadyEndpoints = r.ReadyEndpoints,
                TotalEndpoints = r.TotalEndpoints,
                ConfigHash = routeHash,
                UpdatedAt = now,
            });
        }
        if (normalizedRoutes.Count > 0) db.IngressRoutes.AddRange(normalizedRoutes);

        // Replace config files for this node cleanly
        await db.IngressConfigFiles.Where(f => f.NodeId == node.Id).ExecuteDeleteAsync(ct);
        var seenPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var normalizedFiles = new List<IngressConfigFile>(rawFiles.Length);
        foreach (var f in rawFiles)
        {
            if (f is null || string.IsNullOrWhiteSpace(f.RelativePath) || !seenPaths.Add(f.RelativePath.Trim())) continue;
            var rel = f.RelativePath.Trim().Replace('\\', '/').TrimStart('/');
            var projectGroup = string.IsNullOrWhiteSpace(f.ProjectGroup)
                ? (rel.Contains('/') ? rel.Split('/')[0] : "root")
                : f.ProjectGroup.Trim();
            normalizedFiles.Add(new IngressConfigFile
            {
                Id = Guid.CreateVersion7(),
                NodeId = node.Id,
                RelativePath = rel,
                ProjectGroup = projectGroup,
                Sha256 = (f.Sha256 ?? "").Trim().ToLowerInvariant(),
                SizeBytes = Math.Max(0, f.SizeBytes),
                IsBackupStray = f.IsBackupStray,
                SyntaxValid = f.SyntaxValid,
                SyntaxError = string.IsNullOrWhiteSpace(f.SyntaxError) ? null : f.SyntaxError.Trim(),
                UpdatedAt = now,
            });
        }
        if (normalizedFiles.Count > 0) db.IngressConfigFiles.AddRange(normalizedFiles);

        var configHash = IngressAuditEngine.ComputeSha256(
            string.Join("\n", normalizedRoutes.OrderBy(r => r.RouteKey).Select(r => $"{r.RouteKey}:{r.ConfigHash}")));
        var fileTreeHash = IngressAuditEngine.ComputeSha256(
            string.Join("\n", normalizedFiles.Where(f => !f.IsBackupStray).OrderBy(f => f.RelativePath).Select(f => $"{f.RelativePath}:{f.Sha256}")));

        node.Version = (input.Version ?? node.Version).Trim();
        node.AgentVersion = (input.AgentVersion ?? node.AgentVersion).Trim();
        node.LastHeartbeatAt = now;
        node.LastSnapshotAt = now;
        node.ConfigHash = configHash;
        node.FileTreeHash = fileTreeHash;
        node.RouteCount = normalizedRoutes.Count;
        node.ServiceCount = Math.Max(0, input.ServiceCount);
        node.MiddlewareCount = Math.Max(0, input.MiddlewareCount);
        node.FileCount = normalizedFiles.Count(f => !f.IsBackupStray);
        node.ErrorCount = normalizedRoutes.Count(r => r.Errors.Length > 0 || r.Status == "Error") + normalizedFiles.Count(f => !f.SyntaxValid);
        node.WarningCount = normalizedRoutes.Count(r => r.Warnings.Length > 0 || r.Status == "Warning") + normalizedFiles.Count(f => f.IsBackupStray);
        node.Status = node.ErrorCount > 0 ? "Degraded" : "Online";
        if (input.SpoolBytes.HasValue) node.SpoolBytes = Math.Max(0, input.SpoolBytes.Value);
        if (input.DroppedEvents.HasValue) node.DroppedEvents = Math.Max(0, input.DroppedEvents.Value);
        node.SummaryJson = input.Summary.HasValue ? input.Summary.Value.GetRawText() : "{}";

        await db.SaveChangesAsync(ct);

        // Reconcile audit findings for this node
        var nodeFindings = IngressAuditEngine.EvaluateNodeFindings(node, normalizedRoutes, normalizedFiles, now);
        await ReconcileFindingsAsync(db, nodeFindings, existing => existing.NodeId == node.Id, now, ct);

        // Reconcile cross-platform domain conflicts
        var allNodes = await db.IngressNodes.AsNoTracking().ToListAsync(ct);
        var allRoutes = await db.IngressRoutes.AsNoTracking().ToListAsync(ct);
        var crossFindings = IngressAuditEngine.EvaluateCrossPlatformConflicts(allNodes, allRoutes, now);
        await ReconcileFindingsAsync(db, crossFindings, existing => existing.RuleCode == "CROSS_PLATFORM_DOMAIN_CONFLICT", now, ct);

        await db.Integrations.Where(x => x.Id == integration.Id)
            .ExecuteUpdateAsync(u => u.SetProperty(x => x.LastReceived, now).SetProperty(x => x.LastProcessed, now), ct);
        await tx.CommitAsync(ct);

        await hub.Clients.All.SendAsync("overview.changed", new { source = "ingress-snapshot", provider, nodeName, routes = node.RouteCount, errors = node.ErrorCount }, ct);

        return Results.Ok(new
        {
            nodeId = node.Id,
            provider,
            nodeName,
            routes = node.RouteCount,
            files = node.FileCount,
            errors = node.ErrorCount,
            warnings = node.WarningCount,
            findings = nodeFindings.Count,
            configHash,
            fileTreeHash,
        });
    }

    private static async Task ReconcileFindingsAsync(
        Store db,
        IReadOnlyList<IngressAuditFinding> fresh,
        System.Linq.Expressions.Expression<Func<IngressAuditFinding, bool>> scopePredicate,
        DateTimeOffset now,
        CancellationToken ct)
    {
        var existing = await db.IngressAuditFindings.Where(scopePredicate).ToListAsync(ct);
        var existingByFp = existing.ToDictionary(x => x.Fingerprint, StringComparer.Ordinal);
        var freshFps = new HashSet<string>(StringComparer.Ordinal);

        foreach (var item in fresh)
        {
            freshFps.Add(item.Fingerprint);
            if (existingByFp.TryGetValue(item.Fingerprint, out var cur))
            {
                cur.Severity = item.Severity;
                cur.Title = item.Title;
                cur.Detail = item.Detail;
                cur.LastSeenAt = now;
                cur.ResolvedAt = null;
            }
            else
            {
                db.IngressAuditFindings.Add(item);
            }
        }

        foreach (var old in existing)
        {
            if (!freshFps.Contains(old.Fingerprint) && old.ResolvedAt is null)
                old.ResolvedAt = now;
        }
        await db.SaveChangesAsync(ct);
    }

    private sealed record NodeTrafficAgg(string Provider, string NodeName, long Requests, long Errors4xx, long Errors5xx, long Suspicious, double AvgMs);

    private static async Task<IResult> GetFleet(int? hours, Store db, CancellationToken ct)
    {
        var windowHours = Math.Clamp(hours ?? 24, 1, 720);
        var now = DateTimeOffset.UtcNow;
        var since = now.AddHours(-windowHours);
        var offlineCutoff = now.AddMinutes(-3);

        var nodes = await db.IngressNodes.AsNoTracking()
            .OrderBy(n => n.Provider)
            .ThenBy(n => n.NodeName)
            .ToListAsync(ct);

        var trafficRows = await db.Database.SqlQuery<NodeTrafficAgg>($"""
            SELECT COALESCE(NULLIF("Provider", ''), 'traefik') AS "Provider",
                   COALESCE(NULLIF("NodeName", ''), 'default') AS "NodeName",
                   COUNT(*)::bigint AS "Requests",
                   SUM(CASE WHEN "Status" >= 400 AND "Status" < 500 THEN 1 ELSE 0 END)::bigint AS "Errors4xx",
                   SUM(CASE WHEN "Status" >= 500 THEN 1 ELSE 0 END)::bigint AS "Errors5xx",
                   SUM(CASE WHEN "AttackTag" IS NOT NULL THEN 1 ELSE 0 END)::bigint AS "Suspicious",
                   COALESCE(AVG("DurationMs"), 0)::float8 AS "AvgMs"
            FROM "TrafficTraceEvents"
            WHERE "ReceivedAt" >= {since}
            GROUP BY 1, 2
            """).ToListAsync(ct);

        var trafficMap = trafficRows.ToDictionary(r => $"{r.Provider}:{r.NodeName}", StringComparer.OrdinalIgnoreCase);
        var activeFindings = await db.IngressAuditFindings.AsNoTracking()
            .Where(f => f.ResolvedAt == null)
            .GroupBy(f => f.Severity)
            .Select(g => new { severity = g.Key, count = g.Count() })
            .ToListAsync(ct);

        var items = nodes.Select(n =>
        {
            trafficMap.TryGetValue($"{n.Provider}:{n.NodeName}", out var agg);
            var isOffline = n.LastHeartbeatAt < offlineCutoff;
            var effectiveStatus = isOffline ? "Offline" : n.ErrorCount > 0 ? "Degraded" : "Online";
            var rps = agg is not null ? Math.Round(agg.Requests / (windowHours * 3600.0), 2) : 0.0;
            return new
            {
                n.Id,
                n.Site,
                n.Provider,
                n.NodeName,
                n.ClusterGroup,
                n.DriftMode,
                n.Version,
                n.AgentVersion,
                status = effectiveStatus,
                watchdogOffline = isOffline,
                n.LastHeartbeatAt,
                n.LastSnapshotAt,
                n.RouteCount,
                n.ServiceCount,
                n.MiddlewareCount,
                n.FileCount,
                n.ErrorCount,
                n.WarningCount,
                n.SpoolBytes,
                n.DroppedEvents,
                n.ConfigHash,
                n.FileTreeHash,
                requests = agg?.Requests ?? 0L,
                errors4xx = agg?.Errors4xx ?? 0L,
                errors5xx = agg?.Errors5xx ?? 0L,
                suspicious = agg?.Suspicious ?? 0L,
                avgLatencyMs = agg is not null ? Math.Round(agg.AvgMs, 1) : (double?)null,
                rps,
            };
        }).ToList();

        return Results.Ok(new
        {
            hours = windowHours,
            generatedAt = now,
            summary = new
            {
                totalNodes = items.Count,
                onlineNodes = items.Count(x => !x.watchdogOffline),
                offlineNodes = items.Count(x => x.watchdogOffline),
                totalRoutes = items.Sum(x => x.RouteCount),
                totalFiles = items.Sum(x => x.FileCount),
                totalErrors = items.Sum(x => x.ErrorCount),
                totalRequests = items.Sum(x => x.requests),
                total5xx = items.Sum(x => x.errors5xx),
                totalSuspicious = items.Sum(x => x.suspicious),
                activeFindings,
            },
            nodes = items,
        });
    }

    private static async Task<IResult> GetRoutes(
        string? provider,
        string? node,
        string? project,
        string? status,
        string? q,
        int? limit,
        Store db,
        CancellationToken ct)
    {
        var max = Math.Clamp(limit ?? 200, 1, 1000);
        var query =
            from r in db.IngressRoutes.AsNoTracking()
            join n in db.IngressNodes.AsNoTracking() on r.NodeId equals n.Id
            select new { r, n.NodeName, n.Site, n.ClusterGroup };

        if (!string.IsNullOrWhiteSpace(provider))
            query = query.Where(x => x.r.Provider == provider.Trim().ToLowerInvariant());
        if (!string.IsNullOrWhiteSpace(node))
            query = query.Where(x => x.NodeName == node.Trim());
        if (!string.IsNullOrWhiteSpace(project))
            query = query.Where(x => x.r.ProjectGroup == project.Trim());
        if (!string.IsNullOrWhiteSpace(status))
            query = query.Where(x => x.r.Status == status.Trim());

        var rows = await query
            .OrderByDescending(x => x.r.Status == "Error")
            .ThenBy(x => x.r.Name)
            .Take(2000)
            .ToListAsync(ct);

        if (!string.IsNullOrWhiteSpace(q))
        {
            var needle = q.Trim();
            rows = rows.Where(x =>
                x.r.Name.Contains(needle, StringComparison.OrdinalIgnoreCase) ||
                x.r.Rule.Contains(needle, StringComparison.OrdinalIgnoreCase) ||
                x.r.ServiceName.Contains(needle, StringComparison.OrdinalIgnoreCase) ||
                x.r.ProjectGroup.Contains(needle, StringComparison.OrdinalIgnoreCase) ||
                x.r.Domains.Any(d => d.Contains(needle, StringComparison.OrdinalIgnoreCase)) ||
                x.r.BackendTargets.Any(b => b.Contains(needle, StringComparison.OrdinalIgnoreCase))).ToList();
        }

        var projects = rows.Select(x => x.r.ProjectGroup).Where(p => !string.IsNullOrWhiteSpace(p))
            .Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(p => p).ToArray();

        return Results.Ok(new
        {
            total = rows.Count,
            projects,
            items = rows.Take(max).Select(x => new
            {
                x.r.Id,
                x.r.NodeId,
                nodeName = x.NodeName,
                x.Site,
                x.ClusterGroup,
                x.r.Provider,
                x.r.RouteKey,
                x.r.Name,
                x.r.ProjectGroup,
                x.r.SourceFile,
                x.r.Protocol,
                x.r.Domains,
                x.r.Rule,
                x.r.EntryPoints,
                x.r.ServiceName,
                x.r.BackendTargets,
                x.r.Middlewares,
                x.r.TlsEnabled,
                x.r.CertResolver,
                x.r.CertExpiresAt,
                x.r.Status,
                x.r.Errors,
                x.r.Warnings,
                x.r.ReadyEndpoints,
                x.r.TotalEndpoints,
                x.r.UpdatedAt,
            }),
        });
    }

    private static async Task<IResult> GetAudit(string? provider, string? severity, bool? includeResolved, Store db, CancellationToken ct)
    {
        var query = db.IngressAuditFindings.AsNoTracking().AsQueryable();
        if (includeResolved != true) query = query.Where(f => f.ResolvedAt == null);
        if (!string.IsNullOrWhiteSpace(provider)) query = query.Where(f => f.Provider == provider.Trim().ToLowerInvariant());
        if (!string.IsNullOrWhiteSpace(severity)) query = query.Where(f => f.Severity == severity.Trim());

        var items = await query
            .OrderByDescending(f => f.Severity == "Critical")
            .ThenByDescending(f => f.Severity == "High")
            .ThenByDescending(f => f.LastSeenAt)
            .Take(500)
            .ToListAsync(ct);

        return Results.Ok(new
        {
            total = items.Count,
            bySeverity = new
            {
                critical = items.Count(x => x.Severity == "Critical"),
                high = items.Count(x => x.Severity == "High"),
                medium = items.Count(x => x.Severity == "Medium"),
                low = items.Count(x => x.Severity == "Low"),
            },
            items,
        });
    }

    private static async Task<IResult> GetDrift(Guid? nodeAId, Guid? nodeBId, string? provider, Store db, CancellationToken ct)
    {
        var candidates = await db.IngressNodes.AsNoTracking()
            .Where(n => string.IsNullOrWhiteSpace(provider) || n.Provider == provider.Trim().ToLowerInvariant())
            .OrderBy(n => n.Provider)
            .ThenBy(n => n.NodeName)
            .ToListAsync(ct);

        if (candidates.Count < 2)
            return Results.Ok(new { comparable = false, message = "At least two ingress nodes are required to compare parity and drift.", candidates });

        var nodeA = nodeAId.HasValue ? candidates.FirstOrDefault(n => n.Id == nodeAId.Value) : candidates.FirstOrDefault(n => n.Provider == "traefik") ?? candidates[0];
        var nodeB = nodeBId.HasValue
            ? candidates.FirstOrDefault(n => n.Id == nodeBId.Value)
            : candidates.FirstOrDefault(n => n.Id != nodeA?.Id && n.Provider == nodeA?.Provider) ?? candidates.FirstOrDefault(n => n.Id != nodeA?.Id);

        if (nodeA is null || nodeB is null || nodeA.Id == nodeB.Id)
            return Results.BadRequest(new { error = "Select two distinct ingress nodes." });

        var routesA = await db.IngressRoutes.AsNoTracking().Where(r => r.NodeId == nodeA.Id).ToListAsync(ct);
        var routesB = await db.IngressRoutes.AsNoTracking().Where(r => r.NodeId == nodeB.Id).ToListAsync(ct);
        var filesA = await db.IngressConfigFiles.AsNoTracking().Where(f => f.NodeId == nodeA.Id).ToListAsync(ct);
        var filesB = await db.IngressConfigFiles.AsNoTracking().Where(f => f.NodeId == nodeB.Id).ToListAsync(ct);

        return Results.Ok(new
        {
            comparable = true,
            candidates = candidates.Select(c => new { c.Id, c.NodeName, c.Provider, c.ClusterGroup, c.DriftMode, c.RouteCount, c.FileCount }),
            comparison = IngressAuditEngine.CompareNodes(nodeA, routesA, filesA, nodeB, routesB, filesB),
        });
    }

    private static async Task<IResult> UpdateNodePolicy(Guid id, NodePolicyInput input, Store db, HttpContext http, CancellationToken ct)
    {
        var node = await db.IngressNodes.SingleOrDefaultAsync(n => n.Id == id, ct);
        if (node is null) return Results.NotFound();

        if (!string.IsNullOrWhiteSpace(input.DriftMode))
        {
            if (input.DriftMode is not ("ActiveActive" or "SplitRole"))
                return Results.BadRequest(new { error = "DriftMode must be ActiveActive or SplitRole." });
            node.DriftMode = input.DriftMode;
        }
        if (!string.IsNullOrWhiteSpace(input.ClusterGroup))
        {
            if (input.ClusterGroup.Length > 100) return Results.BadRequest(new { error = "ClusterGroup too long." });
            node.ClusterGroup = input.ClusterGroup.Trim();
        }

        Operations.Record(db, http, "IngressNode", node.Id, "Updated ingress drift policy", $"ClusterGroup={node.ClusterGroup}, DriftMode={node.DriftMode}");
        await db.SaveChangesAsync(ct);
        return Results.Ok(new { node.Id, node.NodeName, node.ClusterGroup, node.DriftMode });
    }

    private static async Task<IResult> GetLogs(
        int? hours,
        string? provider,
        string? node,
        string? host,
        string? clientIp,
        int? statusMin,
        int? statusMax,
        string? method,
        string? path,
        string? userAgent,
        bool? attackOnly,
        double? minDurationMs,
        int? limit,
        Store db,
        GeoIp geo,
        CancellationToken ct)
    {
        var windowHours = Math.Clamp(hours ?? 24, 1, 720); // up to 30 days
        var since = DateTimeOffset.UtcNow.AddHours(-windowHours);
        var max = Math.Clamp(limit ?? 150, 1, 500);

        var query = db.TrafficTraceEvents.AsNoTracking().Where(x => x.ReceivedAt >= since);
        if (!string.IsNullOrWhiteSpace(provider)) query = query.Where(x => x.Provider == provider.Trim().ToLowerInvariant());
        if (!string.IsNullOrWhiteSpace(node)) query = query.Where(x => x.NodeName == node.Trim());
        if (!string.IsNullOrWhiteSpace(host)) query = query.Where(x => x.Host.Contains(host.Trim().ToLowerInvariant()));
        if (!string.IsNullOrWhiteSpace(clientIp)) query = query.Where(x => x.ClientIp == clientIp.Trim());
        if (statusMin.HasValue) query = query.Where(x => x.Status >= statusMin.Value);
        if (statusMax.HasValue) query = query.Where(x => x.Status <= statusMax.Value);
        if (!string.IsNullOrWhiteSpace(method)) query = query.Where(x => x.Method == method.Trim().ToUpperInvariant());
        if (!string.IsNullOrWhiteSpace(path)) query = query.Where(x => x.Path != null && x.Path.Contains(path.Trim()));
        if (!string.IsNullOrWhiteSpace(userAgent)) query = query.Where(x => x.UserAgent != null && x.UserAgent.Contains(userAgent.Trim()));
        if (attackOnly == true) query = query.Where(x => x.AttackTag != null);
        if (minDurationMs.HasValue) query = query.Where(x => x.DurationMs >= minDurationMs.Value);

        var rawItems = await query
            .OrderByDescending(x => x.OccurredAt)
            .ThenByDescending(x => x.Id)
            .Take(max)
            .Select(x => new
            {
                x.Id,
                x.OccurredAt,
                x.ReceivedAt,
                x.Provider,
                x.NodeName,
                x.RequestId,
                x.ClientIp,
                x.Host,
                x.Method,
                x.Path,
                x.UserAgent,
                x.Router,
                x.Service,
                x.BackendAddress,
                x.Status,
                x.DurationMs,
                x.OriginDurationMs,
                x.OverheadMs,
                x.AttackTag,
            })
            .ToListAsync(ct);

        var items = rawItems.Select(x => new
        {
            x.Id,
            x.OccurredAt,
            x.ReceivedAt,
            x.Provider,
            x.NodeName,
            x.RequestId,
            x.ClientIp,
            clientCountry = TrafficEvidence.ResolveCountry(geo, x.ClientIp),
            x.Host,
            x.Method,
            x.Path,
            x.UserAgent,
            x.Router,
            x.Service,
            x.BackendAddress,
            x.Status,
            x.DurationMs,
            x.OriginDurationMs,
            x.OverheadMs,
            x.AttackTag,
        }).ToList();

        return Results.Ok(new { hours = windowHours, totalReturned = items.Count, items });
    }
}
