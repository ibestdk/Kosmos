using System.Data;
using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;

namespace Kosmos;

internal static class NetBirdForensics
{
    private const long MaxFlowBatchBytes = 1024 * 1024;
    private const long MaxFlowDecompressedBytes = 4 * 1024 * 1024;
    private const int MaxFlowsPerBatch = 500;
    private static readonly int[] SensitiveDbPorts = [5432, 1433, 3306, 27017, 6379, 9200];

    internal sealed record FlowIngestItem(
        string EventId,
        DateTimeOffset OccurredAt,
        string SourcePeerIp,
        int? SourcePort,
        string? NatSourceIp,
        int? NatSourcePort,
        string DestinationIp,
        int? DestinationPort,
        string Protocol,
        long BytesSent,
        long BytesReceived,
        double DurationMs,
        string? Action);

    internal sealed record FlowBatchInput(
        string RouterName,
        string? AgentVersion,
        FlowIngestItem[] Flows);

    internal sealed record DirectoryPeerInput(
        string PeerId,
        string Name,
        string OverlayIp,
        string? UserId,
        string? UserEmail,
        string? UserName,
        string? Role,
        string? Os,
        string? Version,
        bool Connected,
        string[]? Groups,
        DateTimeOffset? LastSeenAt);

    internal sealed record DirectoryResourceInput(
        string NetworkName,
        string ResourceName,
        string Address,
        string? Scope,
        bool Enabled,
        string[]? Groups,
        string[]? Routers);

    internal sealed record DirectorySyncInput(
        string? Site,
        DirectoryPeerInput[]? Peers,
        DirectoryResourceInput[]? Resources);

    public static void Map(WebApplication app)
    {
        app.MapPost("/api/v1/ingest/netbird/flows", IngestFlows).RequireRateLimiting("ingress-batch");

        var api = app.MapGroup("/api/v1/netbird/forensics").RequireAuthorization("Operate");
        api.MapGet("/flows", SearchFlows);
        api.MapGet("/user-profile", GetUserDossier);
        api.MapGet("/topology", GetLiveTopology);
        api.MapGet("/posture", GetPostureHygiene);
        api.MapPost("/directory-sync", SyncDirectoryManual).RequireAuthorization("Admin");
    }

