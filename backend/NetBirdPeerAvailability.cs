using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Kosmos;

/// <summary>
/// Read-only NetBird peer availability mapping and fixture-backed server adapter (Issue #99).
/// Keeps NetBird credentials and raw provider DTOs strictly server-side.
/// Intentionally defines no public HTTP routes, EF Core migrations, or live polling until
/// Codex Plus signs off on site authorization, identity mapping, credential boundaries, and schemas.
/// </summary>
public interface INetBirdPeerAvailabilitySource
{
    Task<NetBirdPeerAvailabilityQueryResult> QueryAsync(
        NetBirdPeerQuery query,
        CancellationToken cancellationToken = default);
}

public sealed record NetBirdPeerQuery(
    IReadOnlyCollection<string> AllowedSites,
    string? RequestedSite = null,
    DateTimeOffset? EvaluatedAtUtc = null,
    int FreshnessThresholdSeconds = NetBirdPeerMapper.DefaultFreshnessThresholdSeconds);

public sealed record NetBirdPeerAvailabilityView(
    string Site,
    string SourceInstance,
    string PeerKey,
    string ProviderPeerId,
    string DisplayName,
    string? OverlayIp,
    string? DnsLabel,
    string? Os,
    string? ClientVersion,
    string ReportedState,
    string AvailabilityState,
    string Freshness,
    DateTimeOffset? ObservedAtUtc,
    long? AgeSeconds,
    int DuplicateObservations);

public sealed record NetBirdPeerAvailabilitySummary(
    int Total,
    int Connected,
    int Disconnected,
    int Stale,
    int Unknown,
    int DuplicateObservationsMerged,
    int RejectedInvalidRecords);

public sealed record NetBirdPeerAvailabilityQueryResult(
    DateTimeOffset EvaluatedAtUtc,
    int FreshnessThresholdSeconds,
    bool SiteAccessDenied,
    IReadOnlyList<NetBirdPeerAvailabilityView> Peers,
    NetBirdPeerAvailabilitySummary Summary);

internal sealed record NetBirdRawPeerDto(
    [property: JsonPropertyName("id")] string? Id,
    [property: JsonPropertyName("name")] string? Name,
    [property: JsonPropertyName("hostname")] string? Hostname,
    [property: JsonPropertyName("ip")] string? Ip,
    [property: JsonPropertyName("dns_label")] string? DnsLabel,
    [property: JsonPropertyName("connected")] bool? Connected,
    [property: JsonPropertyName("last_seen")] string? LastSeen,
    [property: JsonPropertyName("os")] string? Os,
    [property: JsonPropertyName("version")] string? Version);

internal sealed record NetBirdFixtureSnapshot(
    [property: JsonPropertyName("site")] string Site,
    [property: JsonPropertyName("sourceInstance")] string SourceInstance,
    [property: JsonPropertyName("peers")] IReadOnlyList<NetBirdRawPeerDto> Peers);

internal sealed record NetBirdFixtureDocument(
    [property: JsonPropertyName("source")] string? Source,
    [property: JsonPropertyName("evaluatedAtUtc")] DateTimeOffset? EvaluatedAtUtc,
    [property: JsonPropertyName("freshnessThresholdSeconds")] int? FreshnessThresholdSeconds,
    [property: JsonPropertyName("snapshots")] IReadOnlyList<NetBirdFixtureSnapshot> Snapshots);

public static class NetBirdPeerMapper
{
    public const int DefaultFreshnessThresholdSeconds = 300;
    public const int MaxFutureSkewSeconds = 60;

    public const string StateConnected = "connected";
    public const string StateDisconnected = "disconnected";
    public const string StateStale = "stale";
    public const string StateUnknown = "unknown";
    public const string FreshnessFresh = "fresh";

    private sealed class CandidatePeer
    {
        public required NetBirdPeerAvailabilityView View { get; set; }
        public int MetadataScore { get; set; }
        public int DuplicateCount { get; set; }
    }

