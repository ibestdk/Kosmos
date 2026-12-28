using System.Globalization;
using System.Text.Json;

namespace Kosmos;

internal static class WazuhInventoryProjection
{
    internal sealed record Finding(string ProviderDocumentId, string Enumeration, string VulnerabilityId,
        string Package, string Version, string? Architecture, string? PackageType, string? Severity,
        double? BaseScore, bool? UnderEvaluation, DateTimeOffset? DetectedAt);

    internal enum Result { Valid, Invalid, ScopeMismatch }

    internal static Result NormalizePage(ReadOnlyMemory<byte> input, string agentId, string cluster, out Finding[] findings)
    {
        findings = [];
        if (string.IsNullOrWhiteSpace(agentId) || string.IsNullOrWhiteSpace(cluster)) return Result.ScopeMismatch;
        if (input.Length is 0 or > 128 * 1024) return Result.Invalid;
        try
        {
            using var document = JsonDocument.Parse(input, new JsonDocumentOptions { MaxDepth = 16 });
            var hits = document.RootElement;
            if (hits.ValueKind != JsonValueKind.Array || hits.GetArrayLength() > 100) return Result.Invalid;
            var normalized = new List<Finding>(hits.GetArrayLength());
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var hit in hits.EnumerateArray())
            {
                var source = Member(hit, "_source");
                var agent = Text(Member(source, "agent"), "id", 64);
                var clusterName = Text(Member(Member(source, "wazuh"), "cluster"), "name", 200);
                if (agent != agentId || clusterName != cluster) return Result.ScopeMismatch;

                var package = Member(source, "package");
                var vulnerability = Member(source, "vulnerability");
                var id = Text(hit, "_id", 256);
                var enumeration = Text(vulnerability, "enumeration", 32);
                var identifier = Text(vulnerability, "id", 128);
                var name = Text(package, "name", 255);
                var version = Text(package, "version", 255);
                if (id is null || !ids.Add(id) || enumeration is null || identifier is null || name is null || version is null)
                    return Result.Invalid;

                var rawScore = Member(Member(vulnerability, "score"), "base");
                var score = rawScore.ValueKind == JsonValueKind.Number && rawScore.TryGetDouble(out var parsed) &&
                    parsed is >= 0 and <= 10 ? (double?)parsed : null;
                var severity = Text(vulnerability, "severity", 32)?.ToUpperInvariant() switch
                {
                    "CRITICAL" => "Critical", "HIGH" => "High", "MEDIUM" or "MODERATE" => "Medium", "LOW" => "Low",
                    _ => null,
                };
                var underEvaluation = Member(vulnerability, "under_evaluation").ValueKind switch
                {
                    JsonValueKind.True => (bool?)true, JsonValueKind.False => false, _ => null,
                };
                var timestamp = Text(vulnerability, "detected_at", 64);
                var hasZone = timestamp is { Length: >= 20 } &&
                    (timestamp.EndsWith('Z') || (timestamp[^6] is '+' or '-' && timestamp[^3] == ':'));
                var detectedAt = hasZone && DateTimeOffset.TryParse(timestamp,
                    CultureInfo.InvariantCulture, DateTimeStyles.None, out var detected) ? (DateTimeOffset?)detected.ToUniversalTime() : null;
                normalized.Add(new(id, enumeration, identifier, name, version, Text(package, "architecture", 64),
                    Text(package, "type", 64), severity, score, underEvaluation, detectedAt));
            }
            findings = normalized.ToArray();
            return Result.Valid;
        }
        catch (JsonException)
        {
            return Result.Invalid;
        }
    }

    private static JsonElement Member(JsonElement value, string name) =>
        value.ValueKind == JsonValueKind.Object && value.TryGetProperty(name, out var member) ? member : default;

    private static string? Text(JsonElement value, string name, int maxLength)
    {
        var member = Member(value, name);
        if (member.ValueKind != JsonValueKind.String) return null;
        var text = member.GetString();
        return text is { Length: > 0 } && text.Length <= maxLength && !string.IsNullOrWhiteSpace(text) &&
            !text.Any(char.IsControl) ? text : null;
    }
}