    private static async Task<IResult> IngestFlows(
        HttpContext context,
        Store db,
        IHubContext<Updates> hub,
        SignalRThrottle throttle,
        CancellationToken ct)
    {
        var integration = await IngressPlatform.AuthenticateIntegrationAsync(context, db, ["netbird-router"], ct);
        if (integration is null) return Results.Unauthorized();

        var (input, error) = await IngressPlatform.ReadBoundedJsonAsync<FlowBatchInput>(context, MaxFlowBatchBytes, MaxFlowDecompressedBytes, ct);
        if (error is not null || input is null) return error ?? Results.BadRequest();

        if (!Ingestion.Required(input.RouterName, 120) || input.Flows is null || input.Flows.Length > MaxFlowsPerBatch)
            return Results.BadRequest(new { error = $"RouterName and 0..{MaxFlowsPerBatch} flows are required." });

        var now = DateTimeOffset.UtcNow;
        var routerName = input.RouterName.Trim();

        // Upsert watchdog node record for this netbird-router agent
        var node = await db.IngressNodes.SingleOrDefaultAsync(
            n => n.IntegrationId == integration.Id && n.Provider == "netbird-router" && n.NodeName == routerName, ct);
        if (node is null)
        {
            node = new IngressNode
            {
                Id = Guid.CreateVersion7(),
                IntegrationId = integration.Id,
                Site = integration.Site,
                Provider = "netbird-router",
                NodeName = routerName,
                ClusterGroup = "netbird-routers",
                DriftMode = "SplitRole",
                AgentVersion = (input.AgentVersion ?? "").Trim(),
                Status = "Online",
                LastHeartbeatAt = now,
                LastSnapshotAt = now,
            };
            db.IngressNodes.Add(node);
        }
        else
        {
            node.LastHeartbeatAt = now;
            node.Status = "Online";
            if (!string.IsNullOrWhiteSpace(input.AgentVersion)) node.AgentVersion = input.AgentVersion.Trim();
        }

        // Load NetBird peer directory, resources, and DNS cache for attribution
        var peers = await db.NetBirdPeerDirectory.AsNoTracking().ToListAsync(ct);
        var peerByIp = peers
            .Where(p => !string.IsNullOrWhiteSpace(p.OverlayIp))
            .GroupBy(p => p.OverlayIp, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.OrderByDescending(x => x.UpdatedAt).First(), StringComparer.OrdinalIgnoreCase);

        var resources = await db.NetBirdResources.AsNoTracking().Where(r => r.Enabled).ToListAsync(ct);
        var dnsEntries = await db.NetBirdResourceDnsCache.AsNoTracking()
            .OrderByDescending(d => d.LastSeenAt)
            .ToListAsync(ct);
        var dnsByIp = dnsEntries
            .GroupBy(d => d.ResolvedIp, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

        var accepted = 0;
        var duplicates = 0;
        var rejected = 0;
        var anomalies = 0;

        // Track distinct destinations per peer inside this batch for fast lateral-movement detection
        var batchDestByPeer = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
        var seenEventIds = new HashSet<string>(StringComparer.Ordinal);

        var ids = new List<Guid>(input.Flows.Length);
        var eventIds = new List<string>(input.Flows.Length);
        var occurredAts = new List<DateTimeOffset>(input.Flows.Length);
        var srcIps = new List<string>(input.Flows.Length);
        var srcPorts = new List<int?>(input.Flows.Length);
        var natSrcIps = new List<string?>(input.Flows.Length);
        var natSrcPorts = new List<int?>(input.Flows.Length);
        var dstIps = new List<string>(input.Flows.Length);
        var dstPorts = new List<int?>(input.Flows.Length);
        var protos = new List<string>(input.Flows.Length);
        var scopes = new List<string>(input.Flows.Length);
        var matchedResources = new List<string?>(input.Flows.Length);
        var peerIds = new List<string?>(input.Flows.Length);
        var peerNames = new List<string?>(input.Flows.Length);
        var userEmails = new List<string?>(input.Flows.Length);
        var userNames = new List<string?>(input.Flows.Length);
        var peerGroupsJson = new List<string>(input.Flows.Length);
        var bytesSent = new List<long>(input.Flows.Length);
        var bytesReceived = new List<long>(input.Flows.Length);
        var durationsMs = new List<double>(input.Flows.Length);
        var actions = new List<string>(input.Flows.Length);
        var anomalyTags = new List<string?>(input.Flows.Length);

        foreach (var item in input.Flows)
        {
            if (item is null ||
                !Ingestion.Required(item.EventId, 200) ||
                !IPAddress.TryParse(item.SourcePeerIp?.Trim(), out var srcIp) ||
                !IPAddress.TryParse(item.DestinationIp?.Trim(), out var dstIp) ||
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

            var srcStr = srcIp.ToString();
            var dstStr = dstIp.ToString();
            var proto = string.IsNullOrWhiteSpace(item.Protocol) ? "tcp" : item.Protocol.Trim().ToLowerInvariant();
            if (proto.Length > 16) proto = proto[..16];
            var action = string.IsNullOrWhiteSpace(item.Action) ? "Allowed" : item.Action.Trim();
            if (action.Length > 24) action = action[..24];
            var natSrc = IPAddress.TryParse(item.NatSourceIp?.Trim(), out var parsedNat) ? parsedNat.ToString() : null;

            peerByIp.TryGetValue(srcStr, out var peer);
            var (scope, matchedResource) = ClassifyDestination(dstIp, resources, dnsByIp);

            if (!batchDestByPeer.TryGetValue(srcStr, out var destSet))
            {
                destSet = new HashSet<string>(StringComparer.Ordinal);
                batchDestByPeer[srcStr] = destSet;
            }
            destSet.Add($"{dstStr}:{item.DestinationPort}");

            var anomalyTag = DetectFlowAnomaly(item, scope, destSet.Count);
            if (anomalyTag is not null) anomalies++;

            ids.Add(Guid.CreateVersion7());
            eventIds.Add(evId);
            occurredAts.Add(item.OccurredAt.ToUniversalTime());
            srcIps.Add(srcStr);
            srcPorts.Add(item.SourcePort);
            natSrcIps.Add(natSrc);
            natSrcPorts.Add(item.NatSourcePort);
            dstIps.Add(dstStr);
            dstPorts.Add(item.DestinationPort);
            protos.Add(proto);
            scopes.Add(scope);
            matchedResources.Add(matchedResource);
            peerIds.Add(peer?.PeerId);
            peerNames.Add(peer?.Name);
            userEmails.Add(peer?.UserEmail);
            userNames.Add(peer?.UserName);
            peerGroupsJson.Add(JsonSerializer.Serialize(peer?.Groups ?? []));
            bytesSent.Add(Math.Max(0, item.BytesSent));
            bytesReceived.Add(Math.Max(0, item.BytesReceived));
            durationsMs.Add(double.IsFinite(item.DurationMs) ? Math.Max(0, item.DurationMs) : 0);
            actions.Add(action);
            anomalyTags.Add(anomalyTag);
        }

        if (ids.Count > 0)
        {
            var conn = (NpgsqlConnection)db.Database.GetDbConnection();
            if (conn.State != ConnectionState.Open) await conn.OpenAsync(ct);

            await using var cmd = conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO "NetBirdFlowEvents" (
                    "Id", "IntegrationId", "EventId", "Site", "RouterName", "OccurredAt", "ReceivedAt",
                    "SourcePeerIp", "SourcePort", "NatSourceIp", "NatSourcePort", "DestinationIp", "DestinationPort",
                    "Protocol", "DestinationScope", "MatchedResource", "PeerId", "PeerName", "UserEmail", "UserName",
                    "PeerGroups", "BytesSent", "BytesReceived", "DurationMs", "Action", "SourceKind", "AnomalyTag"
                )
                SELECT
                    u.id, @integrationId, u.event_id, @site, @routerName, u.occurred_at, @now,
                    u.src_ip, u.src_port, u.nat_src_ip, u.nat_src_port, u.dst_ip, u.dst_port,
                    u.proto, u.scope, u.matched_resource, u.peer_id, u.peer_name, u.user_email, u.user_name,
                    COALESCE(ARRAY(SELECT jsonb_array_elements_text(u.peer_groups_json::jsonb)), ARRAY[]::text[]),
                    u.bytes_sent, u.bytes_received, u.duration_ms, u.action, 'conntrack', u.anomaly_tag
                FROM unnest(
                    @ids, @eventIds, @occurredAts,
                    @srcIps, @srcPorts, @natSrcIps, @natSrcPorts, @dstIps, @dstPorts,
                    @protos, @scopes, @matchedResources, @peerIds, @peerNames, @userEmails, @userNames,
                    @peerGroupsJson, @bytesSent, @bytesReceived, @durationsMs, @actions, @anomalyTags
                ) AS u(
                    id, event_id, occurred_at,
                    src_ip, src_port, nat_src_ip, nat_src_port, dst_ip, dst_port,
                    proto, scope, matched_resource, peer_id, peer_name, user_email, user_name,
                    peer_groups_json, bytes_sent, bytes_received, duration_ms, action, anomaly_tag
                )
                ON CONFLICT ("RouterName", "EventId") DO NOTHING
                """;
            cmd.Parameters.Add(new NpgsqlParameter("integrationId", NpgsqlDbType.Uuid) { Value = integration.Id });
            cmd.Parameters.Add(new NpgsqlParameter("site", NpgsqlDbType.Text) { Value = integration.Site });
            cmd.Parameters.Add(new NpgsqlParameter("routerName", NpgsqlDbType.Text) { Value = routerName });
            cmd.Parameters.Add(new NpgsqlParameter("now", NpgsqlDbType.TimestampTz) { Value = now });
            cmd.Parameters.Add(new NpgsqlParameter("ids", NpgsqlDbType.Array | NpgsqlDbType.Uuid) { Value = ids.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("eventIds", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = eventIds.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("occurredAts", NpgsqlDbType.Array | NpgsqlDbType.TimestampTz) { Value = occurredAts.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("srcIps", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = srcIps.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("srcPorts", NpgsqlDbType.Array | NpgsqlDbType.Integer) { Value = srcPorts.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("natSrcIps", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = natSrcIps.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("natSrcPorts", NpgsqlDbType.Array | NpgsqlDbType.Integer) { Value = natSrcPorts.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("dstIps", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = dstIps.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("dstPorts", NpgsqlDbType.Array | NpgsqlDbType.Integer) { Value = dstPorts.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("protos", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = protos.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("scopes", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = scopes.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("matchedResources", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = matchedResources.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("peerIds", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = peerIds.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("peerNames", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = peerNames.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("userEmails", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = userEmails.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("userNames", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = userNames.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("peerGroupsJson", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = peerGroupsJson.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("bytesSent", NpgsqlDbType.Array | NpgsqlDbType.Bigint) { Value = bytesSent.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("bytesReceived", NpgsqlDbType.Array | NpgsqlDbType.Bigint) { Value = bytesReceived.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("durationsMs", NpgsqlDbType.Array | NpgsqlDbType.Double) { Value = durationsMs.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("actions", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = actions.ToArray() });
            cmd.Parameters.Add(new NpgsqlParameter("anomalyTags", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = anomalyTags.ToArray() });

            var inserted = await cmd.ExecuteNonQueryAsync(ct);
            accepted = inserted;
            duplicates += ids.Count - inserted;
        }

        await db.SaveChangesAsync(ct);
        await db.Integrations.Where(x => x.Id == integration.Id)
            .ExecuteUpdateAsync(u => u.SetProperty(x => x.LastReceived, now).SetProperty(x => x.LastProcessed, now), ct);
        if (accepted > 0)
        {
            await throttle.TrySendAsync(
                hub,
                $"netbird-flows:{routerName}",
                "overview.changed",
                new { source = "netbird-flows", routerName, accepted, anomalies },
                TimeSpan.FromSeconds(5),
                ct);
        }

        return Results.Ok(new { accepted, duplicates, rejected, anomalies });
    }

    internal static (string Scope, string? MatchedResource) ClassifyDestination(
        IPAddress dstIp,
        IReadOnlyList<NetBirdResourceEntry> resources,
        IReadOnlyDictionary<string, NetBirdResourceDnsCacheEntry> dnsByIp)
    {
        var dstStr = dstIp.ToString();

        // 1. Check exact DNS cache (AWS RDS / External Domains)
        if (dnsByIp.TryGetValue(dstStr, out var dns))
            return (dns.Scope, $"{dns.NetworkName} · {dns.ResourceName} ({dns.Domain})");

        // 2. Check CIDR/IP resources from NetBird /api/networks
        foreach (var res in resources)
        {
            if (MatchesAddressOrCidr(dstIp, res.Address))
                return (res.Scope, $"{res.NetworkName} · {res.ResourceName}");
        }

        // 3. Fallback classification by RFC1918 / CGNAT
        if (dstStr.StartsWith("100.72.", StringComparison.Ordinal)) return ("Overlay", "NetBird Overlay Peer");
        if (IsPrivateRfc1918(dstIp)) return ("Internal", null);
        return ("External", null);
    }

    private static string? DetectFlowAnomaly(FlowIngestItem item, string scope, int distinctTargetsInBatch)
    {
        // 1. High data transfer (exfiltration indicator: > 100 MB in a single flow interval)
        if (item.BytesReceived >= 100L * 1024 * 1024 || item.BytesSent >= 100L * 1024 * 1024)
            return "Data Exfiltration Spike";

        // 2. Lateral movement / port scanning across internal targets
        if (distinctTargetsInBatch >= 15)
            return "Lateral Movement / Scan";

        // 3. Off-hours sensitive database access (Bangkok UTC+7 between 22:00 and 06:00)
        if (item.DestinationPort.HasValue && SensitiveDbPorts.Contains(item.DestinationPort.Value))
        {
            var bkkHour = item.OccurredAt.ToOffset(TimeSpan.FromHours(7)).Hour;
            if (bkkHour >= 22 || bkkHour < 6)
                return "Off-Hours DB Access";
        }

        return null;
    }

    private static bool MatchesAddressOrCidr(IPAddress ip, string address)
    {
        if (string.IsNullOrWhiteSpace(address)) return false;
        var trimmed = address.Trim();
        if (trimmed.Contains('/'))
        {
            var parts = trimmed.Split('/');
            if (parts.Length == 2 && IPAddress.TryParse(parts[0], out var netIp) && int.TryParse(parts[1], out var prefix))
            {
                if (ip.AddressFamily != netIp.AddressFamily) return false;
                var ipBytes = ip.GetAddressBytes();
                var netBytes = netIp.GetAddressBytes();
                var fullBytes = prefix / 8;
                var remBits = prefix % 8;
                for (var i = 0; i < fullBytes && i < ipBytes.Length; i++)
                    if (ipBytes[i] != netBytes[i]) return false;
                if (remBits > 0 && fullBytes < ipBytes.Length)
                {
                    var mask = (byte)(0xFF << (8 - remBits));
                    if ((ipBytes[fullBytes] & mask) != (netBytes[fullBytes] & mask)) return false;
                }
                return true;
            }
            return false;
        }
        return IPAddress.TryParse(trimmed, out var exact) && exact.Equals(ip);
    }

    internal static bool IsPrivateRfc1918(IPAddress ip)
    {
        if (ip.AddressFamily != System.Net.Sockets.AddressFamily.InterNetwork) return false;
        var b = ip.GetAddressBytes();
        return b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168);
    }

    private static async Task<IResult> SyncDirectoryManual(DirectorySyncInput input, Store db, HttpContext http, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var site = string.IsNullOrWhiteSpace(input.Site) ? "Default" : input.Site.Trim();
        var peerCount = 0;
        var resCount = 0;

        if (input.Peers is { Length: > 0 })
        {
            foreach (var p in input.Peers)
            {
                if (string.IsNullOrWhiteSpace(p.PeerId) || string.IsNullOrWhiteSpace(p.Name)) continue;
                var existing = await db.NetBirdPeerDirectory.SingleOrDefaultAsync(x => x.Site == site && x.PeerId == p.PeerId.Trim(), ct);
                if (existing is null)
                {
                    db.NetBirdPeerDirectory.Add(new NetBirdPeerDirectoryEntry
                    {
                        Id = Guid.CreateVersion7(),
                        Site = site,
                        PeerId = p.PeerId.Trim(),
                        Name = p.Name.Trim(),
                        OverlayIp = (p.OverlayIp ?? "").Trim(),
                        UserId = p.UserId?.Trim(),
                        UserEmail = p.UserEmail?.Trim().ToLowerInvariant(),
                        UserName = p.UserName?.Trim(),
                        Role = string.IsNullOrWhiteSpace(p.Role) ? "Endpoint" : p.Role.Trim(),
                        Os = (p.Os ?? "").Trim(),
                        Version = (p.Version ?? "").Trim(),
                        Connected = p.Connected,
                        Groups = p.Groups ?? [],
                        LastSeenAt = p.LastSeenAt?.ToUniversalTime(),
                        UpdatedAt = now,
                    });
                }
                else
                {
                    existing.Name = p.Name.Trim();
                    existing.OverlayIp = (p.OverlayIp ?? existing.OverlayIp).Trim();
                    existing.UserId = p.UserId?.Trim() ?? existing.UserId;
                    existing.UserEmail = p.UserEmail?.Trim().ToLowerInvariant() ?? existing.UserEmail;
                    existing.UserName = p.UserName?.Trim() ?? existing.UserName;
                    if (!string.IsNullOrWhiteSpace(p.Role)) existing.Role = p.Role.Trim();
                    existing.Os = (p.Os ?? existing.Os).Trim();
                    existing.Version = (p.Version ?? existing.Version).Trim();
                    existing.Connected = p.Connected;
                    existing.Groups = p.Groups ?? existing.Groups;
                    existing.LastSeenAt = p.LastSeenAt?.ToUniversalTime() ?? existing.LastSeenAt;
                    existing.UpdatedAt = now;
                }
                peerCount++;
            }
        }

        if (input.Resources is { Length: > 0 })
        {
            foreach (var r in input.Resources)
            {
                if (string.IsNullOrWhiteSpace(r.NetworkName) || string.IsNullOrWhiteSpace(r.ResourceName) || string.IsNullOrWhiteSpace(r.Address))
                    continue;
                var scope = !string.IsNullOrWhiteSpace(r.Scope)
                    ? r.Scope.Trim()
                    : (IPAddress.TryParse(r.Address.Split('/')[0], out var ip) && IsPrivateRfc1918(ip) ? "Internal" : "External");

                var existing = await db.NetBirdResources.SingleOrDefaultAsync(
                    x => x.Site == site && x.NetworkName == r.NetworkName.Trim() && x.ResourceName == r.ResourceName.Trim(), ct);
                if (existing is null)
                {
                    db.NetBirdResources.Add(new NetBirdResourceEntry
                    {
                        Id = Guid.CreateVersion7(),
                        Site = site,
                        NetworkName = r.NetworkName.Trim(),
                        ResourceName = r.ResourceName.Trim(),
                        Address = r.Address.Trim(),
                        Scope = scope,
                        Enabled = r.Enabled,
                        Groups = r.Groups ?? [],
                        Routers = r.Routers ?? [],
                        UpdatedAt = now,
                    });
                }
                else
                {
                    existing.Address = r.Address.Trim();
                    existing.Scope = scope;
                    existing.Enabled = r.Enabled;
                    existing.Groups = r.Groups ?? existing.Groups;
                    existing.Routers = r.Routers ?? existing.Routers;
                    existing.UpdatedAt = now;
                }
                resCount++;
            }
        }

        Operations.Record(db, http, "NetBirdDirectory", Guid.Empty, "Synced NetBird directory", $"Site={site}, Peers={peerCount}, Resources={resCount}");
        await db.SaveChangesAsync(ct);
        return Results.Ok(new { site, peers = peerCount, resources = resCount });
    }

    private static async Task<IResult> SearchFlows(
        int? hours,
        string? query,
        string? sourceIp,
        string? destinationIp,
        int? port,
        string? scope,
        bool? anomalyOnly,
        long? minBytes,
        int? limit,
        string? format,
        Store db,
        GeoIp geo,
        CancellationToken ct)
    {
        var windowHours = Math.Clamp(hours ?? 24, 1, 720); // up to 30 days
        var since = DateTimeOffset.UtcNow.AddHours(-windowHours);
        var max = Math.Clamp(limit ?? 200, 1, 1000);

        var q = db.NetBirdFlowEvents.AsNoTracking().Where(f => f.OccurredAt >= since);
        if (!string.IsNullOrWhiteSpace(sourceIp)) q = q.Where(f => f.SourcePeerIp == sourceIp.Trim());
        if (!string.IsNullOrWhiteSpace(destinationIp)) q = q.Where(f => f.DestinationIp == destinationIp.Trim());
        if (port.HasValue) q = q.Where(f => f.DestinationPort == port.Value);
        if (!string.IsNullOrWhiteSpace(scope)) q = q.Where(f => f.DestinationScope == scope.Trim());
        if (anomalyOnly == true) q = q.Where(f => f.AnomalyTag != null);
        if (minBytes.HasValue && minBytes.Value > 0) q = q.Where(f => (f.BytesSent + f.BytesReceived) >= minBytes.Value);

        if (!string.IsNullOrWhiteSpace(query))
        {
            var needle = query.Trim().ToLowerInvariant();
            q = q.Where(f =>
                (f.UserEmail != null && f.UserEmail.ToLower().Contains(needle)) ||
                (f.UserName != null && f.UserName.ToLower().Contains(needle)) ||
                (f.PeerName != null && f.PeerName.ToLower().Contains(needle)) ||
                f.SourcePeerIp.Contains(needle) ||
                f.DestinationIp.Contains(needle) ||
                (f.MatchedResource != null && f.MatchedResource.ToLower().Contains(needle)));
        }

        var items = await q
            .OrderByDescending(f => f.OccurredAt)
            .ThenByDescending(f => f.Id)
            .Take(max)
            .ToListAsync(ct);

        if (string.Equals(format, "csv", StringComparison.OrdinalIgnoreCase))
        {
            var sb = new StringBuilder();
            sb.AppendLine("OccurredAtUtc,Router,UserEmail,PeerName,SourcePeerIp,NatSourceIp,DestinationIp,DestinationPort,Protocol,Scope,MatchedResource,BytesSent,BytesReceived,Action,AnomalyTag");
            foreach (var r in items)
            {
                sb.AppendLine(string.Join(",",
                    Csv(r.OccurredAt.ToString("O")), Csv(r.RouterName), Csv(r.UserEmail), Csv(r.PeerName),
                    Csv(r.SourcePeerIp), Csv(r.NatSourceIp), Csv(r.DestinationIp), r.DestinationPort?.ToString() ?? "",
                    Csv(r.Protocol), Csv(r.DestinationScope), Csv(r.MatchedResource), r.BytesSent, r.BytesReceived,
                    Csv(r.Action), Csv(r.AnomalyTag)));
            }
            var csvText = sb.ToString();
            var sha = IngressAuditEngine.ComputeSha256(csvText);
            return Results.Text(csvText, "text/csv; charset=utf-8");
        }

        var internalCount = items.Count(x => x.DestinationScope == "Internal");
        var externalCount = items.Count(x => x.DestinationScope == "External");
        var anomalyCount = items.Count(x => x.AnomalyTag != null);
        var totalBytes = items.Sum(x => x.BytesSent + x.BytesReceived);

        return Results.Ok(new
        {
            hours = windowHours,
            totalReturned = items.Count,
            summary = new { internalCount, externalCount, anomalyCount, totalBytes },
            items = items.Select(x => new
            {
                x.Id,
                x.RouterName,
                x.OccurredAt,
                x.SourcePeerIp,
                x.SourcePort,
                sourceCountry = TrafficEvidence.ResolveCountry(geo, x.SourcePeerIp),
                x.NatSourceIp,
                x.NatSourcePort,
                x.DestinationIp,
                x.DestinationPort,
                destinationCountry = TrafficEvidence.ResolveCountry(geo, x.DestinationIp),
                x.Protocol,
                x.DestinationScope,
                x.MatchedResource,
                x.PeerName,
                x.UserEmail,
                x.UserName,
                x.PeerGroups,
                x.BytesSent,
                x.BytesReceived,
                x.Action,
                x.AnomalyTag,
            }),
        });
    }

    private static async Task<IResult> GetUserDossier(string query, int? hours, Store db, GeoIp geo, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(query) || query.Length > 200)
            return Results.BadRequest(new { error = "Provide a user email, peer hostname, or NetBird overlay IP." });

        var needle = query.Trim().ToLowerInvariant();
        var windowHours = Math.Clamp(hours ?? 720, 1, 720);
        var since = DateTimeOffset.UtcNow.AddHours(-windowHours);

        var matchedPeers = await db.NetBirdPeerDirectory.AsNoTracking()
            .Where(p =>
                (p.UserEmail != null && p.UserEmail.ToLower().Contains(needle)) ||
                (p.UserName != null && p.UserName.ToLower().Contains(needle)) ||
                p.Name.ToLower().Contains(needle) ||
                p.OverlayIp == needle)
            .OrderByDescending(p => p.Connected)
            .ThenBy(p => p.Name)
            .ToListAsync(ct);

        var peerIps = matchedPeers.Select(p => p.OverlayIp).Where(ip => !string.IsNullOrEmpty(ip)).Distinct().ToArray();

        var flows = await db.NetBirdFlowEvents.AsNoTracking()
            .Where(f => f.OccurredAt >= since && (
                (f.UserEmail != null && f.UserEmail.ToLower().Contains(needle)) ||
                (f.PeerName != null && f.PeerName.ToLower().Contains(needle)) ||
                f.SourcePeerIp == needle ||
                peerIps.Contains(f.SourcePeerIp)))
            .OrderByDescending(f => f.OccurredAt)
            .Take(500)
            .ToListAsync(ct);

        var topDestinations = flows
            .GroupBy(f => new { f.DestinationIp, f.DestinationPort, f.DestinationScope, f.MatchedResource })
            .Select(g => new
            {
                g.Key.DestinationIp,
                destinationCountry = TrafficEvidence.ResolveCountry(geo, g.Key.DestinationIp),
                g.Key.DestinationPort,
                g.Key.DestinationScope,
                g.Key.MatchedResource,
                connections = g.Count(),
                bytesSent = g.Sum(x => x.BytesSent),
                bytesReceived = g.Sum(x => x.BytesReceived),
                lastSeenAt = g.Max(x => x.OccurredAt),
                anomalies = g.Count(x => x.AnomalyTag != null),
            })
            .OrderByDescending(x => x.bytesReceived + x.bytesSent)
            .ThenByDescending(x => x.connections)
            .Take(25)
            .ToList();

        var mgmtEvents = await db.NetBirdManagementEvents.AsNoTracking()
            .Where(e => e.OccurredAt >= since && (
                (e.InitiatorEmail != null && e.InitiatorEmail.ToLower().Contains(needle)) ||
                (e.TargetName != null && e.TargetName.ToLower().Contains(needle))))
            .OrderByDescending(e => e.OccurredAt)
            .Take(50)
            .ToListAsync(ct);

        var dossierPayload = new
        {
            query = query.Trim(),
            windowHours,
            generatedAtUtc = DateTimeOffset.UtcNow,
            peers = matchedPeers,
            summary = new
            {
                peerCount = matchedPeers.Count,
                totalFlows = flows.Count,
                internalFlows = flows.Count(f => f.DestinationScope == "Internal"),
                externalFlows = flows.Count(f => f.DestinationScope == "External"),
                anomalyFlows = flows.Count(f => f.AnomalyTag != null),
                totalBytesSent = flows.Sum(f => f.BytesSent),
                totalBytesReceived = flows.Sum(f => f.BytesReceived),
                distinctDestinations = topDestinations.Count,
            },
            topDestinations,
            recentFlows = flows.Take(100),
            managementEvents = mgmtEvents,
        };

        var canonical = JsonSerializer.Serialize(dossierPayload, Ingestion.Json);
        var sha256 = IngressAuditEngine.ComputeSha256(canonical);

        return Results.Ok(new { integritySha256 = sha256, dossier = dossierPayload });
    }

    private sealed record RouterFlowAgg(string RouterName, string DestinationScope, long Flows, long Bytes, long Anomalies);

    private static async Task<IResult> GetLiveTopology(int? hours, Store db, CancellationToken ct)
    {
        var windowHours = Math.Clamp(hours ?? 24, 1, 720);
        var since = DateTimeOffset.UtcNow.AddHours(-windowHours);

        var peers = await db.NetBirdPeerDirectory.AsNoTracking().ToListAsync(ct);
        var resources = await db.NetBirdResources.AsNoTracking().Where(r => r.Enabled).ToListAsync(ct);
        var flowAggs = await db.Database.SqlQuery<RouterFlowAgg>($"""
            SELECT "RouterName", "DestinationScope",
                   COUNT(*)::bigint AS "Flows",
                   COALESCE(SUM("BytesSent" + "BytesReceived"), 0)::bigint AS "Bytes",
                   SUM(CASE WHEN "AnomalyTag" IS NOT NULL THEN 1 ELSE 0 END)::bigint AS "Anomalies"
            FROM "NetBirdFlowEvents"
            WHERE "OccurredAt" >= {since}
            GROUP BY 1, 2
            """).ToListAsync(ct);

        var routingPeers = peers.Where(p => p.Role.Contains("router", StringComparison.OrdinalIgnoreCase)).ToList();
        var endpoints = peers.Where(p => !p.Role.Contains("router", StringComparison.OrdinalIgnoreCase)).ToList();

        return Results.Ok(new
        {
            hours = windowHours,
            generatedAt = DateTimeOffset.UtcNow,
            summary = new
            {
                totalPeers = peers.Count,
                connectedPeers = peers.Count(p => p.Connected),
                routingPeersOnline = routingPeers.Count(p => p.Connected),
                routingPeersTotal = routingPeers.Count,
                internalResources = resources.Count(r => r.Scope == "Internal"),
                externalResources = resources.Count(r => r.Scope == "External"),
                totalFlows = flowAggs.Sum(f => f.Flows),
                totalAnomalies = flowAggs.Sum(f => f.Anomalies),
            },
            routingPeers,
            endpoints = endpoints.OrderByDescending(p => p.Connected).ThenBy(p => p.Name).Take(150),
            resources,
            routerFlows = flowAggs,
        });
    }

    private static async Task<IResult> GetPostureHygiene(Store db, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var staleCutoff = now.AddDays(-60);
        var peers = await db.NetBirdPeerDirectory.AsNoTracking().ToListAsync(ct);
        var resources = await db.NetBirdResources.AsNoTracking().ToListAsync(ct);
        var dnsCount = await db.NetBirdResourceDnsCache.AsNoTracking().CountAsync(ct);

        var duplicatePeers = peers
            .GroupBy(p => p.Name, StringComparer.OrdinalIgnoreCase)
            .Where(g => g.Count() > 1)
            .Select(g => new
            {
                name = g.Key,
                count = g.Count(),
                ips = g.Select(x => x.OverlayIp).ToArray(),
                groups = g.SelectMany(x => x.Groups).Distinct().ToArray(),
            })
            .OrderByDescending(x => x.count)
            .ToList();

        var dormantPeers = peers
            .Where(p => !p.Connected && p.LastSeenAt.HasValue && p.LastSeenAt.Value < staleCutoff)
            .Select(p => new
            {
                p.PeerId,
                p.Name,
                p.OverlayIp,
                p.UserEmail,
                p.Groups,
                p.LastSeenAt,
                daysInactive = (int)(now - p.LastSeenAt!.Value).TotalDays,
            })
            .OrderByDescending(x => x.daysInactive)
            .ToList();

        var outdatedPeers = peers
            .Where(p => IsVersionOlderThan(p.Version, 0, 80))
            .Select(p => new { p.PeerId, p.Name, p.OverlayIp, p.Version, p.Os, p.Connected })
            .OrderBy(p => p.Version)
            .ToList();

        var unboundRouters = peers
            .Where(p => p.Role.Equals("Unbound router", StringComparison.OrdinalIgnoreCase))
            .Select(p => new { p.PeerId, p.Name, p.OverlayIp, p.Connected, p.Version })
            .ToList();

        return Results.Ok(new
        {
            evaluatedAt = now,
            summary = new
            {
                totalPeers = peers.Count,
                duplicatePeerGroups = duplicatePeers.Count,
                dormantPeersCount = dormantPeers.Count,
                outdatedClientsCount = outdatedPeers.Count,
                unboundRoutersCount = unboundRouters.Count,
                resourcesCount = resources.Count,
                dnsCacheEntries = dnsCount,
            },
            duplicatePeers,
            dormantPeers,
            outdatedPeers,
            unboundRouters,
        });
    }

    private static bool IsVersionOlderThan(string? version, int minMajor, int minMinor)
    {
        if (string.IsNullOrWhiteSpace(version)) return false;
        var clean = version.Split('+', '-')[0].Trim();
        var parts = clean.Split('.');
        if (parts.Length < 2 || !int.TryParse(parts[0], out var maj) || !int.TryParse(parts[1], out var min))
            return false;
        return maj < minMajor || (maj == minMajor && min < minMinor);
    }

    private static string Csv(string? value)
    {
        var s = value ?? "";
        return "\"" + s.Replace("\"", "\"\"") + "\"";
    }
}

/// <summary>
/// Periodically resolves domain-based NetBird resources (e.g., AWS RDS endpoints) every 5 minutes
/// and persists historical IP-to-Resource mappings so 30-day VPN forensic flows always show human names.
/// </summary>
internal sealed class NetBirdDnsCacheWorker(IServiceScopeFactory scopes, ILogger<NetBirdDnsCacheWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        await Task.Delay(TimeSpan.FromSeconds(15), ct);
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<Store>();
                var resources = await db.NetBirdResources.AsNoTracking()
                    .Where(r => r.Enabled && r.Address != "")
                    .ToListAsync(ct);

                var now = DateTimeOffset.UtcNow;
                foreach (var res in resources)
                {
                    var addr = res.Address.Trim();
                    if (addr.Contains('/') || IPAddress.TryParse(addr, out _) || !addr.Contains('.')) continue;

                    try
                    {
                        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                        cts.CancelAfter(TimeSpan.FromSeconds(3));
                        var ips = await Dns.GetHostAddressesAsync(addr, cts.Token);
                        foreach (var ip in ips.Distinct())
                        {
                            var ipStr = ip.ToString();
                            var existing = await db.NetBirdResourceDnsCache.SingleOrDefaultAsync(
                                x => x.Domain == addr && x.ResolvedIp == ipStr, ct);
                            if (existing is null)
                            {
                                db.NetBirdResourceDnsCache.Add(new NetBirdResourceDnsCacheEntry
                                {
                                    Id = Guid.CreateVersion7(),
                                    Domain = addr,
                                    ResolvedIp = ipStr,
                                    ResourceName = res.ResourceName,
                                    NetworkName = res.NetworkName,
                                    Scope = res.Scope,
                                    FirstSeenAt = now,
                                    LastSeenAt = now,
                                });
                            }
                            else
                            {
                                existing.LastSeenAt = now;
                                existing.ResourceName = res.ResourceName;
                                existing.NetworkName = res.NetworkName;
                                existing.Scope = res.Scope;
                            }
                        }
                    }
                    catch { /* DNS timeout/NXDOMAIN is non-fatal */ }
                }
                await db.SaveChangesAsync(ct);
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogWarning("NetBird DNS cache sync failed ({Type})", ex.GetType().Name);
            }
            await Task.Delay(TimeSpan.FromMinutes(5), ct);
        }
    }
}
