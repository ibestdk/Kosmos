using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed record InfraConnectorConfigState(
    bool Enabled,
    string BaseUrl,
    string Site,
    string ClusterName,
    int PollIntervalSeconds);

public sealed record InfraConnectorConfigInput(
    bool Enabled,
    string? BaseUrl,
    string? Site,
    string? ClusterName,
    int? PollIntervalSeconds,
    string? ApiToken,
    bool ClearToken = false);

internal sealed class InfraConnectorRuntimeState
{
    public DateTimeOffset? LastSyncAt { get; set; }
    public string? LastError { get; set; }
    public int LastSyncedCount { get; set; }
}

internal sealed class InfraLivePollerStore(IDataProtectionProvider protection, IHttpClientFactory httpFactory)
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly IDataProtector _protector = protection.CreateProtector("Kosmos.InfraConnector.Token.v1");
    private readonly object _gate = new();
    private readonly Dictionary<string, InfraConnectorRuntimeState> _runtime = new(StringComparer.Ordinal)
    {
        ["proxmox"] = new(),
        ["k8s"] = new(),
    };

    public static bool IsValidKind(string? kind) => kind is "proxmox" or "k8s";

    private static string ConfigKey(string kind) => $"InfraConnector:{kind}:Config";
    private static string TokenKey(string kind) => $"InfraConnector:{kind}:ProtectedToken";

    public InfraConnectorRuntimeState GetRuntimeSnapshot(string kind)
    {
        lock (_gate)
        {
            var s = _runtime[kind];
            return new InfraConnectorRuntimeState
            {
                LastSyncAt = s.LastSyncAt,
                LastError = s.LastError,
                LastSyncedCount = s.LastSyncedCount,
            };
        }
    }

    public async Task<(InfraConnectorConfigState Config, bool HasToken)> LoadConfigAsync(Store db, string kind, CancellationToken ct)
    {
        var cfgKey = ConfigKey(kind);
        var tokKey = TokenKey(kind);
        var rows = await db.Settings.AsNoTracking()
            .Where(s => s.Key == cfgKey || s.Key == tokKey)
            .ToListAsync(ct);

        var cfgRow = rows.FirstOrDefault(s => s.Key == cfgKey);
        var tokRow = rows.FirstOrDefault(s => s.Key == tokKey);

        var cfg = new InfraConnectorConfigState(
            Enabled: false,
            BaseUrl: "",
            Site: "Default",
            ClusterName: kind == "proxmox" ? "pve-primary" : "k3s-primary",
            PollIntervalSeconds: 300);

        if (cfgRow is not null && !string.IsNullOrWhiteSpace(cfgRow.Value))
        {
            try
            {
                var parsed = JsonSerializer.Deserialize<InfraConnectorConfigState>(cfgRow.Value, JsonOptions);
                if (parsed is not null) cfg = parsed;
            }
            catch { /* fallback to default */ }
        }

        return (cfg, tokRow is not null && !string.IsNullOrWhiteSpace(tokRow.Value));
    }

    private async Task<string?> LoadPlaintextTokenAsync(Store db, string kind, CancellationToken ct)
    {
        var tokKey = TokenKey(kind);
        var tokRow = await db.Settings.AsNoTracking().SingleOrDefaultAsync(s => s.Key == tokKey, ct);
        if (tokRow is null || string.IsNullOrWhiteSpace(tokRow.Value)) return null;
        try { return _protector.Unprotect(tokRow.Value); }
        catch { return null; }
    }

    private static bool IsBlockedTarget(IPAddress ip)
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
            if (ip.IsIPv6LinkLocal || ip.IsIPv6Multicast || ip.Equals(IPAddress.IPv6Any)) return true;
        }
        return false;
    }

    public async Task<(bool Ok, string? Error, InfraConnectorConfigState? Config, bool HasToken)> SaveConfigAsync(
        Store db,
        HttpContext c,
        string kind,
        InfraConnectorConfigInput input,
        CancellationToken ct)
    {
        var baseUrl = (input.BaseUrl ?? "").Trim().TrimEnd('/');
        var site = string.IsNullOrWhiteSpace(input.Site) ? "Default" : input.Site.Trim();
        var clusterName = string.IsNullOrWhiteSpace(input.ClusterName)
            ? (kind == "proxmox" ? "pve-primary" : "k3s-primary")
            : input.ClusterName.Trim();
        var pollSec = Math.Clamp(input.PollIntervalSeconds ?? 300, 60, 86_400);

        if (site.Length > 100 || clusterName.Length > 100 || baseUrl.Length > 300)
            return (false, "Connector configuration field exceeds maximum length.", null, false);

        if (!string.IsNullOrEmpty(baseUrl))
        {
            if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps)
                return (false, "Connector API URL must be a valid https:// URL.", null, false);

            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                cts.CancelAfter(TimeSpan.FromSeconds(4));
                var addrs = await Dns.GetHostAddressesAsync(uri.DnsSafeHost, cts.Token);
                if (addrs.Length == 0 || addrs.Any(IsBlockedTarget))
                    return (false, "Connector host resolves to a blocked loopback, unspecified, or link-local address.", null, false);
            }
            catch
            {
                return (false, "Could not resolve connector host.", null, false);
            }
        }
        else if (input.Enabled)
        {
            return (false, "Base URL is required when live polling is enabled.", null, false);
        }

        var next = new InfraConnectorConfigState(input.Enabled, baseUrl, site, clusterName, pollSec);
        await UpsertSettingAsync(db, ConfigKey(kind), JsonSerializer.Serialize(next, JsonOptions), ct);

        if (input.ClearToken)
        {
            await db.Settings.Where(s => s.Key == TokenKey(kind)).ExecuteDeleteAsync(ct);
        }
        else if (!string.IsNullOrWhiteSpace(input.ApiToken))
        {
            var token = input.ApiToken.Trim();
            if (token.Length > 4096) return (false, "API token is too long.", null, false);
            var protectedToken = _protector.Protect(token);
            await UpsertSettingAsync(db, TokenKey(kind), protectedToken, ct);
        }

        var (_, hasToken) = await LoadConfigAsync(db, kind, ct);
        db.Activities.Add(new Activity
        {
            Entity = "InfraConnector",
            EntityId = kind,
            Actor = c.User.Identity?.Name ?? "system",
            Action = "Configure",
            Detail = $"enabled={next.Enabled}; site={next.Site}; cluster={next.ClusterName}; hasToken={hasToken}",
            At = DateTimeOffset.UtcNow,
        });
        await db.SaveChangesAsync(ct);
        return (true, null, next, hasToken);
    }

    private static async Task UpsertSettingAsync(Store db, string key, string value, CancellationToken ct)
    {
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "Settings" ("Key", "Value")
            VALUES ({key}, {value})
            ON CONFLICT ("Key") DO UPDATE SET "Value" = EXCLUDED."Value"
            """, ct);
    }

    public async Task<(bool Ok, string? Error, int SyncedCount)> SyncNowAsync(Store db, string kind, CancellationToken ct)
    {
        var (cfg, hasToken) = await LoadConfigAsync(db, kind, ct);
        if (string.IsNullOrWhiteSpace(cfg.BaseUrl) || !hasToken)
        {
            SetRuntimeError(kind, "Connector is not configured with a URL and API token.");
            return (false, "Connector is not configured with a URL and API token.", 0);
        }

        var token = await LoadPlaintextTokenAsync(db, kind, ct);
        if (string.IsNullOrWhiteSpace(token))
        {
            SetRuntimeError(kind, "Stored API token could not be decrypted. Please re-enter the token.");
            return (false, "Stored API token could not be decrypted.", 0);
        }

        try
        {
            var synced = kind == "proxmox"
                ? await SyncProxmoxAsync(db, cfg, token, ct)
                : await SyncK8sAsync(db, cfg, token, ct);

            lock (_gate)
            {
                _runtime[kind].LastSyncAt = DateTimeOffset.UtcNow;
                _runtime[kind].LastError = null;
                _runtime[kind].LastSyncedCount = synced;
            }
            return (true, null, synced);
        }
        catch (Exception ex)
        {
            var msg = ex.Message.Length > 240 ? ex.Message[..240] : ex.Message;
            SetRuntimeError(kind, msg);
            return (false, msg, 0);
        }
    }

    private void SetRuntimeError(string kind, string error)
    {
        lock (_gate)
        {
            _runtime[kind].LastError = error;
        }
    }

    private async Task<int> SyncProxmoxAsync(Store db, InfraConnectorConfigState cfg, string token, CancellationToken ct)
    {
        var client = httpFactory.CreateClient("InfraConnector");
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{cfg.BaseUrl}/api2/json/cluster/resources");
        req.Headers.TryAddWithoutValidation("Authorization", $"PVEAPIToken={token}");
        using var res = await client.SendAsync(req, ct);
        if (!res.IsSuccessStatusCode)
            throw new InvalidOperationException($"Proxmox API returned HTTP {(int)res.StatusCode}.");

        using var doc = await JsonDocument.ParseAsync(await res.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
        if (!doc.RootElement.TryGetProperty("data", out var data) || data.ValueKind != JsonValueKind.Array)
            return 0;

        var now = DateTimeOffset.UtcNow;
        var count = 0;
        foreach (var item in data.EnumerateArray())
        {
            if (count >= 250) break;
            var type = item.TryGetProperty("type", out var tEl) ? tEl.GetString() : null;
            if (type is not ("node" or "qemu" or "lxc" or "storage")) continue;

            var name = item.TryGetProperty("name", out var nEl) && nEl.ValueKind == JsonValueKind.String
                ? nEl.GetString()!
                : item.TryGetProperty("node", out var nodeEl) && nodeEl.ValueKind == JsonValueKind.String
                    ? nodeEl.GetString()!
                    : item.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.String
                        ? idEl.GetString()!
                        : "pve-resource";
            var node = item.TryGetProperty("node", out var hEl) ? hEl.GetString() ?? cfg.ClusterName : cfg.ClusterName;
            var rawStatus = item.TryGetProperty("status", out var sEl) ? sEl.GetString() ?? "unknown" : "unknown";
            var status = rawStatus is "online" or "running" or "available" ? "Online"
                : rawStatus is "stopped" or "offline" ? "Degraded" : "Watch";
            var category = type == "storage" ? "storage" : type == "node" ? "servers" : "virtualization";
            var maxCpu = item.TryGetProperty("maxcpu", out var mcEl) && mcEl.TryGetInt32(out var mc) ? mc : (int?)null;
            var maxMem = item.TryGetProperty("maxmem", out var mmEl) && mmEl.TryGetInt64(out var mm) ? Math.Round(mm / 1_073_741_824.0, 1) : (double?)null;
            var mem = item.TryGetProperty("mem", out var mEl) && mEl.TryGetInt64(out var m) ? m : 0L;
            var maxMemRaw = item.TryGetProperty("maxmem", out var mm2) && mm2.TryGetInt64(out var mmv) ? mmv : 0L;
            var usedPct = maxMemRaw > 0 ? Math.Round((double)mem / maxMemRaw * 100.0, 1) : (double?)null;

            var externalKey = $"proxmox::{cfg.ClusterName}::{type}::{name}";
            var metaJson = JsonSerializer.Serialize(new
            {
                category,
                externalKey,
                collector = "proxmox-live",
                cluster = cfg.ClusterName,
                host = node,
                resourceType = type,
                cpuCores = maxCpu,
                ramGb = maxMem,
                usedPct,
            }, JsonOptions);

            await UpsertNocRecordAsync(db, "infra-item", cfg.Site, name, status, externalKey, $"{type.ToUpperInvariant()} on {node}", metaJson, now, ct);
            count++;
        }

        await db.SaveChangesAsync(ct);
        return count;
    }

    private async Task<int> SyncK8sAsync(Store db, InfraConnectorConfigState cfg, string token, CancellationToken ct)
    {
        var client = httpFactory.CreateClient("InfraConnector");
        var now = DateTimeOffset.UtcNow;
        var count = 0;

        // 1. Nodes
        using (var req = new HttpRequestMessage(HttpMethod.Get, $"{cfg.BaseUrl}/api/v1/nodes?limit=100"))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var res = await client.SendAsync(req, ct);
            if (!res.IsSuccessStatusCode)
                throw new InvalidOperationException($"Kubernetes API returned HTTP {(int)res.StatusCode}.");

            using var doc = await JsonDocument.ParseAsync(await res.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
            if (doc.RootElement.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array)
            {
                foreach (var node in items.EnumerateArray())
                {
                    if (count >= 250) break;
                    var name = node.GetProperty("metadata").GetProperty("name").GetString() ?? "k8s-node";
                    var ready = false;
                    if (node.TryGetProperty("status", out var st) && st.TryGetProperty("conditions", out var conds) && conds.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var cnd in conds.EnumerateArray())
                        {
                            if (cnd.TryGetProperty("type", out var t) && t.GetString() == "Ready" &&
                                cnd.TryGetProperty("status", out var sv) && sv.GetString() == "True")
                                ready = true;
                        }
                    }
                    var externalKey = $"k8s::{cfg.ClusterName}::node::{name}";
                    var metaJson = JsonSerializer.Serialize(new
                    {
                        category = "nodes",
                        externalKey,
                        collector = "k8s-live",
                        cluster = cfg.ClusterName,
                    }, JsonOptions);
                    await UpsertNocRecordAsync(db, "container-item", cfg.Site, name, ready ? "Healthy" : "Degraded", externalKey, $"{cfg.ClusterName} · {(ready ? "Ready" : "NotReady")}", metaJson, now, ct);
                    count++;
                }
            }
        }

        // 2. Pods
        using (var req = new HttpRequestMessage(HttpMethod.Get, $"{cfg.BaseUrl}/api/v1/pods?limit=150"))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var res = await client.SendAsync(req, ct);
            if (res.IsSuccessStatusCode)
            {
                using var doc = await JsonDocument.ParseAsync(await res.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
                if (doc.RootElement.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array)
                {
                    foreach (var pod in items.EnumerateArray())
                    {
                        if (count >= 250) break;
                        var md = pod.GetProperty("metadata");
                        var name = md.GetProperty("name").GetString() ?? "pod";
                        var ns = md.TryGetProperty("namespace", out var nsEl) ? nsEl.GetString() ?? "default" : "default";
                        var phase = pod.TryGetProperty("status", out var st) && st.TryGetProperty("phase", out var ph) ? ph.GetString() ?? "Unknown" : "Unknown";
                        var restarts = 0;
                        if (pod.TryGetProperty("status", out var st2) && st2.TryGetProperty("containerStatuses", out var cs) && cs.ValueKind == JsonValueKind.Array)
                        {
                            foreach (var cstat in cs.EnumerateArray())
                            {
                                if (cstat.TryGetProperty("restartCount", out var rc) && rc.TryGetInt32(out var r))
                                    restarts += r;
                            }
                        }
                        var status = phase is "Running" or "Succeeded" && restarts < 5 ? "Healthy"
                            : phase == "Pending" ? "Pending" : "Degraded";
                        var externalKey = $"k8s::{cfg.ClusterName}::pod::{ns}/{name}";
                        var metaJson = JsonSerializer.Serialize(new
                        {
                            category = "workloads",
                            externalKey,
                            collector = "k8s-live",
                            cluster = cfg.ClusterName,
                            @namespace = ns,
                            restarts,
                            phase,
                        }, JsonOptions);
                        await UpsertNocRecordAsync(db, "container-item", cfg.Site, name, status, externalKey, $"{ns}/{name}", metaJson, now, ct);
                        count++;
                    }
                }
            }
        }

        await db.SaveChangesAsync(ct);
        return count;
    }

    private static async Task UpsertNocRecordAsync(
        Store db,
        string domain,
        string site,
        string title,
        string status,
        string reference,
        string summary,
        string metadataJson,
        DateTimeOffset now,
        CancellationToken ct)
    {
        var existing = await db.NocRecords
            .FirstOrDefaultAsync(r => r.Domain == domain && r.Reference == reference, ct);

        if (existing is null)
        {
            db.NocRecords.Add(new NocRecord
            {
                Id = Guid.CreateVersion7(),
                Domain = domain,
                Site = site,
                Title = title.Length > 200 ? title[..200] : title,
                Status = status,
                Reference = reference.Length > 200 ? reference[..200] : reference,
                Summary = summary.Length > 500 ? summary[..500] : summary,
                MetadataJson = metadataJson,
                CreatedBy = "infra-poller",
                CreatedAt = now,
                UpdatedAt = now,
            });
        }
        else
        {
            existing.Site = site;
            existing.Title = title.Length > 200 ? title[..200] : title;
            existing.Status = status;
            existing.Summary = summary.Length > 500 ? summary[..500] : summary;
            existing.MetadataJson = metadataJson;
            existing.UpdatedAt = now;
        }
    }
}

internal sealed class InfraLivePollerWorker(
    IServiceScopeFactory scopes,
    InfraLivePollerStore store,
    ILogger<InfraLivePollerWorker> log) : BackgroundService
{
    private readonly Dictionary<string, DateTimeOffset> _nextDue = new(StringComparer.Ordinal)
    {
        ["proxmox"] = DateTimeOffset.MinValue,
        ["k8s"] = DateTimeOffset.MinValue,
    };

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await Task.Delay(TimeSpan.FromSeconds(15), stoppingToken);
        while (!stoppingToken.IsCancellationRequested)
        {
            foreach (var kind in new[] { "proxmox", "k8s" })
            {
                try
                {
                    await using var scope = scopes.CreateAsyncScope();
                    var db = scope.ServiceProvider.GetRequiredService<Store>();
                    var (cfg, hasToken) = await store.LoadConfigAsync(db, kind, stoppingToken);
                    if (cfg.Enabled && hasToken && !string.IsNullOrWhiteSpace(cfg.BaseUrl) && DateTimeOffset.UtcNow >= _nextDue[kind])
                    {
                        var (ok, err, count) = await store.SyncNowAsync(db, kind, stoppingToken);
                        _nextDue[kind] = DateTimeOffset.UtcNow.AddSeconds(Math.Clamp(cfg.PollIntervalSeconds, 60, 86_400));
                        if (!ok) log.LogWarning("Infra connector {Kind} sync failed: {Error}", kind, err);
                        else log.LogInformation("Infra connector {Kind} synced {Count} items.", kind, count);
                    }
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    return;
                }
                catch (Exception ex)
                {
                    log.LogWarning(ex, "Infra connector {Kind} polling iteration failed.", kind);
                }
            }
            await Task.Delay(TimeSpan.FromSeconds(30), stoppingToken);
        }
    }
}

internal static class InfraLivePollers
{
    public static void Map(WebApplication app)
    {
        var grp = app.MapGroup("/api/v1/noc/connectors").RequireAuthorization();
        grp.MapGet("/{kind}/config", GetConfig).RequireAuthorization("Admin");
        grp.MapPut("/{kind}/config", SaveConfig).RequireAuthorization("Admin");
        grp.MapGet("/{kind}/status", GetStatus).RequireAuthorization("Operate");
        grp.MapPost("/{kind}/sync", TriggerSync).RequireAuthorization("Operate");
    }

    private static async Task<IResult> GetConfig(string kind, Store db, InfraLivePollerStore store, CancellationToken ct)
    {
        if (!InfraLivePollerStore.IsValidKind(kind)) return Results.BadRequest(new { error = "Unsupported connector kind." });
        var (cfg, hasToken) = await store.LoadConfigAsync(db, kind, ct);
        var rt = store.GetRuntimeSnapshot(kind);
        return Results.Ok(new
        {
            kind,
            configured = !string.IsNullOrWhiteSpace(cfg.BaseUrl) && hasToken,
            enabled = cfg.Enabled,
            baseUrl = cfg.BaseUrl,
            site = cfg.Site,
            clusterName = cfg.ClusterName,
            pollIntervalSeconds = cfg.PollIntervalSeconds,
            hasToken,
            lastSyncAt = rt.LastSyncAt,
            lastError = rt.LastError,
            lastSyncedCount = rt.LastSyncedCount,
        });
    }

    private static async Task<IResult> SaveConfig(string kind, InfraConnectorConfigInput input, HttpContext c, Store db, InfraLivePollerStore store, CancellationToken ct)
    {
        if (!InfraLivePollerStore.IsValidKind(kind)) return Results.BadRequest(new { error = "Unsupported connector kind." });
        var (ok, error, cfg, hasToken) = await store.SaveConfigAsync(db, c, kind, input, ct);
        if (!ok || cfg is null) return Results.BadRequest(new { error });
        var rt = store.GetRuntimeSnapshot(kind);
        return Results.Ok(new
        {
            kind,
            configured = !string.IsNullOrWhiteSpace(cfg.BaseUrl) && hasToken,
            enabled = cfg.Enabled,
            baseUrl = cfg.BaseUrl,
            site = cfg.Site,
            clusterName = cfg.ClusterName,
            pollIntervalSeconds = cfg.PollIntervalSeconds,
            hasToken,
            lastSyncAt = rt.LastSyncAt,
            lastError = rt.LastError,
            lastSyncedCount = rt.LastSyncedCount,
        });
    }

    private static async Task<IResult> GetStatus(string kind, Store db, InfraLivePollerStore store, CancellationToken ct)
    {
        if (!InfraLivePollerStore.IsValidKind(kind)) return Results.BadRequest(new { error = "Unsupported connector kind." });
        var (cfg, hasToken) = await store.LoadConfigAsync(db, kind, ct);
        var rt = store.GetRuntimeSnapshot(kind);
        return Results.Ok(new
        {
            kind,
            configured = !string.IsNullOrWhiteSpace(cfg.BaseUrl) && hasToken,
            enabled = cfg.Enabled,
            site = cfg.Site,
            clusterName = cfg.ClusterName,
            pollIntervalSeconds = cfg.PollIntervalSeconds,
            lastSyncAt = rt.LastSyncAt,
            lastError = rt.LastError,
            lastSyncedCount = rt.LastSyncedCount,
        });
    }

    private static async Task<IResult> TriggerSync(string kind, HttpContext c, Store db, InfraLivePollerStore store, CancellationToken ct)
    {
        if (!InfraLivePollerStore.IsValidKind(kind)) return Results.BadRequest(new { error = "Unsupported connector kind." });
        var (ok, error, synced) = await store.SyncNowAsync(db, kind, ct);
        db.Activities.Add(new Activity
        {
            Entity = "InfraConnector",
            EntityId = kind,
            Actor = c.User.Identity?.Name ?? "system",
            Action = "Sync",
            Detail = $"ok={ok}; synced={synced}",
            At = DateTimeOffset.UtcNow,
        });
        await db.SaveChangesAsync(ct);
        var rt = store.GetRuntimeSnapshot(kind);
        return Results.Ok(new
        {
            kind,
            ok,
            error,
            syncedCount = synced,
            lastSyncAt = rt.LastSyncAt,
            lastError = rt.LastError,
            lastSyncedCount = rt.LastSyncedCount,
        });
    }
}
