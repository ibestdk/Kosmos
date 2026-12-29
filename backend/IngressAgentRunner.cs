using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Kosmos;

/// <summary>
/// Unified hardened KOSMOS Ingress &amp; NetBird Router Agent.
/// Invoked via: dotnet Kosmos.Api.dll ingress-agent
/// Supports 4 providers via KOSMOS_INGRESS_PROVIDER: traefik | npm | k3s | netbird-router.
/// </summary>
internal static partial class IngressAgentRunner
{
    internal static readonly string AgentVersion = ResolveAgentVersion();
    private const long DefaultSpoolLimitBytes = 64L * 1024 * 1024;
    private static readonly JsonSerializerOptions JsonOpts = new(JsonSerializerDefaults.Web);

    private static string ResolveAgentVersion()
    {
        var raw = typeof(IngressAgentRunner).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
            ?? typeof(IngressAgentRunner).Assembly.GetName().Version?.ToString(3)
            ?? "0.25.1";
        var plus = raw.IndexOf('+');
        return plus > 0 ? raw[..plus] : raw;
    }

    [GeneratedRegex(@"^\[(?<time>[^\]]+)\]\s+-\s+(?<status>\d{3})\s+(?<upstatus>\d{3}|-)\s+-\s+(?<method>[A-Z]+)\s+(?<scheme>https?)\s+(?<host>\S+)\s+""(?<path>[^""]*)""\s+\[Client\s+(?<ip>[^\]]+)\].*?\[Sent-to\s+(?<backend>[^\]]+)\]\s+""(?<ua>[^""]*)""", RegexOptions.CultureInvariant)]
    private static partial Regex NpmAccessLogRegex();

    [GeneratedRegex(@"^(?<ip>\S+)\s+\S+\s+\S+\s+\[(?<time>[^\]]+)\]\s+""(?<method>[A-Z]+)\s+(?<path>\S+)\s+HTTP/[^""]+""\s+(?<status>\d{3})\s+\d+\s+""[^""]*""\s+""(?<ua>[^""]*)""", RegexOptions.CultureInvariant)]
    private static partial Regex NginxCombinedRegex();

    public static async Task Run()
    {
        var serverUrl = (Environment.GetEnvironmentVariable("KOSMOS_URL") ?? "").Trim().TrimEnd('/');
        var key = (Environment.GetEnvironmentVariable("KOSMOS_INGESTION_KEY") ?? "").Trim();
        var provider = (Environment.GetEnvironmentVariable("KOSMOS_INGRESS_PROVIDER") ?? "traefik").Trim().ToLowerInvariant();
        var nodeName = (Environment.GetEnvironmentVariable("KOSMOS_NODE_NAME") ?? Environment.MachineName).Trim();
        var clusterGroup = (Environment.GetEnvironmentVariable("KOSMOS_CLUSTER_GROUP") ?? $"{provider}-default").Trim();
        var spoolDir = (Environment.GetEnvironmentVariable("KOSMOS_SPOOL_DIR") ?? "/tmp/kosmos-agent-spool").Trim();
        var flushSeconds = Math.Clamp(int.TryParse(Environment.GetEnvironmentVariable("KOSMOS_FLUSH_SECONDS"), out var fs) ? fs : 2, 1, 30);
        var snapshotSeconds = Math.Clamp(int.TryParse(Environment.GetEnvironmentVariable("KOSMOS_SNAPSHOT_SECONDS"), out var ss) ? ss : 30, 10, 600);

        if (string.IsNullOrWhiteSpace(serverUrl) || string.IsNullOrWhiteSpace(key))
        {
            Console.Error.WriteLine("[kosmos-ingress-agent] KOSMOS_URL and KOSMOS_INGESTION_KEY are required.");
            Environment.ExitCode = 2;
            return;
        }
        if (provider is not ("traefik" or "npm" or "k3s" or "netbird-router"))
        {
            Console.Error.WriteLine($"[kosmos-ingress-agent] Unsupported KOSMOS_INGRESS_PROVIDER '{provider}'. Expected traefik|npm|k3s|netbird-router.");
            Environment.ExitCode = 2;
            return;
        }

        Directory.CreateDirectory(spoolDir);
        using var cts = new CancellationTokenSource();
        Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };
        AppDomain.CurrentDomain.ProcessExit += (_, _) => cts.Cancel();

        using var kosmosHttp = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        kosmosHttp.DefaultRequestHeaders.Add("X-Ingestion-Key", key);
        kosmosHttp.DefaultRequestHeaders.UserAgent.ParseAdd($"KOSMOS-IngressAgent/{AgentVersion}");

        Console.WriteLine($"[kosmos-ingress-agent] Starting v{AgentVersion} provider={provider} node={nodeName} cluster={clusterGroup} server={serverUrl}");

        if (provider == "netbird-router")
        {
            await RunNetBirdRouterLoopAsync(kosmosHttp, serverUrl, nodeName, spoolDir, flushSeconds, cts.Token);
            return;
        }

        var logQueue = new ConcurrentQueue<IngressPlatform.BatchLogItem>();
        long droppedEvents = 0;

        var tasks = new List<Task>
        {
            BatchShipperLoopAsync(kosmosHttp, serverUrl, provider, nodeName, clusterGroup, spoolDir, flushSeconds, logQueue, () => Interlocked.Read(ref droppedEvents), cts.Token),
            SnapshotLoopAsync(kosmosHttp, serverUrl, provider, nodeName, clusterGroup, spoolDir, snapshotSeconds, () => Interlocked.Read(ref droppedEvents), cts.Token),
        };

        if (provider == "traefik")
        {
            var logPath = Environment.GetEnvironmentVariable("TRAEFIK_ACCESS_LOG") ?? "/var/log/traefik/access.log";
            tasks.Add(TailFileLoopAsync(logPath, line =>
            {
                var item = ParseTraefikAccessLine(line);
                if (item is not null) EnqueueBounded(logQueue, item, ref droppedEvents);
            }, cts.Token));
        }
        else if (provider == "npm")
        {
            var npmDataDir = Environment.GetEnvironmentVariable("NPM_DATA_DIR") ?? "/npm-data";
            tasks.Add(TailNpmLogsLoopAsync(Path.Combine(npmDataDir, "logs"), line =>
            {
                var item = ParseNpmAccessLine(line);
                if (item is not null) EnqueueBounded(logQueue, item, ref droppedEvents);
            }, cts.Token));
        }
        else if (provider == "k3s")
        {
            tasks.Add(K3sPodLogLoopAsync(line =>
            {
                var item = ParseTraefikAccessLine(line) ?? ParseNginxCombinedLine(line);
                if (item is not null) EnqueueBounded(logQueue, item, ref droppedEvents);
            }, cts.Token));
        }

