using System.Net;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class IncidentEvidence
{
    public Guid? ServiceId { get; set; }
    public Guid IncidentId { get; set; }
    public Guid EventId { get; set; }
    public string Source { get; set; } = "";
    public string SourceIp { get; set; } = "";
    public string Origin { get; set; } = "";
    public DateTimeOffset At { get; set; }
    public string Summary { get; set; } = "";
    public string Detail { get; set; } = "";
}

internal static class IpInvestigation
{
    private const int TimelineLimit = 100;
    internal const int EvidenceLimit = 200;
    private static readonly string[] Sources = ["Firewall", "Suricata", "HAProxy", "Wazuh", "Ingress", "NetBird"];

    private sealed record Match(Guid Id, string Source, string SourceIp, string Origin, DateTimeOffset At,
        string Summary, string Detail, bool Demo = false, DateTimeOffset? OccurredAt = null, DateTimeOffset? ReceivedAt = null)
    {
        public Selection Reference => new(Id, Source);
    }
    private sealed record SourceCount(string Source, long Count);
    private sealed record Selection(Guid Id, string Source);
    private sealed record EvidenceInput(string Ip, int? Hours, string? Firewall, string? Site, Selection[] Events,
        Guid? IncidentId, string? Title, int Priority);

    public static void Map(RouteGroupBuilder api)
    {
        var group = api.MapGroup("").RequireAuthorization("Operate");
        group.MapGet("/investigation/ip", Search);
        group.MapGet("/investigation/ip/network-counts", CountNetwork);
        group.MapPost("/investigation/evidence", Attach);
        group.MapGet("/incidents/{id:guid}/evidence", ReadEvidence);
    }

    private static async Task<IResult> Search(string ip, int? hours, string? source, string? firewall, string? site, bool? networkOnly, bool? includeCounts,
        Store db, GeoIp geo, CancellationToken ct)
    {
        if (!ValidScope(ip, firewall, site, out var address) ||
            source is not null && (!Sources.Contains(source) || networkOnly == true && source == "Wazuh"))
            return Results.BadRequest(new { error = "Enter a valid IPv4 or IPv6 address and filters." });
        var start = Start(hours);
        var network = NetworkEvents(db, address, start, firewall);
        var wazuh = WazuhEvents(db, address, start, site);
        var ingress = IngressEvents(db, address, start);
        var netbird = NetBirdEvents(db, address, start);
        List<SourceCount> counts = includeCounts == false ? [] : await NetworkCounts(network, ct);
        if (includeCounts != false)
        {
            if (networkOnly != true)
            {
                counts.Add(new("Wazuh", await wazuh.LongCountAsync(ct)));
                var ingressCnt = await ingress.LongCountAsync(ct);
                if (ingressCnt > 0) counts.Add(new("Ingress", ingressCnt));
                var nbCnt = await netbird.LongCountAsync(ct);
                if (nbCnt > 0) counts.Add(new("NetBird", nbCnt));
            }
        }
        var items = new List<Match>();
        if (source is null or "Firewall" or "Suricata" or "HAProxy")
        {
            if (source is not null) network = network.Where(x => x.Kind == source);
            // Rank narrow index-backed rows first; read full event payloads only for the selected IDs.
            var top = network.OrderByDescending(x => x.OccurredAt ?? x.ReceivedAt).ThenByDescending(x => x.Id)
                .Select(x => x.Id).Take(TimelineLimit);
            var rows = await top.Join(db.FirewallEvents.AsNoTracking(), id => id, row => row.Id, (_, row) => row)
                .ToListAsync(ct);
            items.AddRange(rows.Select(NetworkMatch));
        }
        if (networkOnly != true && (source is null or "Wazuh"))
        {
            var rows = await wazuh.OrderByDescending(x => x.LastSeen).ThenByDescending(x => x.Id)
                .Take(TimelineLimit).ToListAsync(ct);
            items.AddRange(rows.Select(WazuhMatch));
        }
        if (networkOnly != true && (source is null or "Ingress"))
        {
            var rows = await ingress.OrderByDescending(x => x.OccurredAt).ThenByDescending(x => x.Id)
                .Take(TimelineLimit).ToListAsync(ct);
            items.AddRange(rows.Select(IngressMatch));
        }
        if (networkOnly != true && (source is null or "NetBird"))
        {
            var rows = await netbird.OrderByDescending(x => x.OccurredAt).ThenByDescending(x => x.Id)
                .Take(TimelineLimit).ToListAsync(ct);
            items.AddRange(rows.Select(NetBirdMatch));
        }
        return Results.Ok(new
        {
            ip = address.ToString(), country = geo.CountryCode(address), countrySources = geo.Countries(address), maxMindAttribution = geo.UsesMaxMind, dbIpAttribution = geo.CountryUsesDbIp, counts, limit = TimelineLimit,
            items = items.OrderByDescending(x => x.At).ThenByDescending(x => x.Id).Take(TimelineLimit)
        });
    }

