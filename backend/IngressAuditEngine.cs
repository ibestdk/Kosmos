using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Kosmos;

internal static partial class IngressAuditEngine
{
    [GeneratedRegex(@"Host(?:SNI)?\s*\(([^)]+)\)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex HostRuleRegex();

    [GeneratedRegex(@"[`""']([^`""']+)[`""']", RegexOptions.CultureInvariant)]
    private static partial Regex QuotedTokenRegex();

    [GeneratedRegex(@"(?i)(union\s+select|or\s+1\s*=\s*1|sleep\s*\(|benchmark\s*\(|information_schema|waitfor\s+delay|'\s*or\s*'|%27\s*or\s*%27)", RegexOptions.CultureInvariant)]
    private static partial Regex SqliRegex();

    [GeneratedRegex(@"(?i)(\.\./|\.\.\\|%2e%2e%2f|%2e%2e/|/etc/passwd|/etc/shadow|win\.ini)", RegexOptions.CultureInvariant)]
    private static partial Regex PathTraversalRegex();

    [GeneratedRegex(@"(?i)(/\.env|/\.git/|/wp-login\.php|/wp-admin|/xmlrpc\.php|/phpmyadmin|/actuator|/console|/\.aws/|/\.ssh/|/config\.php|/backup\.sql)", RegexOptions.CultureInvariant)]
    private static partial Regex SensitiveScanRegex();

    [GeneratedRegex(@"(?i)(sqlmap|nuclei|nikto|gobuster|ffuf|dirbuster|wpscan|acunetix|nessus|masscan|zgrab|hydra|burpsuite|metasploit)", RegexOptions.CultureInvariant)]
    private static partial Regex ScannerUaRegex();

    [GeneratedRegex(@"(?i)(token|api[_-]?key|password|passwd|secret|auth|sig|signature|access_token|session)=[^&\s]+", RegexOptions.CultureInvariant)]
    private static partial Regex SecretQueryRegex();

    public static string SanitizePath(string? rawPath)
    {
        if (string.IsNullOrWhiteSpace(rawPath)) return "/";
        var clean = rawPath.Trim();
        var qIdx = clean.IndexOf('?');
        if (qIdx >= 0)
        {
            var basePath = clean[..qIdx];
            var query = clean[(qIdx + 1)..];
            var redacted = SecretQueryRegex().Replace(query, "$1=[REDACTED]");
            clean = $"{basePath}?{redacted}";
        }
        return clean.Length > 512 ? clean[..512] : clean;
    }

    public static string? DetectAttackTag(string? method, string? path, string? userAgent, int status)
    {
        if (!string.IsNullOrEmpty(userAgent) && ScannerUaRegex().IsMatch(userAgent))
            return "Scanner UA";
        if (!string.IsNullOrEmpty(path))
        {
            if (PathTraversalRegex().IsMatch(path)) return "Path Traversal";
            if (SqliRegex().IsMatch(path)) return "SQLi Probe";
            if (SensitiveScanRegex().IsMatch(path)) return "Sensitive File Scan";
        }
        if (status is 401 or 403 && string.Equals(method, "POST", StringComparison.OrdinalIgnoreCase))
            return "Auth Brute-Force";
        if (status >= 500)
            return "5xx Server Error";
        return null;
    }

    public static string[] ExtractDomainsFromRule(string? rule)
    {
        if (string.IsNullOrWhiteSpace(rule)) return [];
        var domains = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (Match match in HostRuleRegex().Matches(rule))
        {
            var inner = match.Groups[1].Value;
            foreach (Match token in QuotedTokenRegex().Matches(inner))
            {
                var host = token.Groups[1].Value.Trim().ToLowerInvariant();
                if (host.Length > 0 && host != "*" && host.Length <= 253)
                    domains.Add(host);
            }
        }
        return [.. domains.OrderBy(x => x, StringComparer.Ordinal)];
    }

    public static string ComputeSha256(string text) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();

    public static List<IngressAuditFinding> EvaluateNodeFindings(
        IngressNode node,
        IReadOnlyList<IngressRoute> routes,
        IReadOnlyList<IngressConfigFile> files,
        DateTimeOffset now)
    {
        var findings = new List<IngressAuditFinding>();

        void Add(string ruleCode, string severity, string routeKey, string title, string detail)
        {
            var fp = ComputeSha256($"{node.Site}|{node.Provider}|{node.Id}|{ruleCode}|{routeKey}|{title}");
            findings.Add(new IngressAuditFinding
            {
                Id = Guid.CreateVersion7(),
                Site = node.Site,
                Provider = node.Provider,
                ClusterGroup = node.ClusterGroup,
                NodeId = node.Id,
                NodeName = node.NodeName,
                RouteKey = routeKey,
                RuleCode = ruleCode,
                Severity = severity,
                Title = title.Length > 240 ? title[..240] : title,
                Detail = detail.Length > 1000 ? detail[..1000] : detail,
                Fingerprint = fp,
                FirstSeenAt = now,
                LastSeenAt = now,
                ResolvedAt = null,
            });
        }

        // 1. Per-route checks
        var domainMap = new Dictionary<string, List<IngressRoute>>(StringComparer.OrdinalIgnoreCase);
        foreach (var route in routes)
        {
            if (route.Errors.Length > 0 || string.Equals(route.Status, "Error", StringComparison.OrdinalIgnoreCase))
            {
                var errText = route.Errors.Length > 0 ? string.Join("; ", route.Errors) : "Reported in Error state by ingress controller.";
                Add("NATIVE_ROUTE_ERROR", "Critical", route.RouteKey,
                    $"{node.NodeName}: Route error on {route.Name}",
                    errText);
            }

            if (route.Protocol == "http" && route.Status != "Disabled")
            {
                if (route.EntryPoints.Any(e => e.Contains("websecure", StringComparison.OrdinalIgnoreCase) || e == "443") && !route.TlsEnabled)
                {
                    Add("MISSING_TLS_ON_HTTPS", "High", route.RouteKey,
                        $"{node.NodeName}: HTTPS entrypoint without TLS on {route.Name}",
                        $"Route {route.Name} listens on [{string.Join(", ", route.EntryPoints)}] without TLS enabled.");
                }

                if (node.Provider == "traefik" &&
                    string.Equals(route.ServiceName, "api@internal", StringComparison.OrdinalIgnoreCase) &&
                    route.EntryPoints.Any(e => e.Equals("web", StringComparison.OrdinalIgnoreCase) || e.Equals("websecure", StringComparison.OrdinalIgnoreCase)))
                {
                    Add("EXPOSED_TRAEFIK_DASHBOARD", "High", route.RouteKey,
                        $"{node.NodeName}: Traefik dashboard exposed on public entrypoint",
                        $"Router {route.Name} exposes api@internal on [{string.Join(", ", route.EntryPoints)}]. Restrict to private entrypoint or strong auth.");
                }

                if (string.IsNullOrWhiteSpace(route.ServiceName) && route.BackendTargets.Length == 0)
                {
                    Add("BROKEN_BACKEND_REF", "High", route.RouteKey,
                        $"{node.NodeName}: Route {route.Name} has no backend target",
                        "No target service or upstream backend address is bound to this route.");
                }
            }

            if (route.TotalEndpoints.HasValue && route.ReadyEndpoints.HasValue && route.ReadyEndpoints.Value == 0)
            {
                Add("K3S_ZERO_READY_ENDPOINTS", "Critical", route.RouteKey,
                    $"{node.NodeName}: Zero ready backend pods for {route.Name}",
                    $"Service {route.ServiceName} currently reports 0/{route.TotalEndpoints} ready endpoints.");
            }

            if (route.CertExpiresAt.HasValue)
            {
                var daysLeft = (route.CertExpiresAt.Value - now).TotalDays;
                if (daysLeft <= 0)
                {
                    Add("TLS_CERT_EXPIRED", "Critical", route.RouteKey,
                        $"{node.NodeName}: TLS certificate expired on {route.Name}",
                        $"Certificate expired at {route.CertExpiresAt.Value:u}.");
                }
                else if (daysLeft <= 14)
                {
                    Add("TLS_CERT_EXPIRING", "High", route.RouteKey,
                        $"{node.NodeName}: TLS certificate expires in {Math.Ceiling(daysLeft)}d ({route.Name})",
                        $"Certificate expires at {route.CertExpiresAt.Value:u}.");
                }
            }

            foreach (var domain in route.Domains)
            {
                if (!domainMap.TryGetValue(domain, out var list))
                {
                    list = [];
                    domainMap[domain] = list;
                }
                list.Add(route);
            }
        }

        // 2. Duplicate domain+entrypoint conflicts within same node
        foreach (var (domain, list) in domainMap)
        {
            if (list.Count < 2) continue;
            var byEntrypoint = list
                .SelectMany(r => (r.EntryPoints.Length == 0 ? ["default"] : r.EntryPoints).Select(ep => (ep, r)))
                .GroupBy(x => x.ep, StringComparer.OrdinalIgnoreCase);
            foreach (var grp in byEntrypoint)
            {
                var distinctRoutes = grp.Select(x => x.r).DistinctBy(x => x.RouteKey).ToList();
                if (distinctRoutes.Count > 1 && distinctRoutes.Select(r => r.Rule).Distinct(StringComparer.Ordinal).Count() == 1)
                {
                    Add("DUPLICATE_DOMAIN_RULE", "Medium", domain,
                        $"{node.NodeName}: Duplicate route for {domain} on {grp.Key}",
                        $"Multiple active routes match {domain} on entrypoint {grp.Key}: {string.Join(", ", distinctRoutes.Select(r => r.Name))}.");
                }
            }
        }

        // 3. Config file checks (YAML syntax + stray backup files)
        foreach (var file in files)
        {
            if (!file.SyntaxValid)
            {
                Add("CONFIG_SYNTAX_ERROR", "High", file.RelativePath,
                    $"{node.NodeName}: Config syntax error in {file.RelativePath}",
                    file.SyntaxError ?? "Invalid YAML/configuration syntax detected.");
            }
            if (file.IsBackupStray)
            {
                Add("STRAY_BACKUP_FILE", "Low", file.RelativePath,
                    $"{node.NodeName}: Stray backup file in config tree ({file.RelativePath})",
                    "Backup files inside active config directories can cause unexpected reload behavior or sync noise.");
            }
        }

        return findings;
    }

    public static List<IngressAuditFinding> EvaluateCrossPlatformConflicts(
        IReadOnlyList<IngressNode> allNodes,
        IReadOnlyList<IngressRoute> allRoutes,
        DateTimeOffset now)
    {
        var nodeById = allNodes.ToDictionary(n => n.Id);
        var byDomain = new Dictionary<string, List<(IngressNode Node, IngressRoute Route)>>(StringComparer.OrdinalIgnoreCase);

        foreach (var route in allRoutes)
        {
            if (route.Status == "Disabled" || !nodeById.TryGetValue(route.NodeId, out var node)) continue;
            foreach (var domain in route.Domains)
            {
                if (!byDomain.TryGetValue(domain, out var list))
                {
                    list = [];
                    byDomain[domain] = list;
                }
                list.Add((node, route));
            }
        }

        var findings = new List<IngressAuditFinding>();
        foreach (var (domain, entries) in byDomain)
        {
            var providers = entries.Select(e => e.Node.Provider).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(x => x).ToArray();
            if (providers.Length <= 1) continue;
            var detail = string.Join("; ", entries.Select(e => $"{e.Node.Provider}:{e.Node.NodeName}/{e.Route.Name}").Distinct().Take(6));
            var fp = ComputeSha256($"cross-platform|{domain}|{string.Join(",", providers)}");
            findings.Add(new IngressAuditFinding
            {
                Id = Guid.CreateVersion7(),
                Site = entries[0].Node.Site,
                Provider = "multi",
                ClusterGroup = "cross-platform",
                NodeId = null,
                NodeName = string.Join(" + ", providers),
                RouteKey = domain,
                RuleCode = "CROSS_PLATFORM_DOMAIN_CONFLICT",
                Severity = "Medium",
                Title = $"Domain {domain} declared across multiple ingress providers ({string.Join(", ", providers)})",
                Detail = detail,
                Fingerprint = fp,
                FirstSeenAt = now,
                LastSeenAt = now,
            });
        }
        return findings;
    }

    public sealed record RouteDiffItem(
        string RouteKey,
        string Name,
        string ProjectGroup,
        string State, // Synced | OnlyNodeA | OnlyNodeB | ConfigMismatch
        string[] ChangedFields,
        string? RuleA,
        string? RuleB,
        string? ServiceA,
        string? ServiceB,
        string[] BackendsA,
        string[] BackendsB,
        bool? TlsA,
        bool? TlsB);

    public sealed record FileDiffItem(
        string RelativePath,
        string ProjectGroup,
        string State, // Synced | OnlyNodeA | OnlyNodeB | HashMismatch
        string? Sha256A,
        string? Sha256B,
        long? SizeA,
        long? SizeB);

    public static object CompareNodes(
        IngressNode nodeA,
        IReadOnlyList<IngressRoute> routesA,
        IReadOnlyList<IngressConfigFile> filesA,
        IngressNode nodeB,
        IReadOnlyList<IngressRoute> routesB,
        IReadOnlyList<IngressConfigFile> filesB)
    {
        var mapA = routesA.ToDictionary(r => r.RouteKey, StringComparer.OrdinalIgnoreCase);
        var mapB = routesB.ToDictionary(r => r.RouteKey, StringComparer.OrdinalIgnoreCase);
        var allKeys = mapA.Keys.Union(mapB.Keys, StringComparer.OrdinalIgnoreCase).OrderBy(k => k, StringComparer.OrdinalIgnoreCase).ToList();

        var routeDiffs = new List<RouteDiffItem>(allKeys.Count);
        foreach (var key in allKeys)
        {
            var hasA = mapA.TryGetValue(key, out var a);
            var hasB = mapB.TryGetValue(key, out var b);
            if (hasA && !hasB)
            {
                routeDiffs.Add(new(key, a!.Name, a.ProjectGroup, "OnlyNodeA", ["missing_on_peer"],
                    a.Rule, null, a.ServiceName, null, a.BackendTargets, [], a.TlsEnabled, null));
            }
            else if (!hasA && hasB)
            {
                routeDiffs.Add(new(key, b!.Name, b.ProjectGroup, "OnlyNodeB", ["missing_on_primary"],
                    null, b.Rule, null, b.ServiceName, [], b.BackendTargets, null, b.TlsEnabled));
            }
            else if (hasA && hasB)
            {
                var changed = new List<string>();
                if (!string.Equals(a!.Rule, b!.Rule, StringComparison.Ordinal)) changed.Add("rule");
                if (!string.Equals(a.ServiceName, b.ServiceName, StringComparison.Ordinal)) changed.Add("service");
                if (a.TlsEnabled != b.TlsEnabled) changed.Add("tls");
                if (!a.EntryPoints.OrderBy(x => x).SequenceEqual(b.EntryPoints.OrderBy(x => x))) changed.Add("entryPoints");
                if (!a.Middlewares.OrderBy(x => x).SequenceEqual(b.Middlewares.OrderBy(x => x))) changed.Add("middlewares");
                if (!a.BackendTargets.OrderBy(x => x).SequenceEqual(b.BackendTargets.OrderBy(x => x))) changed.Add("backends");
                if (!string.Equals(a.Status, b.Status, StringComparison.OrdinalIgnoreCase)) changed.Add("status");
                routeDiffs.Add(new(key, a.Name, string.IsNullOrEmpty(a.ProjectGroup) ? b.ProjectGroup : a.ProjectGroup,
                    changed.Count == 0 ? "Synced" : "ConfigMismatch", [.. changed],
                    a.Rule, b.Rule, a.ServiceName, b.ServiceName, a.BackendTargets, b.BackendTargets, a.TlsEnabled, b.TlsEnabled));
            }
        }

        // File-tree comparison (ignoring stray backup files for parity math, reporting active config files)
        var activeFilesA = filesA.Where(f => !f.IsBackupStray).ToDictionary(f => f.RelativePath, StringComparer.OrdinalIgnoreCase);
        var activeFilesB = filesB.Where(f => !f.IsBackupStray).ToDictionary(f => f.RelativePath, StringComparer.OrdinalIgnoreCase);
        var allPaths = activeFilesA.Keys.Union(activeFilesB.Keys, StringComparer.OrdinalIgnoreCase).OrderBy(p => p, StringComparer.OrdinalIgnoreCase).ToList();

        var fileDiffs = new List<FileDiffItem>(allPaths.Count);
        foreach (var path in allPaths)
        {
            var hasA = activeFilesA.TryGetValue(path, out var fa);
            var hasB = activeFilesB.TryGetValue(path, out var fb);
            if (hasA && !hasB)
                fileDiffs.Add(new(path, fa!.ProjectGroup, "OnlyNodeA", fa.Sha256, null, fa.SizeBytes, null));
            else if (!hasA && hasB)
                fileDiffs.Add(new(path, fb!.ProjectGroup, "OnlyNodeB", null, fb.Sha256, null, fb.SizeBytes));
            else if (hasA && hasB)
                fileDiffs.Add(new(path, string.IsNullOrEmpty(fa!.ProjectGroup) ? fb!.ProjectGroup : fa.ProjectGroup,
                    string.Equals(fa.Sha256, fb!.Sha256, StringComparison.OrdinalIgnoreCase) ? "Synced" : "HashMismatch",
                    fa.Sha256, fb.Sha256, fa.SizeBytes, fb.SizeBytes));
        }

        var safeNodeA = SanitizeShellToken(nodeA.NodeName);
        var safeNodeB = SanitizeShellToken(nodeB.NodeName);
        var rsyncDryRun = $"rsync -avzn --delete --include='*/' --include='*.yml' --include='*.yaml' --exclude='*.bak*' --exclude='*.tar.gz' --exclude='*' /etc/traefik/config/ {safeNodeB}:/etc/traefik/config/";
        var rsyncApply = $"rsync -avz --delete --include='*/' --include='*.yml' --include='*.yaml' --exclude='*.bak*' --exclude='*.tar.gz' --exclude='*' /etc/traefik/config/ {safeNodeB}:/etc/traefik/config/";

        var routeSummary = new
        {
            total = routeDiffs.Count,
            synced = routeDiffs.Count(r => r.State == "Synced"),
            onlyNodeA = routeDiffs.Count(r => r.State == "OnlyNodeA"),
            onlyNodeB = routeDiffs.Count(r => r.State == "OnlyNodeB"),
            mismatch = routeDiffs.Count(r => r.State == "ConfigMismatch"),
            versionMatch = string.Equals(nodeA.Version, nodeB.Version, StringComparison.OrdinalIgnoreCase),
        };

        var fileSummary = new
        {
            total = fileDiffs.Count,
            synced = fileDiffs.Count(f => f.State == "Synced"),
            onlyNodeA = fileDiffs.Count(f => f.State == "OnlyNodeA"),
            onlyNodeB = fileDiffs.Count(f => f.State == "OnlyNodeB"),
            hashMismatch = fileDiffs.Count(f => f.State == "HashMismatch"),
        };

        return new
        {
            driftMode = nodeA.DriftMode,
            nodeA = new { nodeA.Id, nodeA.NodeName, nodeA.Provider, nodeA.Version, nodeA.RouteCount, nodeA.FileCount, nodeA.ErrorCount, nodeA.LastSnapshotAt, nodeA.FileTreeHash },
            nodeB = new { nodeB.Id, nodeB.NodeName, nodeB.Provider, nodeB.Version, nodeB.RouteCount, nodeB.FileCount, nodeB.ErrorCount, nodeB.LastSnapshotAt, nodeB.FileTreeHash },
            routeSummary,
            fileSummary,
            routes = routeDiffs,
            files = fileDiffs,
            syncHelper = nodeA.Provider == "traefik"
                ? new
                {
                    source = safeNodeA,
                    target = safeNodeB,
                    dryRunCommand = rsyncDryRun,
                    applyCommand = rsyncApply,
                    verifyHint = "After running rsync, KOSMOS agent automatically re-hashes /etc/traefik/config within 30s and confirms 100% SHA-256 parity.",
                }
                : null,
        };
    }

    private static string SanitizeShellToken(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return "peer-node";
        var cleaned = new string(name.Where(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.').ToArray());
        return cleaned.Length > 0 ? cleaned : "peer-node";
    }
}
