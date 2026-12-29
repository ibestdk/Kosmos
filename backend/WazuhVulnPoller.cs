using System.Net.Http.Headers;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed record WazuhIndexerConfigState(
    bool Enabled,
    string BaseUrl,
    string Username,
    string Site,
    string SourceInstance,
    string ClusterName,
    string IndexPattern,
    int PollIntervalSeconds,
    bool InsecureSkipVerify);

public sealed record WazuhIndexerConfigInput(
    bool Enabled,
    string? BaseUrl,
    string? Username,
    string? Password,
    bool ClearPassword,
    string? Site,
    string? SourceInstance,
    string? ClusterName,
    string? IndexPattern,
    int? PollIntervalSeconds,
    bool InsecureSkipVerify);

internal sealed class WazuhVulnPollerStore(IDataProtectionProvider protection)
{
    private const string ConfigKey = "WazuhIndexer:Config";
    private const string PasswordKey = "WazuhIndexer:ProtectedPassword";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly IDataProtector _protector = protection.CreateProtector("Kosmos.WazuhIndexer.Password.v1");

    public DateTimeOffset? LastSyncAt { get; private set; }
    public int LastSyncedAgents { get; private set; }
    public int LastSyncedFindings { get; private set; }
    public string? LastError { get; private set; }

    public async Task<(WazuhIndexerConfigState Config, bool HasPassword)> LoadConfigAsync(Store db, CancellationToken ct)
    {
        var rows = await db.Settings.AsNoTracking()
            .Where(s => s.Key == ConfigKey || s.Key == PasswordKey)
            .ToListAsync(ct);
        var cfgRow = rows.FirstOrDefault(s => s.Key == ConfigKey);
        var pwdRow = rows.FirstOrDefault(s => s.Key == PasswordKey);

        var cfg = new WazuhIndexerConfigState(
            Enabled: false,
            BaseUrl: "",
            Username: "",
            Site: "ReadyIDC",
            SourceInstance: "wazuh-prod",
            ClusterName: "wazuh",
            IndexPattern: "wazuh-states-vulnerabilities-*",
            PollIntervalSeconds: 3600,
            InsecureSkipVerify: true);

        if (cfgRow is not null && !string.IsNullOrWhiteSpace(cfgRow.Value))
        {
            try
            {
                var parsed = JsonSerializer.Deserialize<WazuhIndexerConfigState>(cfgRow.Value, JsonOptions);
                if (parsed is not null) cfg = parsed;
            }
            catch { /* use default */ }
        }

        return (cfg, pwdRow is not null && !string.IsNullOrWhiteSpace(pwdRow.Value));
    }

    private async Task<string?> LoadPasswordAsync(Store db, CancellationToken ct)
    {
        var row = await db.Settings.AsNoTracking().SingleOrDefaultAsync(s => s.Key == PasswordKey, ct);
        if (row is null || string.IsNullOrWhiteSpace(row.Value)) return null;
        try { return _protector.Unprotect(row.Value); }
        catch { return null; }
    }