    private static async Task<IResult> CountNetwork(string ip, int? hours, string? firewall, Store db, CancellationToken ct)
    {
        if (!ValidScope(ip, firewall, null, out var address))
            return Results.BadRequest(new { error = "Enter a valid IPv4 or IPv6 address and filters." });
        return Results.Ok(await NetworkCounts(NetworkEvents(db, address, Start(hours), firewall), ct));
    }

    private static Task<List<SourceCount>> NetworkCounts(IQueryable<FirewallEvent> network, CancellationToken ct) =>
        network.GroupBy(x => x.Kind).OrderBy(g => g.Key).Select(g => new SourceCount(g.Key, g.LongCount())).ToListAsync(ct);

    private static async Task<IResult> Attach(EvidenceInput input, Store db, HttpContext http, CancellationToken ct)
    {
        if (!ValidScope(input.Ip, input.Firewall, input.Site, out var address) ||
            input.Events is not { Length: > 0 and <= TimelineLimit } ||
            input.Events.Any(x => x is null || !Sources.Contains(x.Source)) ||
            input.IncidentId is null && (!Ingestion.Required(input.Title, 240) || input.Priority is < 0 or > 4))
            return Results.BadRequest();

        var selected = input.Events.Distinct().ToHashSet();
        var start = Start(input.Hours);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var incident = input.IncidentId is Guid id
            ? await db.Incidents.FromSqlInterpolated($"SELECT * FROM \"Incidents\" WHERE \"Id\" = {id} FOR UPDATE").SingleOrDefaultAsync(ct)
            : null;
        if (input.IncidentId is not null && incident is null) return Results.NotFound();

        var existing = incident is null ? [] : await db.IncidentEvidence.AsNoTracking()
            .Where(x => x.IncidentId == incident.Id).Select(x => new Selection(x.EventId, x.Source)).ToListAsync(ct);
        // A retried attachment remains successful after the source data expires.
        selected.ExceptWith(existing);
        var networkIds = selected.Where(x => x.Source is "Firewall" or "Suricata" or "HAProxy").Select(x => x.Id).ToArray();
        var wazuhIds = selected.Where(x => x.Source == "Wazuh").Select(x => x.Id).ToArray();
        var ingressIds = selected.Where(x => x.Source == "Ingress").Select(x => x.Id).ToArray();
        var netbirdIds = selected.Where(x => x.Source == "NetBird").Select(x => x.Id).ToArray();
        var network = networkIds.Length == 0 ? [] :
            await NetworkEvents(db, address, start, input.Firewall).Where(x => networkIds.Contains(x.Id)).ToListAsync(ct);
        var wazuh = wazuhIds.Length == 0 ? [] :
            await WazuhEvents(db, address, start, input.Site).Where(x => wazuhIds.Contains(x.Id)).ToListAsync(ct);
        var ingressRows = ingressIds.Length == 0 ? [] :
            await IngressEvents(db, address, start).Where(x => ingressIds.Contains(x.Id)).ToListAsync(ct);
        var netbirdRows = netbirdIds.Length == 0 ? [] :
            await NetBirdEvents(db, address, start).Where(x => netbirdIds.Contains(x.Id)).ToListAsync(ct);
        var matches = network.Select(NetworkMatch)
            .Concat(wazuh.Select(WazuhMatch))
            .Concat(ingressRows.Select(IngressMatch))
            .Concat(netbirdRows.Select(NetBirdMatch))
            .Where(x => selected.Contains(new Selection(x.Id, x.Source))).ToArray();
        if (matches.Length != selected.Count)
            return Results.Conflict(new { error = "Some events are no longer available. Refresh the investigation and select them again." });
        if (existing.Count + matches.Length > EvidenceLimit)
            return Results.Conflict(new { error = $"An incident can hold up to {EvidenceLimit} evidence records." });
        var origins = matches.Select(x => x.Demo).Distinct().ToArray();
        if (origins.Length > 1 || incident is not null && origins.Length == 1 && origins[0] != incident.Demo)
            return Results.BadRequest(new { error = "Demo and production events cannot share an incident." });

        if (incident is null)
        {
            incident = new Incident { Id = Guid.NewGuid(), Title = SafeData.Text(input.Title)!, Priority = input.Priority,
                OpenedAt = DateTimeOffset.UtcNow, Demo = origins[0] };
            db.Incidents.Add(incident);
            Operations.Record(db, http, "Incident", incident.Id, "Created", null);
        }
        var incidentId = incident.Id;
        db.IncidentEvidence.AddRange(matches.Select(x => new IncidentEvidence
        {
            IncidentId = incidentId, EventId = x.Id, Source = x.Source, SourceIp = address.ToString(),
            Origin = x.Origin, At = x.At, Summary = SafeData.Text(x.Summary) ?? "", Detail = SafeData.Text(x.Detail) ?? ""
        }));
        if (matches.Length > 0)
            Operations.Record(db, http, "Incident", incidentId, "Evidence attached", $"{matches.Length} timeline records");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Ok(new { incidentId });
    }

    private static async Task<IResult> ReadEvidence(Guid id, Store db, CancellationToken ct) =>
        Results.Ok(await db.IncidentEvidence.AsNoTracking().Where(x => x.IncidentId == id)
            .OrderByDescending(x => x.At).ThenByDescending(x => x.EventId).ToListAsync(ct));