    internal static NetBirdPeerAvailabilityQueryResult MapSnapshots(
        IReadOnlyList<NetBirdFixtureSnapshot> snapshots,
        NetBirdPeerQuery query,
        DateTimeOffset fallbackEvaluatedAtUtc)
    {
        var evaluatedAtUtc = (query.EvaluatedAtUtc ?? fallbackEvaluatedAtUtc).ToUniversalTime();
        var thresholdSeconds = query.FreshnessThresholdSeconds > 0
            ? query.FreshnessThresholdSeconds
            : DefaultFreshnessThresholdSeconds;

        var allowedSites = new HashSet<string>(
            (query.AllowedSites ?? [])
                .Select(s => SanitizeSingleLine(s, 100))
                .Where(s => !string.IsNullOrEmpty(s))!,
            StringComparer.OrdinalIgnoreCase);

        var requestedSite = SanitizeSingleLine(query.RequestedSite, 100);
        if (!string.IsNullOrEmpty(requestedSite) && !allowedSites.Contains(requestedSite))
        {
            return new NetBirdPeerAvailabilityQueryResult(
                evaluatedAtUtc,
                thresholdSeconds,
                SiteAccessDenied: true,
                Peers: [],
                Summary: new NetBirdPeerAvailabilitySummary(0, 0, 0, 0, 0, 0, 0));
        }

        if (allowedSites.Count == 0)
        {
            return new NetBirdPeerAvailabilityQueryResult(
                evaluatedAtUtc,
                thresholdSeconds,
                SiteAccessDenied: false,
                Peers: [],
                Summary: new NetBirdPeerAvailabilitySummary(0, 0, 0, 0, 0, 0, 0));
        }

        var deduplicated = new Dictionary<string, CandidatePeer>(StringComparer.OrdinalIgnoreCase);
        var duplicatesMerged = 0;
        var rejectedInvalid = 0;

        foreach (var snapshot in snapshots)
        {
            var site = SanitizeSingleLine(snapshot.Site, 100);
            var sourceInstance = SanitizeSingleLine(snapshot.SourceInstance, 100);
            if (string.IsNullOrEmpty(site) || string.IsNullOrEmpty(sourceInstance))
            {
                rejectedInvalid += snapshot.Peers?.Count ?? 0;
                continue;
            }

            if (!allowedSites.Contains(site))
                continue;

            if (!string.IsNullOrEmpty(requestedSite) &&
                !string.Equals(site, requestedSite, StringComparison.OrdinalIgnoreCase))
                continue;

            if (snapshot.Peers is null)
                continue;

            foreach (var raw in snapshot.Peers)
            {
                var providerPeerId = SanitizeSingleLine(raw.Id, 128);
                if (string.IsNullOrEmpty(providerPeerId))
                {
                    rejectedInvalid++;
                    continue;
                }

                var peerKey = BuildPeerKey(site, sourceInstance, providerPeerId);
                var mapped = MapSinglePeer(
                    site,
                    sourceInstance,
                    peerKey,
                    providerPeerId,
                    raw,
                    evaluatedAtUtc,
                    thresholdSeconds);

                var score = ComputeMetadataScore(mapped);

                if (deduplicated.TryGetValue(peerKey, out var existing))
                {
                    duplicatesMerged++;
                    existing.DuplicateCount++;
                    if (ShouldReplace(existing.View, existing.MetadataScore, mapped, score))
                    {
                        existing.View = mapped;
                        existing.MetadataScore = score;
                    }
                }
                else
                {
                    deduplicated[peerKey] = new CandidatePeer
                    {
                        View = mapped,
                        MetadataScore = score,
                        DuplicateCount = 0
                    };
                }
            }
        }

        var peers = deduplicated.Values
            .Select(c => c.View with { DuplicateObservations = c.DuplicateCount })
            .OrderBy(p => p.Site, StringComparer.OrdinalIgnoreCase)
            .ThenBy(p => p.SourceInstance, StringComparer.OrdinalIgnoreCase)
            .ThenBy(p => p.ProviderPeerId, StringComparer.OrdinalIgnoreCase)
            .ToArray();

        var summary = new NetBirdPeerAvailabilitySummary(
            Total: peers.Length,
            Connected: peers.Count(p => p.AvailabilityState == StateConnected),
            Disconnected: peers.Count(p => p.AvailabilityState == StateDisconnected),
            Stale: peers.Count(p => p.AvailabilityState == StateStale),
            Unknown: peers.Count(p => p.AvailabilityState == StateUnknown),
            DuplicateObservationsMerged: duplicatesMerged,
            RejectedInvalidRecords: rejectedInvalid);

        return new NetBirdPeerAvailabilityQueryResult(
            evaluatedAtUtc,
            thresholdSeconds,
            SiteAccessDenied: false,
            Peers: peers,
            Summary: summary);
    }