    public async Task<(bool Ok, string? Error, WazuhIndexerConfigState? Config, bool HasPassword)> SaveConfigAsync(
        Store db, HttpContext http, WazuhIndexerConfigInput input, CancellationToken ct)
    {
        var baseUrl = (input.BaseUrl ?? "").Trim().TrimEnd('/');
        if (!string.IsNullOrEmpty(baseUrl))
        {
            if (baseUrl.Length > 500 || !SafeData.WebUri(baseUrl, out _))
                return (false, "Wazuh Indexer URL must be a valid http(s) URL without embedded credentials.", null, false);
        }
        else if (input.Enabled)
        {
            return (false, "Wazuh Indexer URL is required when CVE polling is enabled.", null, false);
        }

        var username = (input.Username ?? "").Trim();
        var site = string.IsNullOrWhiteSpace(input.Site) ? "ReadyIDC" : input.Site.Trim();
        var instance = string.IsNullOrWhiteSpace(input.SourceInstance) ? "wazuh-prod" : input.SourceInstance.Trim();
        var cluster = string.IsNullOrWhiteSpace(input.ClusterName) ? "wazuh" : input.ClusterName.Trim();
        var pattern = string.IsNullOrWhiteSpace(input.IndexPattern) ? "wazuh-states-vulnerabilities-*" : input.IndexPattern.Trim();
        if (pattern.Length > 120 || pattern.Any(c => !char.IsLetterOrDigit(c) && c is not ('-' or '_' or '*' or '.')))
            return (false, "Index pattern contains invalid characters.", null, false);

        var pollSec = Math.Clamp(input.PollIntervalSeconds ?? 3600, 300, 86400);
        var cfg = new WazuhIndexerConfigState(
            input.Enabled, baseUrl, username, site, instance, cluster, pattern, pollSec, input.InsecureSkipVerify);
        var cfgJson = JsonSerializer.Serialize(cfg, JsonOptions);

        var existingCfg = await db.Settings.SingleOrDefaultAsync(s => s.Key == ConfigKey, ct);
        if (existingCfg is null) db.Settings.Add(new Setting { Key = ConfigKey, Value = cfgJson });
        else existingCfg.Value = cfgJson;

        var existingPwd = await db.Settings.SingleOrDefaultAsync(s => s.Key == PasswordKey, ct);
        if (input.ClearPassword)
        {
            if (existingPwd is not null) db.Settings.Remove(existingPwd);
        }
        else if (!string.IsNullOrWhiteSpace(input.Password))
        {
            var encrypted = _protector.Protect(input.Password.Trim());
            if (existingPwd is null) db.Settings.Add(new Setting { Key = PasswordKey, Value = encrypted });
            else existingPwd.Value = encrypted;
        }

        // Auto-grant the configuring Admin access to this vulnerability site so immediate verification works cleanly
        var userId = http.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (!string.IsNullOrWhiteSpace(userId) && !string.IsNullOrWhiteSpace(site))
        {
            var hasGrant = await db.VulnerabilitySiteGrants.AnyAsync(g => g.UserId == userId && g.Site == site, ct);
            if (!hasGrant && await db.Sites.AnyAsync(s => s.Name == site, ct))
            {
                db.VulnerabilitySiteGrants.Add(new VulnerabilitySiteGrant
                {
                    UserId = userId,
                    Site = site,
                });
            }
        }

        Operations.Record(db, http, "Setting", Guid.Empty, "Updated Wazuh Indexer CVE poller configuration",
            $"Enabled={cfg.Enabled}, Site={cfg.Site}, Instance={cfg.SourceInstance}, Cluster={cfg.ClusterName}");
        await db.SaveChangesAsync(ct);

        var (_, hasPwd) = await LoadConfigAsync(db, ct);
        return (true, null, cfg, hasPwd);
    }

    public async Task<(bool Ok, string? Error, int SyncedAgents, int SyncedFindings)> SyncNowAsync(Store db, CancellationToken ct)
    {
        var (cfg, hasPwd) = await LoadConfigAsync(db, ct);
        if (string.IsNullOrWhiteSpace(cfg.BaseUrl) || string.IsNullOrWhiteSpace(cfg.Username) || !hasPwd)
        {
            LastError = "Wazuh Indexer URL, username, and password must be configured before syncing.";
            return (false, LastError, 0, 0);
        }

        var password = await LoadPasswordAsync(db, ct);
        if (string.IsNullOrWhiteSpace(password))
        {
            LastError = "Stored Wazuh Indexer password could not be decrypted. Re-save credentials in Admin settings.";
            return (false, LastError, 0, 0);
        }

        var searchUrl = $"{cfg.BaseUrl}/{cfg.IndexPattern}/_search";
        if (!Uri.TryCreate(searchUrl, UriKind.Absolute, out var searchUri))
        {
            LastError = "Invalid Wazuh Indexer search URL.";
            return (false, LastError, 0, 0);
        }

        using var handler = new HttpClientHandler { AllowAutoRedirect = false };
        if (cfg.InsecureSkipVerify)
            handler.ServerCertificateCustomValidationCallback = (_, _, _, _) => true;

        using var client = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromSeconds(25),
            MaxResponseContentBufferSize = 16 * 1024 * 1024,
        };
        var basic = Convert.ToBase64String(Encoding.UTF8.GetBytes($"{cfg.Username}:{password}"));
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Basic", basic);
        client.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        var rawHits = new List<JsonElement>();
        JsonElement? searchAfter = null;
        const int pageSize = 1000;
        const int maxTotal = 10_000;