    private static DateTimeOffset Start(int? hours) => DateTimeOffset.UtcNow.AddHours(-Math.Clamp(hours ?? 24, 1, 720));

    private static bool ValidScope(string? ip, string? firewall, string? site, out IPAddress address)
    {
        address = IPAddress.None;
        if (ip is not { Length: > 0 and <= 64 } || ip.Contains('%') || firewall?.Length > 200 || site?.Length > 120 ||
            !IPAddress.TryParse(ip.Trim(), out var parsed)) return false;
        address = parsed;
        return true;
    }

    private static IQueryable<FirewallEvent> NetworkEvents(Store db, IPAddress address, DateTimeOffset start, string? firewall)
    {
        var ip = address.ToString();
        var rows = db.FirewallEvents.AsNoTracking().Where(x => x.SourceIp == ip && x.ReceivedAt >= start);
        return firewall is null ? rows : rows.Where(x => x.Firewall == firewall);
    }

    private static IQueryable<Alert> WazuhEvents(Store db, IPAddress address, DateTimeOffset start, string? site)
    {
        var ip = address.ToString();
        // Historical Wazuh envelopes may have noncanonical IPv6 text or an invalid address.
        return db.Alerts.FromSqlInterpolated($"""
            SELECT * FROM "Alerts" WHERE "Source" = 'wazuh' AND "LastSeen" >= {start}
            AND CASE WHEN pg_input_is_valid("SourceIp", 'inet')
                     THEN host("SourceIp"::inet) = host({ip}::inet) AND strpos("SourceIp", '/') = 0
                     ELSE FALSE END
            """).AsNoTracking().Where(x => site == null || x.Site == site);
    }

    private static Match NetworkMatch(FirewallEvent row) =>
        new(row.Id, row.Kind, row.SourceIp, row.Firewall, row.OccurredAt ?? row.ReceivedAt,
            row.Kind == "HAProxy" ? $"HTTP {row.HttpStatus} · {row.Frontend} → {row.Backend}/{row.BackendServer}" :
            row.Kind == "Suricata" ? row.Signature ?? "Suricata alert" :
            $"{row.Action} → {row.DestinationIp}{(row.DestinationPort is int port ? $" port {port}" : "")}",
             row.Kind == "HAProxy" ? row.DurationMs is int ms ? $"{ms} ms" : "" :
             string.Join(" · ", new[] { row.Interface, row.Direction, row.Protocol, row.Rule }.Where(x => x.Length > 0)),
             OccurredAt: row.OccurredAt, ReceivedAt: row.ReceivedAt);

    private static Match WazuhMatch(Alert row) =>
        new(row.Id, "Wazuh", row.SourceIp!, row.Site, row.LastSeen, row.Title,
            string.Join(" · ", new[] { row.Agent, row.RuleId, $"{row.Occurrences} alerts" }.Where(x => !string.IsNullOrEmpty(x))), row.Demo);

    private static IQueryable<TrafficTraceEvent> IngressEvents(Store db, IPAddress address, DateTimeOffset start)
    {
        var ip = address.ToString();
        return db.TrafficTraceEvents.AsNoTracking().Where(x => x.ClientIp == ip && x.ReceivedAt >= start);
    }

    private static IQueryable<NetBirdFlowEvent> NetBirdEvents(Store db, IPAddress address, DateTimeOffset start)
    {
        var ip = address.ToString();
        return db.NetBirdFlowEvents.AsNoTracking()
            .Where(x => x.OccurredAt >= start && (x.SourcePeerIp == ip || x.DestinationIp == ip || x.NatSourceIp == ip));
    }

    private static Match IngressMatch(TrafficTraceEvent row) =>
        new(row.Id, "Ingress", row.ClientIp, $"{row.Provider}:{row.NodeName ?? "edge"}", row.OccurredAt,
            $"HTTP {row.Status} · {row.Method ?? "GET"} {row.Host}{row.Path ?? "/"}",
            string.Join(" · ", new[] { row.Router, row.BackendAddress, $"{row.DurationMs:0.#} ms", row.AttackTag, row.UserAgent }.Where(x => !string.IsNullOrWhiteSpace(x))),
            OccurredAt: row.OccurredAt, ReceivedAt: row.ReceivedAt);

    private static Match NetBirdMatch(NetBirdFlowEvent row) =>
        new(row.Id, "NetBird", row.SourcePeerIp, row.RouterName, row.OccurredAt,
            $"VPN {row.UserEmail ?? row.PeerName ?? row.SourcePeerIp} → {row.MatchedResource ?? row.DestinationIp}{(row.DestinationPort is int p ? $":{p}" : "")}",
            string.Join(" · ", new[] { row.DestinationScope, row.Protocol.ToUpperInvariant(), $"↑{row.BytesSent:N0}B ↓{row.BytesReceived:N0}B", row.AnomalyTag }.Where(x => !string.IsNullOrWhiteSpace(x))),
            OccurredAt: row.OccurredAt, ReceivedAt: row.ReceivedAt);
}