    public static string BuildPeerKey(string site, string sourceInstance, string providerPeerId)
        => $"{site}::{sourceInstance}::{providerPeerId}";

    private static NetBirdPeerAvailabilityView MapSinglePeer(
        string site,
        string sourceInstance,
        string peerKey,
        string providerPeerId,
        NetBirdRawPeerDto raw,
        DateTimeOffset evaluatedAtUtc,
        int thresholdSeconds)
    {
        var displayName = SanitizeSingleLine(raw.Name, 120)
            ?? SanitizeSingleLine(raw.Hostname, 120)
            ?? providerPeerId;

        var overlayIp = SanitizeSingleLine(raw.Ip, 64);
        var dnsLabel = SanitizeSingleLine(raw.DnsLabel, 200);
        var os = SanitizeSingleLine(raw.Os, 80);
        var clientVersion = SanitizeSingleLine(raw.Version, 40);

        var reportedState = raw.Connected switch
        {
            true => StateConnected,
            false => StateDisconnected,
            null => StateUnknown
        };

        var observedAtUtc = ParseObservedAtUtc(raw.LastSeen, evaluatedAtUtc);

        string freshness;
        string availabilityState;
        long? ageSeconds;

        if (reportedState == StateUnknown || observedAtUtc is null)
        {
            freshness = StateUnknown;
            availabilityState = StateUnknown;
            ageSeconds = null;
        }
        else
        {
            var deltaSeconds = (evaluatedAtUtc - observedAtUtc.Value).TotalSeconds;
            var clampedAge = deltaSeconds < 0 ? 0L : (long)Math.Floor(deltaSeconds);
            ageSeconds = clampedAge;

            if (clampedAge > thresholdSeconds)
            {
                freshness = StateStale;
                availabilityState = StateStale;
            }
            else
            {
                freshness = FreshnessFresh;
                availabilityState = reportedState;
            }
        }

        return new NetBirdPeerAvailabilityView(
            Site: site,
            SourceInstance: sourceInstance,
            PeerKey: peerKey,
            ProviderPeerId: providerPeerId,
            DisplayName: displayName,
            OverlayIp: overlayIp,
            DnsLabel: dnsLabel,
            Os: os,
            ClientVersion: clientVersion,
            ReportedState: reportedState,
            AvailabilityState: availabilityState,
            Freshness: freshness,
            ObservedAtUtc: observedAtUtc,
            AgeSeconds: ageSeconds,
            DuplicateObservations: 0);
    }

    private static DateTimeOffset? ParseObservedAtUtc(string? rawLastSeen, DateTimeOffset evaluatedAtUtc)
    {
        if (string.IsNullOrWhiteSpace(rawLastSeen))
            return null;

        if (!DateTimeOffset.TryParse(
                rawLastSeen.Trim(),
                CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
                out var parsed))
        {
            return null;
        }

        var utc = parsed.ToUniversalTime();
        // Treat Go zero-time (0001-01-01T00:00:00Z) as absent observation.
        if (utc.Year <= 1)
            return null;

        // Treat timestamps beyond tolerated future clock skew as invalid/unobserved.
        if ((utc - evaluatedAtUtc).TotalSeconds > MaxFutureSkewSeconds)
            return null;

        return utc;
    }