        try
        {
            while (rawHits.Count < maxTotal)
            {
                var queryObj = new Dictionary<string, object?>
                {
                    ["size"] = pageSize,
                    ["track_total_hits"] = false,
                    ["_source"] = new[] { "agent", "package", "vulnerability", "wazuh" },
                    ["sort"] = new object[]
                    {
                        new Dictionary<string, object> { ["_id"] = "asc" },
                    },
                };
                if (searchAfter.HasValue) queryObj["search_after"] = searchAfter.Value;

                using var req = new HttpRequestMessage(HttpMethod.Post, searchUri)
                {
                    Content = new StringContent(JsonSerializer.Serialize(queryObj), Encoding.UTF8, "application/json"),
                };
                using var resp = await client.SendAsync(req, ct);
                if (!resp.IsSuccessStatusCode)
                {
                    var body = await resp.Content.ReadAsStringAsync(ct);
                    if (body.Length > 200) body = body[..200];
                    LastError = $"Wazuh Indexer returned HTTP {(int)resp.StatusCode}: {SafeData.Text(body)}";
                    return (false, LastError, 0, 0);
                }

                await using var stream = await resp.Content.ReadAsStreamAsync(ct);
                using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct);
                if (!doc.RootElement.TryGetProperty("hits", out var hitsWrap)
                    || !hitsWrap.TryGetProperty("hits", out var hitsArr)
                    || hitsArr.ValueKind != JsonValueKind.Array)
                    break;

                var batchCount = 0;
                JsonElement? lastSort = null;
                foreach (var hit in hitsArr.EnumerateArray())
                {
                    rawHits.Add(hit.Clone());
                    batchCount++;
                    if (hit.TryGetProperty("sort", out var sortEl) && sortEl.ValueKind == JsonValueKind.Array)
                        lastSort = sortEl.Clone();
                }

                if (batchCount < pageSize || !lastSort.HasValue) break;
                searchAfter = lastSort;
            }
        }
        catch (Exception ex)
        {
            LastError = SafeData.Text(ex.Message) ?? "Wazuh Indexer request failed.";
            return (false, LastError, 0, 0);
        }

        // Persist into existing VulnerabilityInventory tables
        var now = DateTimeOffset.UtcNow;
        var site = await db.Sites.AsNoTracking().SingleOrDefaultAsync(s => s.Name == cfg.Site, ct);
        if (site is null)
        {
            LastError = $"Site '{cfg.Site}' does not exist in KOSMOS. Create it in Settings first.";
            return (false, LastError, 0, 0);
        }

        var integration = await db.Integrations.SingleOrDefaultAsync(
            i => i.Source == "wazuh" && i.Site == cfg.Site && i.Instance == cfg.SourceInstance, ct);
        if (integration is null)
        {
            integration = new Integration
            {
                Id = Guid.CreateVersion7(),
                Name = $"Wazuh ({cfg.SourceInstance})",
                Source = "wazuh",
                Instance = cfg.SourceInstance,
                Site = site.Name,
                Environment = site.Environment,
                Demo = false,
            };
            db.Integrations.Add(integration);
            await db.SaveChangesAsync(ct);
        }

        var streamRow = await db.VulnerabilityStreams.SingleOrDefaultAsync(
            s => s.IntegrationId == integration.Id && s.ClusterName == cfg.ClusterName && s.Active, ct);
        if (streamRow is null)
        {
            streamRow = new VulnerabilityStream
            {
                Id = Guid.CreateVersion7(),
                IntegrationId = integration.Id,
                Site = site.Name,
                Instance = integration.Instance,
                ClusterName = cfg.ClusterName,
                KeyHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"poller:{integration.Id}:{cfg.ClusterName}"))).ToLowerInvariant(),
                Generation = 1,
                Active = true,
                CreatedAt = now,
                UpdatedAt = now,
            };
            db.VulnerabilityStreams.Add(streamRow);
            await db.SaveChangesAsync(ct);
        }

        // Group hits by agent.id
        var byAgent = new Dictionary<string, (string AgentName, List<ParsedVulnHit> Hits)>(StringComparer.OrdinalIgnoreCase);
        foreach (var hit in rawHits)
        {
            var docId = hit.TryGetProperty("_id", out var idEl) ? idEl.GetString() ?? "" : "";
            if (!hit.TryGetProperty("_source", out var src) || src.ValueKind != JsonValueKind.Object) continue;
            var agentEl = src.TryGetProperty("agent", out var a) && a.ValueKind == JsonValueKind.Object ? a : default;
            var agentId = agentEl.ValueKind == JsonValueKind.Object && agentEl.TryGetProperty("id", out var aid) ? aid.GetString()?.Trim() ?? "" : "";
            var agentName = agentEl.ValueKind == JsonValueKind.Object && agentEl.TryGetProperty("name", out var anm) ? anm.GetString()?.Trim() ?? "" : "";
            if (string.IsNullOrWhiteSpace(agentId)) continue;
            if (string.IsNullOrWhiteSpace(agentName)) agentName = $"wazuh-agent-{agentId}";

            var vulnEl = src.TryGetProperty("vulnerability", out var v) && v.ValueKind == JsonValueKind.Object ? v : default;
            var pkgEl = src.TryGetProperty("package", out var p) && p.ValueKind == JsonValueKind.Object ? p : default;
            var vulnId = vulnEl.ValueKind == JsonValueKind.Object && vulnEl.TryGetProperty("id", out var vid) ? vid.GetString()?.Trim() ?? "" : "";
            if (string.IsNullOrWhiteSpace(vulnId)) continue;

            var enumeration = vulnEl.ValueKind == JsonValueKind.Object && vulnEl.TryGetProperty("enumeration", out var ven) ? ven.GetString()?.Trim() ?? "CVE" : "CVE";
            var severity = vulnEl.ValueKind == JsonValueKind.Object && vulnEl.TryGetProperty("severity", out var vsev) ? NormalizeSeverity(vsev.GetString()) : "Unknown";
            double? score = null;
            if (vulnEl.ValueKind == JsonValueKind.Object && vulnEl.TryGetProperty("score", out var vsc) && vsc.ValueKind == JsonValueKind.Object && vsc.TryGetProperty("base", out var vb) && vb.ValueKind == JsonValueKind.Number && vb.TryGetDouble(out var d) && d >= 0 && d <= 10)
                score = Math.Round(d, 1);
            bool? underEval = vulnEl.ValueKind == JsonValueKind.Object && vulnEl.TryGetProperty("under_evaluation", out var vue) && (vue.ValueKind is JsonValueKind.True or JsonValueKind.False) ? vue.GetBoolean() : null;
            DateTimeOffset? detectedAt = vulnEl.ValueKind == JsonValueKind.Object && vulnEl.TryGetProperty("detected_at", out var vdt) && DateTimeOffset.TryParse(vdt.GetString(), out var parsedDt) ? parsedDt.ToUniversalTime() : null;

            var pkgName = pkgEl.ValueKind == JsonValueKind.Object && pkgEl.TryGetProperty("name", out var pn) ? pn.GetString()?.Trim() ?? "unknown" : "unknown";
            var pkgVer = pkgEl.ValueKind == JsonValueKind.Object && pkgEl.TryGetProperty("version", out var pv) ? pv.GetString()?.Trim() ?? "" : "";
            var pkgArch = pkgEl.ValueKind == JsonValueKind.Object && pkgEl.TryGetProperty("architecture", out var pa) ? pa.GetString()?.Trim() : null;
            var pkgType = pkgEl.ValueKind == JsonValueKind.Object && pkgEl.TryGetProperty("type", out var pt) ? pt.GetString()?.Trim() : null;

            var keyDocId = string.IsNullOrWhiteSpace(docId) ? $"{agentId}:{vulnId}:{pkgName}:{pkgVer}" : docId;
            if (keyDocId.Length > 200) keyDocId = keyDocId[..200];

            if (!byAgent.TryGetValue(agentId, out var bucket))
            {
                bucket = (agentName, []);
                byAgent[agentId] = bucket;
            }
            bucket.Hits.Add(new ParsedVulnHit(keyDocId, enumeration, vulnId, pkgName, pkgVer, pkgArch, pkgType, severity, score, underEval, detectedAt));
        }

        var totalPersisted = 0;
        foreach (var (agentId, (agentName, hits)) in byAgent)
        {
            var identity = await db.Identities.SingleOrDefaultAsync(
                i => i.Source == "wazuh" && i.Site == site.Name && i.Instance == integration.Instance && i.ExternalId == agentId, ct);
            Guid assetId;
            if (identity is null)
            {
                var existingAsset = await db.Assets.FirstOrDefaultAsync(a => a.Site == site.Name && a.Name == agentName, ct);
                if (existingAsset is null)
                {
                    existingAsset = new Asset
                    {
                        Id = Guid.CreateVersion7(),
                        Name = agentName.Length > 200 ? agentName[..200] : agentName,
                        Site = site.Name,
                        Environment = site.Environment,
                        Group = "Wazuh",
                        Status = "Healthy",
                        StatusAt = now,
                        LastSeen = now,
                        Demo = false,
                    };
                    db.Assets.Add(existingAsset);
                    await db.SaveChangesAsync(ct);
                }
                assetId = existingAsset.Id;
                db.Identities.Add(new AssetIdentity
                {
                    Id = Guid.CreateVersion7(),
                    AssetId = assetId,
                    Source = "wazuh",
                    Instance = integration.Instance,
                    Site = site.Name,
                    ExternalId = agentId,
                });
                await db.SaveChangesAsync(ct);
            }
            else
            {
                assetId = identity.AssetId;
            }

            await using var tx = await db.Database.BeginTransactionAsync(ct);
            var agentState = await db.VulnerabilityAgentStates.SingleOrDefaultAsync(
                s => s.StreamId == streamRow.Id && s.AgentId == agentId, ct);
            if (agentState is null)
            {
                agentState = new VulnerabilityAgentState
                {
                    Id = Guid.CreateVersion7(),
                    StreamId = streamRow.Id,
                    AgentId = agentId,
                    Site = site.Name,
                    AssetId = assetId,
                    Generation = streamRow.Generation,
                    FinalizedSequence = 1,
                    LastCompleteAt = now,
                    LastAttemptAt = now,
                    LastOutcome = "Complete",
                    FindingCount = hits.Count,
                    CoverageConfirmed = true,
                };
                db.VulnerabilityAgentStates.Add(agentState);
                await db.SaveChangesAsync(ct);
            }
            else
            {
                agentState.AssetId = assetId;
                agentState.FinalizedSequence += 1;
                agentState.LastCompleteAt = now;
                agentState.LastAttemptAt = now;
                agentState.LastOutcome = "Complete";
                agentState.FindingCount = hits.Count;
                agentState.CoverageConfirmed = true;
            }

            await db.VulnerabilityFindings.Where(f => f.AgentStateId == agentState.Id).ExecuteDeleteAsync(ct);
            var seenDocs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var h in hits)
            {
                if (!seenDocs.Add(h.DocId)) continue;
                db.VulnerabilityFindings.Add(new VulnerabilityFinding
                {
                    Id = Guid.CreateVersion7(),
                    AgentStateId = agentState.Id,
                    Site = site.Name,
                    AssetId = assetId,
                    ProviderDocumentId = h.DocId,
                    Enumeration = h.Enumeration.Length > 32 ? h.Enumeration[..32] : h.Enumeration,
                    VulnerabilityId = h.VulnId.Length > 128 ? h.VulnId[..128] : h.VulnId,
                    Package = h.Package.Length > 200 ? h.Package[..200] : h.Package,
                    Version = h.Version.Length > 120 ? h.Version[..120] : h.Version,
                    Architecture = h.Arch is { Length: > 64 } ? h.Arch[..64] : h.Arch,
                    PackageType = h.PackageType is { Length: > 64 } ? h.PackageType[..64] : h.PackageType,
                    Severity = h.Severity,
                    BaseScore = h.Score,
                    UnderEvaluation = h.UnderEval,
                    DetectedAt = h.DetectedAt,
                    ObservedAt = now,
                    ReceivedAt = now,
                });
                totalPersisted++;
            }

            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
        }

        LastSyncAt = now;
        LastSyncedAgents = byAgent.Count;
        LastSyncedFindings = totalPersisted;
        LastError = null;
        return (true, null, byAgent.Count, totalPersisted);
    }

    private static string NormalizeSeverity(string? raw) => (raw ?? "").Trim().ToLowerInvariant() switch
    {
        "critical" => "Critical",
        "high" => "High",
        "medium" => "Medium",
        "low" => "Low",
        _ => "Unknown",
    };

    private sealed record ParsedVulnHit(
        string DocId,
        string Enumeration,
        string VulnId,
        string Package,
        string Version,
        string? Arch,
        string? PackageType,
        string Severity,
        double? Score,
        bool? UnderEval,
        DateTimeOffset? DetectedAt);
}

