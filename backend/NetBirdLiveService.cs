using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed record NetBirdConfigState(
    bool Enabled,
    string BaseUrl,
    string Site,
    string SourceInstance,
    int FreshnessThresholdSeconds,
    int PollIntervalSeconds);

public sealed record NetBirdConfigInput(
    bool Enabled,
    string? BaseUrl,
    string? Site,
    string? SourceInstance,
    int? FreshnessThresholdSeconds,
    int? PollIntervalSeconds,
    string? ApiToken,
    bool ClearToken = false);

internal sealed class NetBirdLiveStore(IDataProtectionProvider protection, IHttpClientFactory httpFactory)
{
    private const string ConfigKey = "NetBird:Config";
    private const string TokenKey = "NetBird:ProtectedToken";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly IDataProtector _protector = protection.CreateProtector("Kosmos.NetBird.Token.v1");
    private readonly object _gate = new();

    private NetBirdFixtureSnapshot? _latestSnapshot;
    public DateTimeOffset? LastSyncAt { get; private set; }
    public string? LastError { get; private set; }

    public async Task<(NetBirdConfigState Config, bool HasToken)> LoadConfigAsync(Store db, CancellationToken ct)
    {
        var rows = await db.Settings.AsNoTracking()
            .Where(s => s.Key == ConfigKey || s.Key == TokenKey)
            .ToListAsync(ct);

        var cfgRow = rows.FirstOrDefault(s => s.Key == ConfigKey);
        var tokRow = rows.FirstOrDefault(s => s.Key == TokenKey);

        NetBirdConfigState cfg = new(
            Enabled: false,
            BaseUrl: "",
            Site: "Default",
            SourceInstance: "netbird-primary",
            FreshnessThresholdSeconds: NetBirdPeerMapper.DefaultFreshnessThresholdSeconds,
            PollIntervalSeconds: 300);

        if (cfgRow is not null && !string.IsNullOrWhiteSpace(cfgRow.Value))
        {
            try
            {
                var parsed = JsonSerializer.Deserialize<NetBirdConfigState>(cfgRow.Value, JsonOptions);
                if (parsed is not null) cfg = parsed;
            }
            catch { /* fallback to default */ }
        }

        return (cfg, tokRow is not null && !string.IsNullOrWhiteSpace(tokRow.Value));
    }

    private async Task<string?> LoadPlaintextTokenAsync(Store db, CancellationToken ct)
    {
        var tokRow = await db.Settings.AsNoTracking().SingleOrDefaultAsync(s => s.Key == TokenKey, ct);
        if (tokRow is null || string.IsNullOrWhiteSpace(tokRow.Value)) return null;
        try
        {
            return _protector.Unprotect(tokRow.Value);
        }
        catch
        {
            return null;
        }
    }

