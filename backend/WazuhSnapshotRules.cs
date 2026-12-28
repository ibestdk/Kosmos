namespace Kosmos;

// These rules are transport independent. The eventual intake transaction must
// resolve the credential and agent before reading a receipt or updating storage.
internal static class WazuhSnapshotRules
{
    internal const int MaxRequestBytes = 128 * 1024;
    internal const int MaxPages = 100;
    internal const int MaxPageFindings = 100;
    internal const int MaxFindings = 10_000;
    internal const int MaxStagedBytes = 8 * 1024 * 1024;

    internal readonly record struct Stream(long Generation, long FinalizedSequence, DateTimeOffset? LastCompleteAt);
    internal readonly record struct Snapshot(Guid Id, long Generation, long Sequence, DateTimeOffset ObservedAt,
        string Fingerprint, bool CoverageConfirmed);
    internal readonly record struct Receipt(Snapshot Snapshot, Decision Outcome);
    internal enum Decision { NotFound, Invalid, Conflict, Replay, RecordHealth, Replace }

    internal static Decision Evaluate(bool authorizedAgent, Stream stream, Snapshot snapshot, Receipt? receipt,
        bool complete, DateTimeOffset now)
    {
        if (!authorizedAgent) return Decision.NotFound;
        if (snapshot.Id == Guid.Empty || snapshot.Generation < 1 || snapshot.Sequence < 1 ||
            string.IsNullOrWhiteSpace(snapshot.Fingerprint) || snapshot.ObservedAt == default)
            return Decision.Invalid;
        if (snapshot.Generation != stream.Generation) return Decision.Conflict;
        if (receipt is { } finalized)
        {
            var identical = finalized.Snapshot == snapshot &&
                finalized.Outcome == (complete ? Decision.Replace : Decision.RecordHealth);
            return identical ? Decision.Replay : Decision.Conflict;
        }
        if (snapshot.ObservedAt > now.AddMinutes(5)) return Decision.Invalid;
        if (snapshot.Sequence <= stream.FinalizedSequence || snapshot.ObservedAt < stream.LastCompleteAt)
            return Decision.Conflict;
        if (complete && !snapshot.CoverageConfirmed) return Decision.Invalid;
        return complete ? Decision.Replace : Decision.RecordHealth;
    }

    internal static bool WithinSizeLimits(int requestBytes, int pages, int maxFindingsInPage, int findings, int stagedBytes) =>
        requestBytes is >= 0 and <= MaxRequestBytes &&
        pages is >= 0 and <= MaxPages &&
        maxFindingsInPage is >= 0 and <= MaxPageFindings &&
        findings is >= 0 and <= MaxFindings &&
        stagedBytes is >= 0 and <= MaxStagedBytes;
}