        try { await Task.WhenAll(tasks); }
        catch (OperationCanceledException) { }
    }

    private static void EnqueueBounded(ConcurrentQueue<IngressPlatform.BatchLogItem> queue, IngressPlatform.BatchLogItem item, ref long dropped)
    {
        if (queue.Count >= 10_000)
        {
            Interlocked.Increment(ref dropped);
            return;
        }
        queue.Enqueue(item);
    }

    private static async Task BatchShipperLoopAsync(
        HttpClient http,
        string serverUrl,
        string provider,
        string nodeName,
        string clusterGroup,
        string spoolDir,
        int flushSeconds,
        ConcurrentQueue<IngressPlatform.BatchLogItem> queue,
        Func<long> getDropped,
        CancellationToken ct)
    {
        var endpoint = $"{serverUrl}/api/v1/ingest/ingress/batch";
        while (!ct.IsCancellationRequested)
        {
            await DrainSpoolAsync(http, endpoint, spoolDir, "batch-", ct);

            var batch = new List<IngressPlatform.BatchLogItem>(250);
            while (batch.Count < 250 && queue.TryDequeue(out var item))
                batch.Add(item);

            if (batch.Count > 0)
            {
                var payload = new IngressPlatform.BatchLogInput(
                    provider, nodeName, clusterGroup, AgentVersion, GetDirBytes(spoolDir), getDropped(), [.. batch]);
                var ok = await PostGzipJsonAsync(http, endpoint, payload, ct);
                if (!ok) SpoolPayload(spoolDir, "batch-", payload);
            }

            await Task.Delay(TimeSpan.FromSeconds(flushSeconds), ct);
        }
    }

    private static async Task SnapshotLoopAsync(
        HttpClient http,
        string serverUrl,
        string provider,
        string nodeName,
        string clusterGroup,
        string spoolDir,
        int snapshotSeconds,
        Func<long> getDropped,
        CancellationToken ct)
    {
        var endpoint = $"{serverUrl}/api/v1/ingest/ingress/snapshot";
        while (!ct.IsCancellationRequested)
        {
            try
            {
                IngressPlatform.SnapshotInput? snapshot = provider switch
                {
                    "traefik" => await CollectTraefikSnapshotAsync(nodeName, clusterGroup, GetDirBytes(spoolDir), getDropped(), ct),
                    "npm" => await CollectNpmSnapshotAsync(nodeName, clusterGroup, GetDirBytes(spoolDir), getDropped(), ct),
                    "k3s" => await CollectK3sSnapshotAsync(nodeName, clusterGroup, GetDirBytes(spoolDir), getDropped(), ct),
                    _ => null,
                };
                if (snapshot is not null)
                {
                    var ok = await PostGzipJsonAsync(http, endpoint, snapshot, ct);
                    if (!ok) Console.Error.WriteLine($"[kosmos-ingress-agent] Snapshot delivery failed for {provider}:{nodeName}, will retry next cycle.");
                }
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                Console.Error.WriteLine($"[kosmos-ingress-agent] Snapshot collection error ({provider}): {ex.Message}");
            }

            await Task.Delay(TimeSpan.FromSeconds(snapshotSeconds), ct);
        }
    }

    // ==================== TRAEFIK COLLECTOR ====================
    private static async Task<IngressPlatform.SnapshotInput> CollectTraefikSnapshotAsync(
        string nodeName, string clusterGroup, long spoolBytes, long droppedEvents, CancellationToken ct)
    {
        var apiBase = (Environment.GetEnvironmentVariable("TRAEFIK_API_URL") ?? "http://traefik:8080").Trim().TrimEnd('/');
        var configDir = Environment.GetEnvironmentVariable("TRAEFIK_CONFIG_DIR") ?? "/etc/traefik";

        using var localHttp = new HttpClient { Timeout = TimeSpan.FromSeconds(8) };
        var version = "";
        var routes = new List<IngressPlatform.SnapshotRouteInput>();
        var serviceBackends = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);
        var serviceCount = 0;
        var middlewareCount = 0;

        try
        {
            var verJson = await localHttp.GetStringAsync($"{apiBase}/api/version", ct);
            using var verDoc = JsonDocument.Parse(verJson);
            if (verDoc.RootElement.TryGetProperty("Version", out var vProp)) version = vProp.GetString() ?? "";
        }
        catch { /* optional */ }

        try
        {
            var services = await FetchTraefikPaginatedArrayAsync(localHttp, apiBase, "/api/http/services", ct);
            serviceCount = services.Count;
            foreach (var svc in services)
            {
                var name = svc.TryGetProperty("name", out var n) ? n.GetString() ?? "" : "";
                if (string.IsNullOrEmpty(name)) continue;
                var servers = new List<string>();
                if (svc.TryGetProperty("loadBalancer", out var lb) && lb.TryGetProperty("servers", out var srvArr) && srvArr.ValueKind == JsonValueKind.Array)
                {
                    foreach (var srv in srvArr.EnumerateArray())
                    {
                        if (srv.TryGetProperty("url", out var u) && !string.IsNullOrWhiteSpace(u.GetString()))
                            servers.Add(u.GetString()!.Trim());
                    }
                }
                serviceBackends[name] = [.. servers];
            }
        }
        catch { /* optional */ }

        try
        {
            var middlewares = await FetchTraefikPaginatedArrayAsync(localHttp, apiBase, "/api/http/middlewares", ct);
            middlewareCount = middlewares.Count;
        }
        catch { /* optional */ }

        // Recursive YAML file tree scan (maps project folders + detects stray *.bak files)
        var files = ScanTraefikConfigFiles(configDir, out var routerProjectMap);

        try
        {
            var routers = await FetchTraefikPaginatedArrayAsync(localHttp, apiBase, "/api/http/routers", ct);
            foreach (var rtr in routers)
            {
                var name = rtr.TryGetProperty("name", out var n) ? n.GetString() ?? "" : "";
                if (string.IsNullOrEmpty(name)) continue;
                var rule = rtr.TryGetProperty("rule", out var ru) ? ru.GetString() ?? "" : "";
                var svcName = rtr.TryGetProperty("service", out var sv) ? sv.GetString() ?? "" : "";
                var provider = rtr.TryGetProperty("provider", out var pr) ? pr.GetString() ?? "" : "";
                var status = rtr.TryGetProperty("status", out var st) ? st.GetString() ?? "enabled" : "enabled";
                var entryPoints = ReadStringArray(rtr, "entryPoints");
                var middlewares = ReadStringArray(rtr, "middlewares");
                var errors = ReadStringArray(rtr, "error");
                var tlsEnabled = rtr.TryGetProperty("tls", out var tlsEl) && tlsEl.ValueKind == JsonValueKind.Object;
                var certResolver = tlsEnabled && tlsEl.TryGetProperty("certResolver", out var cr) ? cr.GetString() ?? "" : "";
                var baseRouterName = name.Contains('@') ? name[..name.IndexOf('@')] : name;
                routerProjectMap.TryGetValue(baseRouterName, out var fileMeta);

                var fullSvcKey = svcName.Contains('@') ? svcName : $"{svcName}@{provider}";
                serviceBackends.TryGetValue(svcName, out var backends);
                backends ??= serviceBackends.GetValueOrDefault(fullSvcKey) ?? [];

                var normStatus = status.Equals("enabled", StringComparison.OrdinalIgnoreCase) && errors.Length == 0
                    ? "Enabled"
                    : errors.Length > 0 ? "Error" : "Warning";

                routes.Add(new IngressPlatform.SnapshotRouteInput(
                    RouteKey: $"http:{name}",
                    Name: name,
                    ProjectGroup: fileMeta.ProjectGroup ?? provider,
                    SourceFile: fileMeta.RelativePath ?? "",
                    Protocol: "http",
                    Domains: IngressAuditEngine.ExtractDomainsFromRule(rule),
                    Rule: rule,
                    EntryPoints: entryPoints,
                    ServiceName: svcName,
                    BackendTargets: backends,
                    Middlewares: middlewares,
                    TlsEnabled: tlsEnabled,
                    CertResolver: certResolver,
                    CertExpiresAt: null,
                    Status: normStatus,
                    Errors: errors,
                    Warnings: [],
                    ReadyEndpoints: null,
                    TotalEndpoints: null));
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[kosmos-ingress-agent] Traefik API error ({apiBase}): {ex.Message}");
        }

        return new IngressPlatform.SnapshotInput(
            "traefik", nodeName, clusterGroup, version, AgentVersion, serviceCount, middlewareCount, spoolBytes, droppedEvents,
            [.. routes], [.. files], null);
    }

    /// <summary>
    /// Fetches all pages from Traefik v3 paginated API endpoints (default 100 items/page)
    /// by following X-Next-Page response headers until exhausted (capped at 50 pages / 5,000 items).
    /// </summary>
    internal static async Task<List<JsonElement>> FetchTraefikPaginatedArrayAsync(
        HttpClient client, string apiBase, string path, CancellationToken ct)
    {
        var items = new List<JsonElement>();
        var page = 1;
        const int perPage = 100;
        const int maxPages = 50;

        while (page <= maxPages)
        {
            using var resp = await client.GetAsync($"{apiBase}{path}?page={page}&per_page={perPage}", ct);
            resp.EnsureSuccessStatusCode();
            var raw = await resp.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(raw);
            if (doc.RootElement.ValueKind != JsonValueKind.Array) break;

            var count = 0;
            foreach (var el in doc.RootElement.EnumerateArray())
            {
                items.Add(el.Clone());
                count++;
            }

            if (resp.Headers.TryGetValues("X-Next-Page", out var nextVals))
            {
                var nextStr = nextVals.FirstOrDefault()?.Trim();
                if (!string.IsNullOrEmpty(nextStr) && int.TryParse(nextStr, out var nextPage) && nextPage > page)
                {
                    page = nextPage;
                    continue;
                }
                break;
            }

            // Fallback if proxy strips X-Next-Page: stop when a partial page (< perPage) is returned
            if (count < perPage) break;
            page++;
        }

        return items;
    }

    private static List<IngressPlatform.SnapshotFileInput> ScanTraefikConfigFiles(
        string rootDir, out Dictionary<string, (string ProjectGroup, string RelativePath)> routerProjectMap)
    {
        routerProjectMap = new Dictionary<string, (string, string)>(StringComparer.OrdinalIgnoreCase);
        var results = new List<IngressPlatform.SnapshotFileInput>();
        if (!Directory.Exists(rootDir)) return results;

        var staticCfg = Path.Combine(rootDir, "traefik.yml");
        if (File.Exists(staticCfg)) AddScannedFile(staticCfg, "traefik.yml", "static", results, routerProjectMap);

        var configSub = Path.Combine(rootDir, "config");
        var scanRoot = Directory.Exists(configSub) ? configSub : rootDir;
        foreach (var file in Directory.EnumerateFiles(scanRoot, "*", SearchOption.AllDirectories))
        {
            var name = Path.GetFileName(file);
            if (name.EndsWith(".gz", StringComparison.OrdinalIgnoreCase) || name.EndsWith(".log", StringComparison.OrdinalIgnoreCase)) continue;
            var rel = Path.GetRelativePath(scanRoot, file).Replace('\\', '/');
            var project = rel.Contains('/') ? rel.Split('/')[0] : "root";
            var isYaml = name.EndsWith(".yml", StringComparison.OrdinalIgnoreCase) || name.EndsWith(".yaml", StringComparison.OrdinalIgnoreCase);
            var isBackup = name.Contains(".bak", StringComparison.OrdinalIgnoreCase) || name.EndsWith(".tar.gz", StringComparison.OrdinalIgnoreCase);
            if (!isYaml && !isBackup) continue;
            AddScannedFile(file, rel, project, results, routerProjectMap, isBackup);
        }
        return results;
    }

    private static void AddScannedFile(
        string fullPath, string relativePath, string projectGroup,
        List<IngressPlatform.SnapshotFileInput> results,
        Dictionary<string, (string ProjectGroup, string RelativePath)> routerProjectMap,
        bool isBackup = false)
    {
        try
        {
            var info = new FileInfo(fullPath);
            if (info.Length > 2 * 1024 * 1024) return;
            var content = File.ReadAllText(fullPath);
            var sha = IngressAuditEngine.ComputeSha256(content);
            var syntaxValid = true;
            string? syntaxError = null;
            if (!isBackup && content.Contains('\t'))
            {
                syntaxValid = false;
                syntaxError = "Tab character found in YAML indentation.";
            }

            // Best-effort extract router names defined under `routers:` in YAML to map router -> project folder
            var inRouters = false;
            var routerIndent = -1;
            foreach (var rawLine in content.Split('\n'))
            {
                var line = rawLine.TrimEnd('\r');
                var trimmed = line.TrimStart();
                if (trimmed.Length == 0 || trimmed.StartsWith('#')) continue;
                var indent = line.Length - trimmed.Length;
                if (trimmed.StartsWith("routers:", StringComparison.Ordinal))
                {
                    inRouters = true;
                    routerIndent = indent;
                    continue;
                }
                if (inRouters)
                {
                    if (indent <= routerIndent) { inRouters = false; continue; }
                    if (indent == routerIndent + 2 && trimmed.EndsWith(':'))
                    {
                        var routerName = trimmed[..^1].Trim().Trim('"', '\'');
                        if (routerName.Length > 0 && !routerProjectMap.ContainsKey(routerName))
                            routerProjectMap[routerName] = (projectGroup, relativePath);
                    }
                }
            }

            results.Add(new IngressPlatform.SnapshotFileInput(relativePath, projectGroup, sha, info.Length, isBackup, syntaxValid, syntaxError));
        }
        catch { /* ignore unreadable file */ }
    }

    // ==================== NPM COLLECTOR (Hybrid /data:ro + Optional API) ====================
    private static async Task<IngressPlatform.SnapshotInput> CollectNpmSnapshotAsync(
        string nodeName, string clusterGroup, long spoolBytes, long droppedEvents, CancellationToken ct)
    {
        var npmDataDir = Environment.GetEnvironmentVariable("NPM_DATA_DIR") ?? "/npm-data";
        var routes = new List<IngressPlatform.SnapshotRouteInput>();
        var files = new List<IngressPlatform.SnapshotFileInput>();

        var proxyHostDir = Path.Combine(npmDataDir, "nginx", "proxy_host");
        if (Directory.Exists(proxyHostDir))
        {
            foreach (var confPath in Directory.EnumerateFiles(proxyHostDir, "*.conf"))
            {
                try
                {
                    var text = await File.ReadAllTextAsync(confPath, ct);
                    var fileName = Path.GetFileName(confPath);
                    var sha = IngressAuditEngine.ComputeSha256(text);
                    files.Add(new IngressPlatform.SnapshotFileInput($"proxy_host/{fileName}", "npm-proxy-host", sha, text.Length, false, true, null));

                    var serverNameMatch = Regex.Match(text, @"server_name\s+([^;]+);");
                    var domains = serverNameMatch.Success
                        ? serverNameMatch.Groups[1].Value.Split([' ', '\t'], StringSplitOptions.RemoveEmptyEntries)
                            .Select(d => d.Trim().ToLowerInvariant()).Distinct().ToArray()
                        : [];

                    var forwardScheme = Regex.Match(text, @"set\s+\$forward_scheme\s+([^;]+);").Groups[1].Value.Trim();
                    var forwardHost = Regex.Match(text, @"set\s+\$server\s+""?([^"";\s]+)""?;").Groups[1].Value.Trim();
                    var forwardPort = Regex.Match(text, @"set\s+\$port\s+([^;]+);").Groups[1].Value.Trim();
                    var target = !string.IsNullOrEmpty(forwardHost)
                        ? $"{(string.IsNullOrEmpty(forwardScheme) ? "http" : forwardScheme)}://{forwardHost}{(string.IsNullOrEmpty(forwardPort) ? "" : ":" + forwardPort)}"
                        : "";

                    var hasSsl = text.Contains("listen 443", StringComparison.OrdinalIgnoreCase) || text.Contains("ssl_certificate ", StringComparison.OrdinalIgnoreCase);
                    DateTimeOffset? certExpires = null;
                    var certMatch = Regex.Match(text, @"ssl_certificate\s+([^;]+);");
                    if (certMatch.Success)
                    {
                        var certPath = certMatch.Groups[1].Value.Trim();
                        var letsEncryptDir = Environment.GetEnvironmentVariable("NPM_LETSENCRYPT_DIR");
                        if (string.IsNullOrWhiteSpace(letsEncryptDir))
                            letsEncryptDir = Directory.Exists("/npm-letsencrypt") ? "/npm-letsencrypt" : Path.Combine(npmDataDir, "letsencrypt");
                        // Remap /etc/letsencrypt -> NPM_LETSENCRYPT_DIR or /data -> /npm-data (reads PUBLIC cert only!)
                        var mapped = certPath.Replace("/etc/letsencrypt", letsEncryptDir)
                                             .Replace("/data", npmDataDir);
                        if (!mapped.Contains("privkey", StringComparison.OrdinalIgnoreCase) && File.Exists(mapped))
                        {
                            try
                            {
                                using var cert = X509CertificateLoader.LoadCertificateFromFile(mapped);
                                certExpires = new DateTimeOffset(cert.NotAfter.ToUniversalTime(), TimeSpan.Zero);
                            }
                            catch { /* ignore malformed cert */ }
                        }
                    }

                    var hostId = Path.GetFileNameWithoutExtension(confPath);
                    var display = domains.Length > 0 ? domains[0] : $"proxy-host-{hostId}";
                    routes.Add(new IngressPlatform.SnapshotRouteInput(
                        RouteKey: $"npm:proxy:{hostId}",
                        Name: display,
                        ProjectGroup: "npm-proxy-host",
                        SourceFile: $"proxy_host/{fileName}",
                        Protocol: "http",
                        Domains: domains,
                        Rule: domains.Length > 0 ? $"Host({string.Join(",", domains.Select(d => $"`{d}`"))})" : "",
                        EntryPoints: hasSsl ? ["80", "443"] : ["80"],
                        ServiceName: target,
                        BackendTargets: string.IsNullOrEmpty(target) ? [] : [target],
                        Middlewares: text.Contains("force-ssl.conf", StringComparison.OrdinalIgnoreCase) ? ["force-ssl"] : [],
                        TlsEnabled: hasSsl,
                        CertResolver: hasSsl ? "letsencrypt" : "",
                        CertExpiresAt: certExpires,
                        Status: "Enabled",
                        Errors: [],
                        Warnings: [],
                        ReadyEndpoints: null,
                        TotalEndpoints: null));
                }
                catch { /* skip broken file */ }
            }
        }

        return new IngressPlatform.SnapshotInput(
            "npm", nodeName, clusterGroup, "npm", AgentVersion, routes.Count, 0, spoolBytes, droppedEvents,
            [.. routes], [.. files], null);
    }

    // ==================== K3S COLLECTOR (Auto-Detect Traefik + Ingress-Nginx) ====================
    private static async Task<IngressPlatform.SnapshotInput> CollectK3sSnapshotAsync(
        string nodeName, string clusterGroup, long spoolBytes, long droppedEvents, CancellationToken ct)
    {
        var k8sHost = Environment.GetEnvironmentVariable("KUBERNETES_SERVICE_HOST");
        var k8sPort = Environment.GetEnvironmentVariable("KUBERNETES_SERVICE_PORT") ?? "443";
        var tokenPath = "/var/run/secrets/kubernetes.io/serviceaccount/token";
        var caPath = "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt";
        if (string.IsNullOrWhiteSpace(k8sHost) || !File.Exists(tokenPath))
        {
            return new IngressPlatform.SnapshotInput("k3s", nodeName, clusterGroup, "k3s", AgentVersion, 0, 0, spoolBytes, droppedEvents, [], [], null);
        }

        var token = (await File.ReadAllTextAsync(tokenPath, ct)).Trim();
        using var handler = new HttpClientHandler();
        if (File.Exists(caPath))
        {
            var caCert = X509CertificateLoader.LoadCertificateFromFile(caPath);
            handler.ServerCertificateCustomValidationCallback = (_, cert, chain, errors) =>
            {
                if (errors == System.Net.Security.SslPolicyErrors.None) return true;
                if (cert is null || chain is null) return false;
                chain.ChainPolicy.TrustMode = X509ChainTrustMode.CustomRootTrust;
                chain.ChainPolicy.CustomTrustStore.Add(caCert);
                return chain.Build(new X509Certificate2(cert));
            };
        }

        using var client = new HttpClient(handler) { BaseAddress = new Uri($"https://{k8sHost}:{k8sPort}"), Timeout = TimeSpan.FromSeconds(10) };
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);

        var routes = new List<IngressPlatform.SnapshotRouteInput>();
        var version = "k3s";

        try
        {
            var verJson = await client.GetStringAsync("/version", ct);
            using var vDoc = JsonDocument.Parse(verJson);
            if (vDoc.RootElement.TryGetProperty("gitVersion", out var gv)) version = gv.GetString() ?? "k3s";
        }
        catch { /* optional */ }

        // Endpoint readiness map: namespace/serviceName -> (ready, total)
        var epReadyMap = new Dictionary<string, (int Ready, int Total)>(StringComparer.OrdinalIgnoreCase);
        try
        {
            var epsJson = await client.GetStringAsync("/apis/discovery.k8s.io/v1/endpointslices", ct);
            using var epsDoc = JsonDocument.Parse(epsJson);
            if (epsDoc.RootElement.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array)
            {
                foreach (var slice in items.EnumerateArray())
                {
                    var ns = slice.GetProperty("metadata").GetProperty("namespace").GetString() ?? "default";
                    var labels = slice.GetProperty("metadata").TryGetProperty("labels", out var lbl) ? lbl : default;
                    if (labels.ValueKind != JsonValueKind.Object || !labels.TryGetProperty("kubernetes.io/service-name", out var svcProp)) continue;
                    var key = $"{ns}/{svcProp.GetString()}";
                    int ready = 0, total = 0;
                    if (slice.TryGetProperty("endpoints", out var eps) && eps.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var ep in eps.EnumerateArray())
                        {
                            total++;
                            if (ep.TryGetProperty("conditions", out var cond) && cond.TryGetProperty("ready", out var rd) && rd.GetBoolean())
                                ready++;
                        }
                    }
                    var prev = epReadyMap.GetValueOrDefault(key);
                    epReadyMap[key] = (prev.Ready + ready, prev.Total + total);
                }
            }
        }
        catch { /* optional */ }

        // 1. Standard networking.k8s.io/v1 Ingress (Ingress-Nginx & Traefik Ingress)
        try
        {
            var ingJson = await client.GetStringAsync("/apis/networking.k8s.io/v1/ingresses", ct);
            using var ingDoc = JsonDocument.Parse(ingJson);
            if (ingDoc.RootElement.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array)
            {
                foreach (var ing in items.EnumerateArray())
                {
                    var meta = ing.GetProperty("metadata");
                    var ns = meta.GetProperty("namespace").GetString() ?? "default";
                    var name = meta.GetProperty("name").GetString() ?? "";
                    var spec = ing.GetProperty("spec");
                    var domains = new List<string>();
                    var backends = new List<string>();
                    var svcNames = new List<string>();
                    var hasTls = spec.TryGetProperty("tls", out var tlsEl) && tlsEl.ValueKind == JsonValueKind.Array && tlsEl.GetArrayLength() > 0;

                    if (spec.TryGetProperty("rules", out var rules) && rules.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var rule in rules.EnumerateArray())
                        {
                            if (rule.TryGetProperty("host", out var h) && !string.IsNullOrWhiteSpace(h.GetString()))
                                domains.Add(h.GetString()!.Trim().ToLowerInvariant());
                            if (rule.TryGetProperty("http", out var httpEl) && httpEl.TryGetProperty("paths", out var paths) && paths.ValueKind == JsonValueKind.Array)
                            {
                                foreach (var p in paths.EnumerateArray())
                                {
                                    if (p.TryGetProperty("backend", out var bk) && bk.TryGetProperty("service", out var sv))
                                    {
                                        var sn = sv.GetProperty("name").GetString() ?? "";
                                        if (!string.IsNullOrEmpty(sn))
                                        {
                                            svcNames.Add($"{ns}/{sn}");
                                            backends.Add($"svc://{ns}/{sn}");
                                        }
                                    }
                                }
                            }
                        }
                    }

                    int? readySum = null, totalSum = null;
                    foreach (var sn in svcNames.Distinct())
                    {
                        if (epReadyMap.TryGetValue(sn, out var ep))
                        {
                            readySum = (readySum ?? 0) + ep.Ready;
                            totalSum = (totalSum ?? 0) + ep.Total;
                        }
                        else
                        {
                            readySum ??= 0;
                            totalSum ??= 0;
                        }
                    }

                    var errs = readySum == 0 && totalSum.HasValue ? new[] { $"No ready endpoints for service(s): {string.Join(", ", svcNames.Distinct())}" } : [];
                    routes.Add(new IngressPlatform.SnapshotRouteInput(
                        RouteKey: $"k8s:ingress:{ns}/{name}",
                        Name: $"{ns}/{name}",
                        ProjectGroup: ns,
                        SourceFile: $"ingress/{ns}/{name}",
                        Protocol: "http",
                        Domains: [.. domains.Distinct()],
                        Rule: domains.Count > 0 ? $"Host({string.Join(",", domains.Distinct().Select(d => $"`{d}`"))})" : "",
                        EntryPoints: hasTls ? ["80", "443"] : ["80"],
                        ServiceName: svcNames.FirstOrDefault() ?? "",
                        BackendTargets: [.. backends.Distinct()],
                        Middlewares: [],
                        TlsEnabled: hasTls,
                        CertResolver: hasTls ? "k8s-secret" : "",
                        CertExpiresAt: null,
                        Status: errs.Length > 0 ? "Error" : "Enabled",
                        Errors: errs,
                        Warnings: [],
                        ReadyEndpoints: readySum,
                        TotalEndpoints: totalSum));
                }
            }
        }
        catch { /* ignore */ }

        // 2. Auto-detect Traefik CRD IngressRoute (traefik.io/v1alpha1/ingressroutes)
        try
        {
            var resp = await client.GetAsync("/apis/traefik.io/v1alpha1/ingressroutes", ct);
            if (resp.IsSuccessStatusCode)
            {
                var crdJson = await resp.Content.ReadAsStringAsync(ct);
                using var crdDoc = JsonDocument.Parse(crdJson);
                if (crdDoc.RootElement.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array)
                {
                    foreach (var ir in items.EnumerateArray())
                    {
                        var meta = ir.GetProperty("metadata");
                        var ns = meta.GetProperty("namespace").GetString() ?? "default";
                        var name = meta.GetProperty("name").GetString() ?? "";
                        var spec = ir.GetProperty("spec");
                        var eps = ReadStringArray(spec, "entryPoints");
                        var hasTls = spec.TryGetProperty("tls", out var tlsEl) && tlsEl.ValueKind == JsonValueKind.Object;
                        var domains = new List<string>();
                        var svcNames = new List<string>();
                        var matches = new List<string>();

                        if (spec.TryGetProperty("routes", out var rArr) && rArr.ValueKind == JsonValueKind.Array)
                        {
                            foreach (var r in rArr.EnumerateArray())
                            {
                                var m = r.TryGetProperty("match", out var mp) ? mp.GetString() ?? "" : "";
                                if (!string.IsNullOrEmpty(m))
                                {
                                    matches.Add(m);
                                    domains.AddRange(IngressAuditEngine.ExtractDomainsFromRule(m));
                                }
                                if (r.TryGetProperty("services", out var svArr) && svArr.ValueKind == JsonValueKind.Array)
                                {
                                    foreach (var sv in svArr.EnumerateArray())
                                    {
                                        var sn = sv.TryGetProperty("name", out var sp) ? sp.GetString() ?? "" : "";
                                        if (!string.IsNullOrEmpty(sn)) svcNames.Add($"{ns}/{sn}");
                                    }
                                }
                            }
                        }

                        routes.Add(new IngressPlatform.SnapshotRouteInput(
                            RouteKey: $"k8s:ingressroute:{ns}/{name}",
                            Name: $"{ns}/{name}",
                            ProjectGroup: ns,
                            SourceFile: $"ingressroute/{ns}/{name}",
                            Protocol: "http",
                            Domains: [.. domains.Distinct()],
                            Rule: string.Join(" || ", matches.Distinct()),
                            EntryPoints: eps,
                            ServiceName: svcNames.FirstOrDefault() ?? "",
                            BackendTargets: [.. svcNames.Distinct().Select(s => $"svc://{s}")],
                            Middlewares: [],
                            TlsEnabled: hasTls,
                            CertResolver: hasTls ? "traefik-crd" : "",
                            CertExpiresAt: null,
                            Status: "Enabled",
                            Errors: [],
                            Warnings: [],
                            ReadyEndpoints: null,
                            TotalEndpoints: null));
                    }
                }
            }
        }
        catch { /* CRD optional */ }

        return new IngressPlatform.SnapshotInput(
            "k3s", nodeName, clusterGroup, version, AgentVersion, epReadyMap.Count, 0, spoolBytes, droppedEvents,
            [.. routes], [], null);
    }

    // ==================== NETBIRD ROUTER PRE-NAT CONNTRACK COLLECTOR ====================
    private static async Task RunNetBirdRouterLoopAsync(
        HttpClient http, string serverUrl, string routerName, string spoolDir, int flushSeconds, CancellationToken ct)
    {
        var conntrackPath = Environment.GetEnvironmentVariable("NETBIRD_CONNTRACK_PATH") ?? "/proc/net/nf_conntrack";
        var overlayPrefix = Environment.GetEnvironmentVariable("NETBIRD_OVERLAY_PREFIX") ?? "100.72.";
        var endpoint = $"{serverUrl}/api/v1/ingest/netbird/flows";
        var prevBytes = new Dictionary<string, (long Sent, long Recv)>(StringComparer.Ordinal);
        var lastHeartbeatAt = DateTimeOffset.MinValue;
        var mode = File.Exists(conntrackPath) ? $"procfs:{conntrackPath}" : "netlink:conntrack";

        Console.WriteLine($"[kosmos-ingress-agent] NetBird router pre-NAT collector mode={mode} prefix={overlayPrefix}");

        while (!ct.IsCancellationRequested)
        {
            await DrainSpoolAsync(http, endpoint, spoolDir, "nbflow-", ct);
            try
            {
                var lines = await ReadConntrackLinesAsync(conntrackPath, ct);
                var now = DateTimeOffset.UtcNow;
                var flows = new List<NetBirdForensics.FlowIngestItem>();
                var seenKeys = new HashSet<string>(StringComparer.Ordinal);

                foreach (var line in lines)
                {
                    var parsed = ParseConntrackLine(line, overlayPrefix);
                    if (parsed is null) continue;
                    var key = $"{parsed.Proto}|{parsed.SrcIp}:{parsed.SrcPort}|{parsed.DstIp}:{parsed.DstPort}";
                    seenKeys.Add(key);

                    var prev = prevBytes.GetValueOrDefault(key);
                    var deltaSent = parsed.BytesSent >= prev.Sent ? parsed.BytesSent - prev.Sent : parsed.BytesSent;
                    var deltaRecv = parsed.BytesRecv >= prev.Recv ? parsed.BytesRecv - prev.Recv : parsed.BytesRecv;
                    prevBytes[key] = (parsed.BytesSent, parsed.BytesRecv);

                    if (prev.Sent == 0 && prev.Recv == 0 || deltaSent > 0 || deltaRecv > 0)
                    {
                        var eventId = IngressAuditEngine.ComputeSha256($"{routerName}|{key}|{now.ToUnixTimeSeconds() / 10}|{parsed.BytesSent}|{parsed.BytesRecv}");
                        flows.Add(new NetBirdForensics.FlowIngestItem(
                            EventId: eventId,
                            OccurredAt: now,
                            SourcePeerIp: parsed.SrcIp,
                            SourcePort: parsed.SrcPort,
                            NatSourceIp: parsed.NatSrcIp,
                            NatSourcePort: parsed.NatSrcPort,
                            DestinationIp: parsed.DstIp,
                            DestinationPort: parsed.DstPort,
                            Protocol: parsed.Proto,
                            BytesSent: deltaSent,
                            BytesReceived: deltaRecv,
                            DurationMs: flushSeconds * 1000.0,
                            Action: "Allowed"));
                    }
                }

                foreach (var stale in prevBytes.Keys.Where(k => !seenKeys.Contains(k)).ToArray())
                    prevBytes.Remove(stale);

                if (flows.Count > 0)
                {
                    for (var i = 0; i < flows.Count; i += 250)
                    {
                        var chunk = flows.Skip(i).Take(250).ToArray();
                        var batch = new NetBirdForensics.FlowBatchInput(routerName, AgentVersion, chunk);
                        if (!await PostGzipJsonAsync(http, endpoint, batch, ct))
                            SpoolPayload(spoolDir, "nbflow-", batch);
                        else
                            lastHeartbeatAt = now;
                    }
                }
                else if (now - lastHeartbeatAt >= TimeSpan.FromSeconds(30))
                {
                    // Send lightweight heartbeat so KOSMOS tracks Online status & AgentVersion even when idle
                    var hb = new NetBirdForensics.FlowBatchInput(routerName, AgentVersion, []);
                    if (await PostGzipJsonAsync(http, endpoint, hb, ct))
                        lastHeartbeatAt = now;
                }
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                Console.Error.WriteLine($"[kosmos-ingress-agent] Conntrack read error: {ex.Message}");
            }

            await Task.Delay(TimeSpan.FromSeconds(Math.Max(2, flushSeconds)), ct);
        }
    }

    private static async Task<string[]> ReadConntrackLinesAsync(string procPath, CancellationToken ct)
    {
        if (File.Exists(procPath))
            return await File.ReadAllLinesAsync(procPath, ct);

        // Fallback for Linux kernels compiled without CONFIG_NF_CONNTRACK_PROCFS (e.g. Ubuntu 22.04 -kvm)
        var psi = new ProcessStartInfo("conntrack", "-L -o extended")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        using var proc = Process.Start(psi);
        if (proc is null) return [];
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(TimeSpan.FromSeconds(8));
        var stdoutTask = proc.StandardOutput.ReadToEndAsync(timeoutCts.Token);
        var stderrTask = proc.StandardError.ReadToEndAsync(timeoutCts.Token);
        await proc.WaitForExitAsync(timeoutCts.Token);
        var stdout = await stdoutTask;
        var stderr = await stderrTask;
        if (proc.ExitCode != 0 && !string.IsNullOrWhiteSpace(stderr) && !stderr.Contains("0 flow entries", StringComparison.OrdinalIgnoreCase))
            Console.Error.WriteLine($"[kosmos-ingress-agent] conntrack -L exited {proc.ExitCode}: {stderr.Trim()}");
        return string.IsNullOrWhiteSpace(stdout) ? [] : stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries);
    }

    internal sealed record ConntrackFlow(string Proto, string SrcIp, int SrcPort, string DstIp, int DstPort, string? NatSrcIp, int? NatSrcPort, long BytesSent, long BytesRecv);

    internal static ConntrackFlow? ParseConntrackLine(string line, string overlayPrefix = "100.72.")
    {
        if (string.IsNullOrWhiteSpace(line) || !line.Contains(overlayPrefix, StringComparison.Ordinal)) return null;
        var tokens = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (tokens.Length < 8) return null;

        var proto = tokens[2].ToLowerInvariant();
        string? origSrc = null, origDst = null, replyDst = null;
        int origSport = 0, origDport = 0;
        int? replyDport = null;
        long bytesOrig = 0, bytesReply = 0;
        var srcCount = 0;
        var bytesCount = 0;

        foreach (var tok in tokens)
        {
            if (tok.StartsWith("src=", StringComparison.Ordinal))
            {
                srcCount++;
                if (srcCount == 1) origSrc = tok[4..];
            }
            else if (tok.StartsWith("dst=", StringComparison.Ordinal))
            {
                if (srcCount == 1 && origDst is null) origDst = tok[4..];
                else if (srcCount >= 2 && replyDst is null) replyDst = tok[4..];
            }
            else if (tok.StartsWith("sport=", StringComparison.Ordinal) && srcCount == 1 && origSport == 0)
            {
                int.TryParse(tok[6..], out origSport);
            }
            else if (tok.StartsWith("dport=", StringComparison.Ordinal))
            {
                if (srcCount == 1 && origDport == 0) int.TryParse(tok[6..], out origDport);
                else if (srcCount >= 2 && replyDport is null && int.TryParse(tok[6..], out var rp)) replyDport = rp;
            }
            else if (tok.StartsWith("bytes=", StringComparison.Ordinal))
            {
                bytesCount++;
                if (long.TryParse(tok[6..], out var b))
                {
                    if (bytesCount == 1) bytesOrig = b;
                    else if (bytesCount == 2) bytesReply = b;
                }
            }
        }

        if (origSrc is null || origDst is null || !origSrc.StartsWith(overlayPrefix, StringComparison.Ordinal))
            return null;

        return new ConntrackFlow(proto, origSrc, origSport, origDst, origDport, replyDst, replyDport, bytesOrig, bytesReply);
    }

    // ==================== PARSERS & FILE TAILERS ====================
    internal static IngressPlatform.BatchLogItem? ParseTraefikAccessLine(string line)
    {
        if (string.IsNullOrWhiteSpace(line) || line[0] != '{') return null;
        try
        {
            using var doc = JsonDocument.Parse(line);
            var root = doc.RootElement;
            if (!root.TryGetProperty("StartUTC", out var startEl) || !DateTimeOffset.TryParse(startEl.GetString(), out var occurredAt))
                return null;
            var clientIp = ExtractTraefikClientIp(root);
            var host = root.TryGetProperty("RequestHost", out var rh) ? rh.GetString() ?? "" : "";
            var status = root.TryGetProperty("DownstreamStatus", out var ds) ? ds.GetInt32() : 0;
            if (!IPAddress.TryParse(clientIp, out _) || string.IsNullOrWhiteSpace(host) || status < 100) return null;

            var durationNs = root.TryGetProperty("Duration", out var dur) ? dur.GetDouble() : 0;
            double? originMs = root.TryGetProperty("OriginDuration", out var od) ? od.GetDouble() / 1_000_000.0 : null;
            double? overheadMs = root.TryGetProperty("Overhead", out var ov) ? ov.GetDouble() / 1_000_000.0 : null;
            var reqId = root.TryGetProperty("request_X-Request-Id", out var r1) ? r1.GetString()
                : root.TryGetProperty("request_X-Request-ID", out var r2) ? r2.GetString() : "";
            var method = root.TryGetProperty("RequestMethod", out var rm) ? rm.GetString() : "GET";
            var path = root.TryGetProperty("RequestPath", out var rp) ? rp.GetString() : "/";
            var ua = root.TryGetProperty("request_User-Agent", out var u) ? u.GetString() : null;
            var router = root.TryGetProperty("RouterName", out var rn) ? rn.GetString() : "";
            var service = root.TryGetProperty("ServiceName", out var sn) ? sn.GetString() : "";
            var backend = root.TryGetProperty("ServiceAddr", out var sa) ? sa.GetString() : "";

            return new IngressPlatform.BatchLogItem(
                EventId: IngressAuditEngine.ComputeSha256(line),
                OccurredAt: occurredAt,
                RequestId: reqId,
                ClientIp: clientIp,
                Host: host,
                Method: method,
                Path: IngressAuditEngine.SanitizePath(path),
                UserAgent: ua,
                Router: router,
                Service: service,
                BackendAddress: backend,
                Status: status,
                DurationMs: durationNs / 1_000_000.0,
                OriginDurationMs: originMs,
                OverheadMs: overheadMs);
        }
        catch { return null; }
    }

    internal static IngressPlatform.BatchLogItem? ParseNpmAccessLine(string line)
    {
        var m = NpmAccessLogRegex().Match(line);
        if (!m.Success) return ParseNginxCombinedLine(line);
        if (!IPAddress.TryParse(m.Groups["ip"].Value.Trim(), out var ip)) return null;
        if (!int.TryParse(m.Groups["status"].Value, out var status)) return null;

        return new IngressPlatform.BatchLogItem(
            EventId: IngressAuditEngine.ComputeSha256(line),
            OccurredAt: DateTimeOffset.UtcNow,
            RequestId: "",
            ClientIp: ip.ToString(),
            Host: m.Groups["host"].Value.Trim(),
            Method: m.Groups["method"].Value.Trim(),
            Path: IngressAuditEngine.SanitizePath(m.Groups["path"].Value),
            UserAgent: m.Groups["ua"].Value,
            Router: "npm",
            Service: m.Groups["host"].Value.Trim(),
            BackendAddress: m.Groups["backend"].Value.Trim(),
            Status: status,
            DurationMs: 0,
            OriginDurationMs: null,
            OverheadMs: null);
    }

    internal static IngressPlatform.BatchLogItem? ParseNginxCombinedLine(string line)
    {
        var m = NginxCombinedRegex().Match(line);
        if (!m.Success) return null;
        if (!IPAddress.TryParse(m.Groups["ip"].Value.Trim(), out var ip)) return null;
        if (!int.TryParse(m.Groups["status"].Value, out var status)) return null;

        return new IngressPlatform.BatchLogItem(
            EventId: IngressAuditEngine.ComputeSha256(line),
            OccurredAt: DateTimeOffset.UtcNow,
            RequestId: "",
            ClientIp: ip.ToString(),
            Host: "ingress",
            Method: m.Groups["method"].Value.Trim(),
            Path: IngressAuditEngine.SanitizePath(m.Groups["path"].Value),
            UserAgent: m.Groups["ua"].Value,
            Router: "ingress-nginx",
            Service: "ingress-nginx",
            BackendAddress: "",
            Status: status,
            DurationMs: 0,
            OriginDurationMs: null,
            OverheadMs: null);
    }

    private static async Task TailFileLoopAsync(string filePath, Action<string> onLine, CancellationToken ct)
    {
        long offset = 0;
        var initialized = false;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                if (File.Exists(filePath))
                {
                    var len = new FileInfo(filePath).Length;
                    if (!initialized)
                    {
                        offset = len; // Start from tail on initial startup
                        initialized = true;
                    }
                    else if (len < offset)
                    {
                        offset = 0; // Rotated / truncated
                    }
                    if (len > offset)
                    {
                        await using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                        fs.Seek(offset, SeekOrigin.Begin);
                        using var sr = new StreamReader(fs, Encoding.UTF8);
                        while (await sr.ReadLineAsync(ct) is { } line)
                            onLine(line);
                        offset = fs.Position;
                    }
                }
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                Console.Error.WriteLine($"[kosmos-ingress-agent] Tail error ({filePath}): {ex.Message}");
            }
            await Task.Delay(500, ct);
        }
    }

    private static async Task TailNpmLogsLoopAsync(string logsDir, Action<string> onLine, CancellationToken ct)
    {
        var offsets = new Dictionary<string, long>(StringComparer.Ordinal);
        while (!ct.IsCancellationRequested)
        {
            try
            {
                if (Directory.Exists(logsDir))
                {
                    foreach (var file in Directory.EnumerateFiles(logsDir, "*_access.log"))
                    {
                        var len = new FileInfo(file).Length;
                        if (!offsets.TryGetValue(file, out var offset))
                        {
                            offsets[file] = len;
                            continue;
                        }
                        if (len < offset) offset = 0;
                        if (len > offset)
                        {
                            await using var fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                            fs.Seek(offset, SeekOrigin.Begin);
                            using var sr = new StreamReader(fs, Encoding.UTF8);
                            while (await sr.ReadLineAsync(ct) is { } line)
                                onLine(line);
                            offsets[file] = fs.Position;
                        }
                    }
                }
            }
            catch { /* retry */ }
            await Task.Delay(1000, ct);
        }
    }

    private static async Task K3sPodLogLoopAsync(Action<string> onLine, CancellationToken ct)
    {
        // Optional K3s pod log tailer (reads local mounted ingress log if configured)
        var logFile = Environment.GetEnvironmentVariable("K3S_ACCESS_LOG");
        if (!string.IsNullOrWhiteSpace(logFile))
        {
            await TailFileLoopAsync(logFile, onLine, ct);
            return;
        }
        while (!ct.IsCancellationRequested)
            await Task.Delay(TimeSpan.FromSeconds(30), ct);
    }

    internal static string ExtractTraefikClientIp(JsonElement root)
    {
        var raw = root.TryGetProperty("ClientHost", out var ch) ? ch.GetString()?.Trim() ?? "" : "";
        if (!IPAddress.TryParse(raw, out var parsed) || IsPrivateOrLoopback(parsed))
        {
            foreach (var headerName in new[] { "request_Cf-Connecting-Ip", "request_CF-Connecting-IP", "request_X-Forwarded-For", "request_X-Real-Ip", "request_X-Real-IP" })
            {
                if (!root.TryGetProperty(headerName, out var hdr) || hdr.ValueKind != JsonValueKind.String) continue;
                var val = hdr.GetString();
                if (string.IsNullOrWhiteSpace(val)) continue;
                foreach (var candidate in val.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                {
                    if (IPAddress.TryParse(candidate, out var candIp))
                        return candIp.ToString();
                }
            }
        }
        return raw;
    }

    internal static bool IsPrivateOrLoopback(IPAddress ip)
    {
        if (IPAddress.IsLoopback(ip)) return true;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        var bytes = ip.GetAddressBytes();
        if (bytes.Length == 4)
        {
            return bytes[0] == 10
                || (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31)
                || (bytes[0] == 192 && bytes[1] == 168)
                || (bytes[0] == 100 && bytes[1] >= 64 && bytes[1] <= 127)
                || (bytes[0] == 169 && bytes[1] == 254);
        }
        return bytes.Length == 16 && ((bytes[0] & 0xFE) == 0xFC || (bytes[0] == 0xFE && (bytes[1] & 0xC0) == 0x80));
    }

    private static async Task<bool> PostGzipJsonAsync<T>(HttpClient http, string url, T payload, CancellationToken ct)
    {
        try
        {
            using var ms = new MemoryStream();
            await using (var gz = new GZipStream(ms, CompressionLevel.Fastest, leaveOpen: true))
                await JsonSerializer.SerializeAsync(gz, payload, JsonOpts, ct);
            ms.Position = 0;

            using var content = new ByteArrayContent(ms.ToArray());
            content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            content.Headers.ContentEncoding.Add("gzip");

            using var resp = await http.PostAsync(url, content, ct);
            if (!resp.IsSuccessStatusCode)
            {
                var body = "";
                try
                {
                    body = await resp.Content.ReadAsStringAsync(ct);
                    if (body.Length > 240) body = body[..240] + "...";
                }
                catch { /* ignore body read error */ }
                Console.Error.WriteLine($"[kosmos-ingress-agent] POST {url} failed: HTTP {(int)resp.StatusCode} {resp.ReasonPhrase}{(string.IsNullOrWhiteSpace(body) ? "" : $" | {body.Trim()}")}");
                return false;
            }
            return true;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            Console.Error.WriteLine($"[kosmos-ingress-agent] POST {url} error ({ex.GetType().Name}): {ex.Message}");
            return false;
        }
    }

    private static void SpoolPayload<T>(string spoolDir, string prefix, T payload)
    {
        try
        {
            if (GetDirBytes(spoolDir) > DefaultSpoolLimitBytes) return;
            var file = Path.Combine(spoolDir, $"{prefix}{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}-{Guid.NewGuid():N}.json");
            File.WriteAllText(file, JsonSerializer.Serialize(payload, JsonOpts));
        }
        catch { /* ignore disk full */ }
    }

    private static async Task DrainSpoolAsync(HttpClient http, string url, string spoolDir, string prefix, CancellationToken ct)
    {
        try
        {
            foreach (var file in Directory.EnumerateFiles(spoolDir, $"{prefix}*.json").OrderBy(f => f).Take(10))
            {
                var raw = await File.ReadAllBytesAsync(file, ct);
                using var ms = new MemoryStream();
                await using (var gz = new GZipStream(ms, CompressionLevel.Fastest, leaveOpen: true))
                    gz.Write(raw, 0, raw.Length);
                using var content = new ByteArrayContent(ms.ToArray());
                content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
                content.Headers.ContentEncoding.Add("gzip");
                using var resp = await http.PostAsync(url, content, ct);
                if (resp.IsSuccessStatusCode) File.Delete(file);
                else break;
            }
        }
        catch { /* retry next flush */ }
    }

    private static long GetDirBytes(string dir)
    {
        try { return Directory.EnumerateFiles(dir).Sum(f => new FileInfo(f).Length); }
        catch { return 0; }
    }

    private static string[] ReadStringArray(JsonElement el, string prop)
    {
        if (!el.TryGetProperty(prop, out var arr) || arr.ValueKind != JsonValueKind.Array) return [];
        return arr.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString() ?? "").Where(x => x.Length > 0).ToArray();
    }
}
