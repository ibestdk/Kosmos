using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class GlobalSearch
{
    public static void Map(WebApplication app)
    {
        app.MapGet("/api/v1/search", Search).RequireAuthorization();
    }

    private static async Task<IResult> Search(string? q, HttpContext c, Store db, CancellationToken ct)
    {
        var raw = (q ?? "").Trim();
        if (raw.Length == 0 || raw.Length > 120)
            return Results.Ok(new
            {
                query = raw,
                alerts = Array.Empty<object>(),
                assets = Array.Empty<object>(),
                incidents = Array.Empty<object>(),
                routes = Array.Empty<object>(),
                nodes = Array.Empty<object>(),
                peers = Array.Empty<object>(),
                vulnerabilities = Array.Empty<object>(),
            });

        var pattern = $"%{EscapeLike(raw)}%";
        var operate = c.User.IsInRole("Admin") || c.User.IsInRole("Operator");

        var alerts = await db.Alerts.AsNoTracking()
            .Where(a => EF.Functions.ILike(a.Title, pattern)
                || (a.RuleId != null && EF.Functions.ILike(a.RuleId, pattern))
                || (a.SourceIp != null && EF.Functions.ILike(a.SourceIp, pattern))
                || (a.Agent != null && EF.Functions.ILike(a.Agent, pattern)))
            .OrderByDescending(a => a.LastSeen)
            .Take(6)
            .Select(a => new
            {
                a.Id,
                a.Title,
                a.Source,
                a.Site,
                a.Severity,
                a.RuleId,
                a.SourceIp,
                a.TeamStatus,
                a.LastSeen,
            })
            .ToListAsync(ct);

        var assets = await db.Assets.AsNoTracking()
            .Where(a => EF.Functions.ILike(a.Name, pattern)
                || EF.Functions.ILike(a.Site, pattern)
                || (a.Group != null && EF.Functions.ILike(a.Group, pattern)))
            .OrderBy(a => a.Name)
            .Take(6)
            .Select(a => new { a.Id, a.Name, a.Site, a.Status, a.Group })
            .ToListAsync(ct);

        var incidents = await db.Incidents.AsNoTracking()
            .Where(i => EF.Functions.ILike(i.Title, pattern)
                || (i.Owner != null && EF.Functions.ILike(i.Owner, pattern)))
            .OrderByDescending(i => i.OpenedAt)
            .Take(6)
            .Select(i => new { i.Id, i.Title, i.Status, i.Priority, i.OpenedAt })
            .ToListAsync(ct);

        object[] routes = [];
        object[] nodes = [];
        object[] peers = [];
        object[] vulnerabilities = [];

        if (operate)
        {
            var matchedNodes = await db.IngressNodes.AsNoTracking()
                .Where(n => EF.Functions.ILike(n.NodeName, pattern)
                    || EF.Functions.ILike(n.Provider, pattern)
                    || EF.Functions.ILike(n.Site, pattern)
                    || EF.Functions.ILike(n.ClusterGroup, pattern))
                .OrderBy(n => n.NodeName)
                .Take(6)
                .Select(n => new { n.Id, n.NodeName, n.Provider, n.Site, n.Status, n.RouteCount, n.AgentVersion })
                .ToListAsync(ct);
            nodes = matchedNodes.Cast<object>().ToArray();

            var nodeMap = await db.IngressNodes.AsNoTracking()
                .Select(n => new { n.Id, n.NodeName, n.Provider })
                .ToDictionaryAsync(n => n.Id, ct);

            var matchedRoutes = await db.IngressRoutes.AsNoTracking()
                .Where(r => EF.Functions.ILike(r.Name, pattern)
                    || EF.Functions.ILike(r.Rule, pattern)
                    || EF.Functions.ILike(r.ServiceName, pattern)
                    || EF.Functions.ILike(r.ProjectGroup, pattern))
                .OrderBy(r => r.Name)
                .Take(6)
                .Select(r => new { r.Id, r.NodeId, r.Provider, r.Name, r.Domains, r.ProjectGroup, r.Status })
                .ToListAsync(ct);
            routes = matchedRoutes.Select(r => new
            {
                r.Id,
                r.Provider,
                r.Name,
                r.Domains,
                r.ProjectGroup,
                r.Status,
                nodeName = nodeMap.TryGetValue(r.NodeId, out var nm) ? nm.NodeName : "",
            }).Cast<object>().ToArray();

            var matchedPeers = await db.NetBirdPeerDirectory.AsNoTracking()
                .Where(p => EF.Functions.ILike(p.Name, pattern)
                    || EF.Functions.ILike(p.OverlayIp, pattern)
                    || (p.UserEmail != null && EF.Functions.ILike(p.UserEmail, pattern))
                    || (p.UserName != null && EF.Functions.ILike(p.UserName, pattern)))
                .OrderByDescending(p => p.Connected)
                .ThenBy(p => p.Name)
                .Take(6)
                .Select(p => new { p.PeerId, p.Name, p.OverlayIp, p.UserEmail, p.UserName, p.Connected, p.Os })
                .ToListAsync(ct);
            peers = matchedPeers.Cast<object>().ToArray();

            var grantedSites = await VulnerabilitySiteAccess.GrantedSites(db, c.User).ToListAsync(ct);
            if (grantedSites.Count > 0)
            {
                var matchedVulns = await db.VulnerabilityFindings.AsNoTracking()
                    .Where(v => grantedSites.Contains(v.Site)
                        && (EF.Functions.ILike(v.VulnerabilityId, pattern)
                            || EF.Functions.ILike(v.Package, pattern)))
                    .OrderByDescending(v => v.BaseScore)
                    .Take(6)
                    .Select(v => new { v.Id, v.VulnerabilityId, v.Package, v.Version, v.Severity, v.BaseScore, v.Site })
                    .ToListAsync(ct);
                vulnerabilities = matchedVulns.Cast<object>().ToArray();
            }
        }

        return Results.Ok(new
        {
            query = raw,
            alerts,
            assets,
            incidents,
            routes,
            nodes,
            peers,
            vulnerabilities,
        });
    }

    private static string EscapeLike(string input) =>
        input.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_");
}