internal static class WazuhVulnPollerApi
{
    public static void Map(WebApplication app)
    {
        var admin = app.MapGroup("/api/v1/vulnerabilities").RequireAuthorization("Admin");
        admin.MapGet("/wazuh-config", async (Store db, WazuhVulnPollerStore store, CancellationToken ct) =>
        {
            var (cfg, hasPassword) = await store.LoadConfigAsync(db, ct);
            return Results.Ok(new
            {
                configured = !string.IsNullOrWhiteSpace(cfg.BaseUrl) && hasPassword,
                enabled = cfg.Enabled,
                baseUrl = cfg.BaseUrl,
                username = cfg.Username,
                hasPassword,
                site = cfg.Site,
                sourceInstance = cfg.SourceInstance,
                clusterName = cfg.ClusterName,
                indexPattern = cfg.IndexPattern,
                pollIntervalSeconds = cfg.PollIntervalSeconds,
                insecureSkipVerify = cfg.InsecureSkipVerify,
                lastSyncAt = store.LastSyncAt,
                lastSyncedAgents = store.LastSyncedAgents,
                lastSyncedFindings = store.LastSyncedFindings,
                lastError = store.LastError,
            });
        });

        admin.MapPut("/wazuh-config", async (WazuhIndexerConfigInput input, Store db, HttpContext http, WazuhVulnPollerStore store, CancellationToken ct) =>
        {
            var (ok, error, cfg, hasPassword) = await store.SaveConfigAsync(db, http, input, ct);
            if (!ok || cfg is null) return Results.BadRequest(new { error = error ?? "Invalid Wazuh Indexer settings." });
            return Results.Ok(new
            {
                configured = !string.IsNullOrWhiteSpace(cfg.BaseUrl) && hasPassword,
                enabled = cfg.Enabled,
                baseUrl = cfg.BaseUrl,
                username = cfg.Username,
                hasPassword,
                site = cfg.Site,
                sourceInstance = cfg.SourceInstance,
                clusterName = cfg.ClusterName,
                indexPattern = cfg.IndexPattern,
                pollIntervalSeconds = cfg.PollIntervalSeconds,
                insecureSkipVerify = cfg.InsecureSkipVerify,
            });
        });

        admin.MapPost("/wazuh-sync", async (Store db, WazuhVulnPollerStore store, CancellationToken ct) =>
        {
            var (ok, error, agents, findings) = await store.SyncNowAsync(db, ct);
            if (!ok) return Results.BadRequest(new { error = error ?? "Wazuh CVE sync failed." });
            return Results.Ok(new { ok = true, syncedAgents = agents, syncedFindings = findings, lastSyncAt = store.LastSyncAt });
        });
    }
}