    private static bool ShouldReplace(
        NetBirdPeerAvailabilityView existing,
        int existingScore,
        NetBirdPeerAvailabilityView incoming,
        int incomingScore)
    {
        if (incoming.ObservedAtUtc.HasValue && !existing.ObservedAtUtc.HasValue)
            return true;
        if (!incoming.ObservedAtUtc.HasValue && existing.ObservedAtUtc.HasValue)
            return false;

        if (incoming.ObservedAtUtc.HasValue && existing.ObservedAtUtc.HasValue)
        {
            var cmp = incoming.ObservedAtUtc.Value.CompareTo(existing.ObservedAtUtc.Value);
            if (cmp != 0)
                return cmp > 0;
        }

        var existingKnown = existing.ReportedState != StateUnknown ? 1 : 0;
        var incomingKnown = incoming.ReportedState != StateUnknown ? 1 : 0;
        if (incomingKnown != existingKnown)
            return incomingKnown > existingKnown;

        return incomingScore > existingScore;
    }

    private static int ComputeMetadataScore(NetBirdPeerAvailabilityView peer)
    {
        var score = 0;
        if (!string.IsNullOrEmpty(peer.DisplayName) && peer.DisplayName != peer.ProviderPeerId) score++;
        if (!string.IsNullOrEmpty(peer.OverlayIp)) score++;
        if (!string.IsNullOrEmpty(peer.DnsLabel)) score++;
        if (!string.IsNullOrEmpty(peer.Os)) score++;
        if (!string.IsNullOrEmpty(peer.ClientVersion)) score++;
        return score;
    }

    private static string? SanitizeSingleLine(string? value, int maxLength)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;

        var cleaned = value
            .Replace('\r', ' ')
            .Replace('\n', ' ')
            .Trim();

        if (cleaned.Length == 0)
            return null;

        return cleaned.Length <= maxLength ? cleaned : cleaned[..maxLength];
    }
}

public sealed class FixtureNetBirdPeerAvailabilityAdapter : INetBirdPeerAvailabilitySource
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNameCaseInsensitive = true
    };

    private readonly NetBirdFixtureDocument _document;

    internal FixtureNetBirdPeerAvailabilityAdapter(NetBirdFixtureDocument document)
    {
        _document = document ?? throw new ArgumentNullException(nameof(document));
    }

    public static FixtureNetBirdPeerAvailabilityAdapter FromJson(string json)
    {
        if (string.IsNullOrWhiteSpace(json))
            throw new ArgumentException("Fixture JSON must not be empty.", nameof(json));

        var document = JsonSerializer.Deserialize<NetBirdFixtureDocument>(json, JsonOptions)
            ?? throw new InvalidDataException("NetBird fixture document could not be parsed.");

        return new FixtureNetBirdPeerAvailabilityAdapter(document);
    }

    public static FixtureNetBirdPeerAvailabilityAdapter FromJsonFile(string filePath)
    {
        if (string.IsNullOrWhiteSpace(filePath))
            throw new ArgumentException("Fixture file path must not be empty.", nameof(filePath));

        return FromJson(File.ReadAllText(filePath));
    }

    public Task<NetBirdPeerAvailabilityQueryResult> QueryAsync(
        NetBirdPeerQuery query,
        CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();

        var effectiveQuery = query with
        {
            EvaluatedAtUtc = query.EvaluatedAtUtc ?? _document.EvaluatedAtUtc ?? DateTimeOffset.UtcNow,
            FreshnessThresholdSeconds = query.FreshnessThresholdSeconds > 0
                ? query.FreshnessThresholdSeconds
                : _document.FreshnessThresholdSeconds ?? NetBirdPeerMapper.DefaultFreshnessThresholdSeconds
        };

        var result = NetBirdPeerMapper.MapSnapshots(
            _document.Snapshots ?? [],
            effectiveQuery,
            _document.EvaluatedAtUtc ?? DateTimeOffset.UtcNow);

        return Task.FromResult(result);
    }
}
