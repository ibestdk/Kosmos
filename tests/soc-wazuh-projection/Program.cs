using System.Text;
using System.Text.Json;
using static Kosmos.WazuhInventoryProjection;

using var fixture = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "inventory.json")));
var hit = fixture.RootElement.GetProperty("coverageExamples")[0].GetProperty("hits")[0].GetRawText();
Finding[] Normalize(string json, Result expected, string agent = "012", string cluster = "fixture-cluster-hq")
{
    var result = NormalizePage(Encoding.UTF8.GetBytes(json), agent, cluster, out var rows);
    if (result != expected || result != Result.Valid && rows.Length != 0)
        throw new InvalidOperationException($"Expected {expected}, returned {result} with {rows.Length} rows.");
    return rows;
}

var item = Normalize($"[{hit}]", Result.Valid).Single();
if (item is not { VulnerabilityId: "CVE-2099-900001", Package: "example-package", Severity: "High",
    BaseScore: 7.5, UnderEvaluation: false, DetectedAt: not null } ||
    JsonSerializer.Serialize(item).Contains("fixture-agent", StringComparison.Ordinal))
    throw new InvalidOperationException("The provider evidence was not reduced to the allowed fields.");
var unknown = Normalize($"[{hit.Replace("7.5", "70").Replace("\"High\"", "\"unrecognized\"")}]", Result.Valid).Single();
if (unknown.BaseScore is not null || unknown.Severity is not null)
    throw new InvalidOperationException("Invalid scores and labels must stay unknown.");
Normalize($"[{hit}]", Result.ScopeMismatch, cluster: "other");
Normalize($"[{hit}]", Result.ScopeMismatch, agent: "093");
Normalize("[]", Result.ScopeMismatch, agent: "");
Normalize($"[{hit},{hit}]", Result.Invalid);
Normalize("[]", Result.Valid);
Normalize("[", Result.Invalid);
Normalize(new string(' ', 128 * 1024 + 1), Result.Invalid);
Console.WriteLine("PASS 9 Wazuh projection, scope and bounds cases");