internal sealed class WazuhVulnPollerWorker(IServiceScopeFactory scopes, WazuhVulnPollerStore store, ILogger<WazuhVulnPollerWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        try { await Task.Delay(TimeSpan.FromSeconds(20), ct); }
        catch (OperationCanceledException) { return; }

        while (!ct.IsCancellationRequested)
        {
            var delaySeconds = 300;
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<Store>();
                var (cfg, hasPassword) = await store.LoadConfigAsync(db, ct);
                delaySeconds = Math.Clamp(cfg.PollIntervalSeconds, 300, 86400);
                if (cfg.Enabled && !string.IsNullOrWhiteSpace(cfg.BaseUrl) && hasPassword)
                {
                    var (ok, err, agents, findings) = await store.SyncNowAsync(db, ct);
                    if (ok) log.LogInformation("Wazuh Indexer CVE sync complete: {Agents} agents, {Findings} findings", agents, findings);
                    else log.LogWarning("Wazuh Indexer CVE sync skipped/failed: {Error}", err);
                }
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogWarning("Wazuh Indexer CVE poll error ({Type})", ex.GetType().Name);
            }

            try { await Task.Delay(TimeSpan.FromSeconds(delaySeconds), ct); }
            catch (OperationCanceledException) { break; }
        }
    }
}