    private static bool IsBlockedNetBirdTarget(IPAddress ip)
    {
        if (IPAddress.IsLoopback(ip)) return true;
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            if (b[0] == 127 || b[0] == 0) return true;
            if (b[0] == 169 && b[1] == 254) return true; // Cloud metadata / link-local
        }
        else if (ip.AddressFamily == AddressFamily.InterNetworkV6)
        {
            if (ip.IsIPv6LinkLocal || ip.IsIPv6Multicast) return true;
        }
        return false;
    }

    public async Task<(bool Ok, string? Error, NetBirdConfigState? Config, bool HasToken)> SaveConfigAsync(
        Store db,
        HttpContext c,
        NetBirdConfigInput input,
        CancellationToken ct)
    {
        var baseUrl = (input.BaseUrl ?? "").Trim().TrimEnd('/');
        var site = string.IsNullOrWhiteSpace(input.Site) ? "Default" : input.Site.Trim();
        var sourceInstance = string.IsNullOrWhiteSpace(input.SourceInstance) ? "netbird-primary" : input.SourceInstance.Trim();
        var freshness = Math.Clamp(input.FreshnessThresholdSeconds ?? NetBirdPeerMapper.DefaultFreshnessThresholdSeconds, 30, 86_400);
        var pollSec = Math.Clamp(input.PollIntervalSeconds ?? 300, 60, 86_400);

        if (site.Length > 100 || sourceInstance.Length > 100 || baseUrl.Length > 300)
            return (false, "Invalid NetBird configuration field length.", null, false);

        if (!string.IsNullOrEmpty(baseUrl))
        {
            if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri) ||
                (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
                return (false, "NetBird Management API URL must be a valid http(s) URL.", null, false);

            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                cts.CancelAfter(TimeSpan.FromSeconds(4));
                var addrs = await Dns.GetHostAddressesAsync(uri.DnsSafeHost, cts.Token);
                if (addrs.Length == 0 || addrs.Any(IsBlockedNetBirdTarget))
                    return (false, "NetBird Management API host resolves to a blocked loopback or link-local address.", null, false);
            }
            catch
            {
                return (false, "Could not resolve NetBird Management API host.", null, false);
            }
        }
        else if (input.Enabled)
        {
            return (false, "Management API URL is required when NetBird polling is enabled.", null, false);
        }

        var cfg = new NetBirdConfigState(input.Enabled, baseUrl, site, sourceInstance, freshness, pollSec);
        var cfgJson = JsonSerializer.Serialize(cfg, JsonOptions);

        var existingCfg = await db.Settings.SingleOrDefaultAsync(s => s.Key == ConfigKey, ct);
        if (existingCfg is null) db.Settings.Add(new Setting { Key = ConfigKey, Value = cfgJson });
        else existingCfg.Value = cfgJson;

        var existingTok = await db.Settings.SingleOrDefaultAsync(s => s.Key == TokenKey, ct);
        if (input.ClearToken)
        {
            if (existingTok is not null) db.Settings.Remove(existingTok);
        }
        else if (!string.IsNullOrWhiteSpace(input.ApiToken))
        {
            var tokenTrimmed = input.ApiToken.Trim();
            if (tokenTrimmed.StartsWith("Token ", StringComparison.OrdinalIgnoreCase))
                tokenTrimmed = tokenTrimmed[6..].Trim();
            else if (tokenTrimmed.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
                tokenTrimmed = tokenTrimmed[7..].Trim();
            if (tokenTrimmed.Length > 512)
                return (false, "NetBird API token is too long.", null, false);
            var encrypted = _protector.Protect(tokenTrimmed);
            if (existingTok is null) db.Settings.Add(new Setting { Key = TokenKey, Value = encrypted });
            else existingTok.Value = encrypted;
        }

        Operations.Record(db, c, "Setting", Guid.Empty, "Updated NetBird configuration", $"Enabled={cfg.Enabled}, Site={cfg.Site}, Instance={cfg.SourceInstance}");
        await db.SaveChangesAsync(ct);

        var (_, hasToken) = await LoadConfigAsync(db, ct);
        return (true, null, cfg, hasToken);
    }

    public async Task<(bool Ok, string? Error, int PeerCount)> SyncNowAsync(Store db, CancellationToken ct)
    {
        var (cfg, hasToken) = await LoadConfigAsync(db, ct);
        if (string.IsNullOrWhiteSpace(cfg.BaseUrl) || !hasToken)
        {
            LastError = "NetBird Management API URL and token must be configured before syncing.";
            return (false, LastError, 0);
        }

        var token = await LoadPlaintextTokenAsync(db, ct);
        if (string.IsNullOrWhiteSpace(token))
        {
            LastError = "Stored NetBird token could not be decrypted. Re-save token in Admin settings.";
            return (false, LastError, 0);
        }

        if (!Uri.TryCreate(cfg.BaseUrl + "/api/peers", UriKind.Absolute, out var peersUri))
        {
            LastError = "Invalid NetBird peers endpoint URL.";
            return (false, LastError, 0);
        }

        try
        {
            var client = httpFactory.CreateClient("NetBird");
            using var req = new HttpRequestMessage(HttpMethod.Get, peersUri);
            req.Headers.TryAddWithoutValidation("Authorization", "Token " + token);
            req.Headers.TryAddWithoutValidation("Accept", "application/json");

            using var resp = await client.SendAsync(req, ct);
            if (!resp.IsSuccessStatusCode)
            {
                LastError = $"NetBird API returned HTTP {(int)resp.StatusCode}.";
                return (false, LastError, 0);
            }

            await using var stream = await resp.Content.ReadAsStreamAsync(ct);
            using var rawDoc = await JsonDocument.ParseAsync(stream, cancellationToken: ct);
            var rawPeers = rawDoc.RootElement.Deserialize<List<NetBirdRawPeerDto>>(JsonOptions) ?? [];

            var now = DateTimeOffset.UtcNow;
            var snapshot = new NetBirdFixtureSnapshot(cfg.Site, cfg.SourceInstance, rawPeers);
            lock (_gate)
            {
                _latestSnapshot = snapshot;
                LastSyncAt = now;
                LastError = null;
            }

            // Persist directory, users, networks, and audit events for 30-day VPN forensic attribution
            await PersistForensicDirectoryAsync(db, client, cfg.BaseUrl, token, cfg.Site, rawDoc.RootElement, now, ct);

            return (true, null, rawPeers.Count);
        }
        catch (Exception ex)
        {
            LastError = SafeData.Text(ex.Message) ?? "NetBird sync failed.";
            return (false, LastError, 0);
        }
    }

    private static async Task PersistForensicDirectoryAsync(
        Store db, HttpClient client, string baseUrl, string token, string site, JsonElement peersElement, DateTimeOffset now, CancellationToken ct)
    {
        // 1. Fetch /api/users (userId -> email/name)
        var userMap = new Dictionary<string, (string? Email, string? Name)>(StringComparer.OrdinalIgnoreCase);
        try
        {
            using var uReq = new HttpRequestMessage(HttpMethod.Get, baseUrl + "/api/users");
            uReq.Headers.TryAddWithoutValidation("Authorization", "Token " + token);
            using var uResp = await client.SendAsync(uReq, ct);
            if (uResp.IsSuccessStatusCode)
            {
                using var uDoc = await JsonDocument.ParseAsync(await uResp.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
                if (uDoc.RootElement.ValueKind == JsonValueKind.Array)
                {
                    foreach (var u in uDoc.RootElement.EnumerateArray())
                    {
                        var id = u.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
                        if (string.IsNullOrWhiteSpace(id)) continue;
                        var email = u.TryGetProperty("email", out var em) ? em.GetString() : null;
                        var name = u.TryGetProperty("name", out var nm) ? nm.GetString() : null;
                        userMap[id] = (email, name);
                    }
                }
            }
        }
        catch { /* optional endpoint */ }

        // 2. Upsert NetBirdPeerDirectory from /api/peers payload
        if (peersElement.ValueKind == JsonValueKind.Array)
        {
            foreach (var p in peersElement.EnumerateArray())
            {
                var peerId = p.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
                var name = p.TryGetProperty("name", out var nEl) ? nEl.GetString() : null;
                if (string.IsNullOrWhiteSpace(peerId) || string.IsNullOrWhiteSpace(name)) continue;
                var ip = p.TryGetProperty("ip", out var ipEl) ? ipEl.GetString() ?? "" : "";
                var userId = p.TryGetProperty("user_id", out var uidEl) ? uidEl.GetString() : null;
                userMap.TryGetValue(userId ?? "", out var userInfo);
                var groups = p.TryGetProperty("groups", out var gEl) && gEl.ValueKind == JsonValueKind.Array
                    ? gEl.EnumerateArray()
                        .Select(g => g.TryGetProperty("name", out var gn) ? gn.GetString() ?? "" : "")
                        .Where(x => x.Length > 0).Distinct().ToArray()
                    : [];
                var isRouter = groups.Any(g => g.Contains("router", StringComparison.OrdinalIgnoreCase)) || name.Contains("router", StringComparison.OrdinalIgnoreCase);
                var connected = p.TryGetProperty("connected", out var cEl) && cEl.ValueKind == JsonValueKind.True;
                DateTimeOffset? lastSeen = p.TryGetProperty("last_seen", out var lsEl) && DateTimeOffset.TryParse(lsEl.GetString(), out var parsedLs) ? parsedLs.ToUniversalTime() : null;
                var os = p.TryGetProperty("os", out var osEl) ? osEl.GetString() ?? "" : "";
                var ver = p.TryGetProperty("version", out var vEl) ? vEl.GetString() ?? "" : "";

                var existing = await db.NetBirdPeerDirectory.SingleOrDefaultAsync(x => x.Site == site && x.PeerId == peerId, ct);
                if (existing is null)
                {
                    db.NetBirdPeerDirectory.Add(new NetBirdPeerDirectoryEntry
                    {
                        Id = Guid.CreateVersion7(),
                        Site = site,
                        PeerId = peerId,
                        Name = name,
                        OverlayIp = ip,
                        UserId = userId,
                        UserEmail = userInfo.Email?.ToLowerInvariant(),
                        UserName = userInfo.Name,
                        Role = isRouter ? "Routing peer" : "Endpoint",
                        Os = os,
                        Version = ver,
                        Connected = connected,
                        Groups = groups,
                        LastSeenAt = lastSeen,
                        UpdatedAt = now,
                    });
                }
                else
                {
                    existing.Name = name;
                    existing.OverlayIp = ip;
                    existing.UserId = userId ?? existing.UserId;
                    existing.UserEmail = userInfo.Email?.ToLowerInvariant() ?? existing.UserEmail;
                    existing.UserName = userInfo.Name ?? existing.UserName;
                    existing.Role = isRouter ? "Routing peer" : "Endpoint";
                    existing.Os = os;
                    existing.Version = ver;
                    existing.Connected = connected;
                    existing.Groups = groups;
                    existing.LastSeenAt = lastSeen ?? existing.LastSeenAt;
                    existing.UpdatedAt = now;
                }
            }
        }

        // 3. Fetch /api/networks for resource CIDR/domain mapping
        try
        {
            using var nReq = new HttpRequestMessage(HttpMethod.Get, baseUrl + "/api/networks");
            nReq.Headers.TryAddWithoutValidation("Authorization", "Token " + token);
            using var nResp = await client.SendAsync(nReq, ct);
            if (nResp.IsSuccessStatusCode)
            {
                using var nDoc = await JsonDocument.ParseAsync(await nResp.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
                if (nDoc.RootElement.ValueKind == JsonValueKind.Array)
                {
                    foreach (var net in nDoc.RootElement.EnumerateArray())
                    {
                        var netId = net.TryGetProperty("id", out var nid) ? nid.GetString() : null;
                        var netName = net.TryGetProperty("name", out var nn) ? nn.GetString() ?? "Network" : "Network";
                        if (string.IsNullOrWhiteSpace(netId)) continue;
                        using var rReq = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/api/networks/{Uri.EscapeDataString(netId)}/resources");
                        rReq.Headers.TryAddWithoutValidation("Authorization", "Token " + token);
                        using var rResp = await client.SendAsync(rReq, ct);
                        if (!rResp.IsSuccessStatusCode) continue;
                        using var rDoc = await JsonDocument.ParseAsync(await rResp.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
                        if (rDoc.RootElement.ValueKind != JsonValueKind.Array) continue;
                        foreach (var r in rDoc.RootElement.EnumerateArray())
                        {
                            var rName = r.TryGetProperty("name", out var rn) ? rn.GetString() ?? "" : "";
                            var addr = r.TryGetProperty("address", out var ad) ? ad.GetString() ?? "" : "";
                            if (string.IsNullOrWhiteSpace(rName) || string.IsNullOrWhiteSpace(addr)) continue;
                            var enabled = !r.TryGetProperty("enabled", out var en) || en.ValueKind != JsonValueKind.False;
                            var scope = IPAddress.TryParse(addr.Split('/')[0], out var parsedIp) && NetBirdForensics.IsPrivateRfc1918(parsedIp) ? "Internal" : "External";
                            var existingRes = await db.NetBirdResources.SingleOrDefaultAsync(x => x.Site == site && x.NetworkName == netName && x.ResourceName == rName, ct);
                            if (existingRes is null)
                            {
                                db.NetBirdResources.Add(new NetBirdResourceEntry
                                {
                                    Id = Guid.CreateVersion7(),
                                    Site = site,
                                    NetworkName = netName,
                                    ResourceName = rName,
                                    Address = addr,
                                    Scope = scope,
                                    Enabled = enabled,
                                    UpdatedAt = now,
                                });
                            }
                            else
                            {
                                existingRes.Address = addr;
                                existingRes.Scope = scope;
                                existingRes.Enabled = enabled;
                                existingRes.UpdatedAt = now;
                            }
                        }
                    }
                }
            }
        }
        catch { /* optional endpoint */ }

        await db.SaveChangesAsync(ct);
    }

    public async Task<object> QueryPeersAsync(Store db, string? requestedSite, CancellationToken ct)
    {
        var (cfg, hasToken) = await LoadConfigAsync(db, ct);
        var now = DateTimeOffset.UtcNow;
        NetBirdFixtureSnapshot? snapshot;
        lock (_gate) snapshot = _latestSnapshot;

        var snapshots = snapshot is null ? Array.Empty<NetBirdFixtureSnapshot>() : [snapshot];
        var allowedSites = snapshot is null
            ? (string.IsNullOrWhiteSpace(cfg.Site) ? Array.Empty<string>() : [cfg.Site])
            : [snapshot.Site];

        var mapped = NetBirdPeerMapper.MapSnapshots(
            snapshots,
            new NetBirdPeerQuery(
                AllowedSites: allowedSites,
                RequestedSite: requestedSite,
                EvaluatedAtUtc: now,
                FreshnessThresholdSeconds: cfg.FreshnessThresholdSeconds),
            now);

        return new
        {
            configured = !string.IsNullOrWhiteSpace(cfg.BaseUrl) && hasToken,
            enabled = cfg.Enabled,
            site = cfg.Site,
            sourceInstance = cfg.SourceInstance,
            lastSyncAt = LastSyncAt,
            lastError = LastError,
            evaluatedAtUtc = mapped.EvaluatedAtUtc,
            freshnessThresholdSeconds = mapped.FreshnessThresholdSeconds,
            siteAccessDenied = mapped.SiteAccessDenied,
            summary = mapped.Summary,
            peers = mapped.Peers,
        };
    }
}

internal sealed class NetBirdPollerWorker(
    IServiceScopeFactory scopes,
    NetBirdLiveStore store,
    ILogger<NetBirdPollerWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(TimeSpan.FromSeconds(25), stoppingToken);
        }
        catch (OperationCanceledException)
        {
            return;
        }

        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(60));
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<Store>();
                var (cfg, hasToken) = await store.LoadConfigAsync(db, stoppingToken);
                if (cfg.Enabled && hasToken && !string.IsNullOrWhiteSpace(cfg.BaseUrl))
                {
                    var interval = TimeSpan.FromSeconds(Math.Clamp(cfg.PollIntervalSeconds, 60, 86_400));
                    if (store.LastSyncAt is null || DateTimeOffset.UtcNow - store.LastSyncAt.Value >= interval)
                    {
                        await store.SyncNowAsync(db, stoppingToken);
                    }
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                log.LogWarning(ex, "NetBird live poller tick failed");
            }

            try
            {
                if (!await timer.WaitForNextTickAsync(stoppingToken)) break;
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }
}
