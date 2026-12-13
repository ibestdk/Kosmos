using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class NetworkRule
{
    public Guid Id { get; set; }
    public string Name { get; set; } = "";
    public string Kind { get; set; } = "";
    public bool Enabled { get; set; }
    public int WindowMinutes { get; set; }
    public int CooldownMinutes { get; set; }
    public decimal Threshold { get; set; }
    public int MinRequests { get; set; }
    public int Severity { get; set; }
    public string? Firewall { get; set; }
    public string? Target { get; set; }
    public DateTimeOffset? EvaluatedThrough { get; set; }
}

internal static class NetworkRules
{
    internal const string Prefix = "network-rule:";
    private const int MaxRules = 20;
    private const int PerWindow = 10;
    private const int PreviewLimit = 5000;

    private sealed record Input(string Name, string Kind, bool Enabled, int WindowMinutes, int CooldownMinutes,
        decimal Threshold, int MinRequests, int Severity, string? Firewall, string? Target);
    private sealed record PreviewInput(Input Rule, int? Hours);
    private sealed record Signal(DateTimeOffset Bucket, string Firewall, string Group, string? Detail, long Hits, long Total);
    private sealed record Evidence(string Message, string Path);

    public static void Map(RouteGroupBuilder api)
    {
        var admin = api.MapGroup("/operations/network-rules").RequireAuthorization("Admin");
        admin.MapGet("", async (Store db, CancellationToken ct) => await db.NetworkRules.AsNoTracking()
            .OrderBy(x => x.Name).ThenBy(x => x.Id).ToListAsync(ct));
        admin.MapPost("", (Input input, Store db, HttpContext c, CancellationToken ct) => Save(null, input, db, c, ct));
        admin.MapPut("/{id:guid}", (Guid id, Input input, Store db, HttpContext c, CancellationToken ct) => Save(id, input, db, c, ct));
        admin.MapDelete("/{id:guid}", Delete);
        admin.MapPost("/preview", Preview);
    }

    private static string? Clean(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static bool Valid(Input? input) => input is not null &&
        Ingestion.Required(input.Name, 100) && !input.Name.Any(char.IsControl) &&
        input.Kind is "proxy-5xx" or "suricata-repeat" or "firewall-blocks" or "firewall-ports" &&
        input.WindowMinutes is 1 or 5 or 10 or 15 or 30 or 60 &&
        input.CooldownMinutes is >= 0 and <= 1440 && input.Severity is >= 1 and <= 4 &&
        input.Firewall?.Length is not > 200 && (input.Target?.Length ?? 0) <= (input.Kind == "suricata-repeat" ? 256 : 128) &&
        input.Firewall?.Any(char.IsControl) is not true && input.Target?.Any(char.IsControl) is not true &&
        (input.Kind == "proxy-5xx"
            ? input.Threshold is >= 0.01m and <= 100m && input.MinRequests is >= 1 and <= 1_000_000
            : decimal.IsInteger(input.Threshold) && input.Threshold >= 2 &&
                input.Threshold <= (input.Kind == "firewall-ports" ? 65535 : 1_000_000));

    private static IResult Invalid() => Results.BadRequest(new { error = "Check the rule name, thresholds, time window and filters." });

    private static async Task<IResult> Save(Guid? id, Input input, Store db, HttpContext c, CancellationToken ct)
    {
        if (!Valid(input)) return Invalid();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(Operations.MonitorLock, ct);
        var rule = id.HasValue ? await db.NetworkRules.FindAsync([id.Value], ct) : null;
        if (id.HasValue && rule is null) return Results.NotFound();
        if (rule is null)
        {
            if (await db.NetworkRules.CountAsync(ct) >= MaxRules)
                return Results.Conflict(new { error = $"You can configure up to {MaxRules} network rules." });
            rule = new NetworkRule { Id = Guid.NewGuid() };
            db.NetworkRules.Add(rule);
        }
        if (rule.Kind != input.Kind || rule.WindowMinutes != input.WindowMinutes || !rule.Enabled && input.Enabled)
            rule.EvaluatedThrough = null;
        rule.Name = SafeData.Text(input.Name.Trim())!;
        rule.Kind = input.Kind;
        rule.Enabled = input.Enabled;
        rule.WindowMinutes = input.WindowMinutes;
        rule.CooldownMinutes = input.CooldownMinutes;
        rule.Threshold = input.Threshold;
        rule.MinRequests = input.Kind == "proxy-5xx" ? input.MinRequests : 0;
        rule.Severity = input.Severity;
        rule.Firewall = Clean(input.Firewall);
        rule.Target = Clean(input.Target);
        Operations.Record(db, c, "NetworkRule", rule.Id, id.HasValue ? "Rule updated" : "Rule created",
            $"{rule.Kind}; enabled={rule.Enabled}; threshold={rule.Threshold}; window={rule.WindowMinutes}; cooldown={rule.CooldownMinutes}");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Ok(rule);
    }

    private static async Task<IResult> Delete(Guid id, Store db, HttpContext c, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(Operations.MonitorLock, ct);
        var rule = await db.NetworkRules.FindAsync([id], ct);
        if (rule is null) return Results.NotFound();
        db.NetworkRules.Remove(rule);
        Operations.Record(db, c, "NetworkRule", id, "Rule deleted", rule.Kind);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> Preview(PreviewInput input, Store db, CancellationToken ct)
    {
        if (!Valid(input.Rule) || input.Hours is < 1 or > 168) return Invalid();
        var rule = input.Rule;
        var end = Boundary(DateTimeOffset.UtcNow, rule.WindowMinutes);
        var start = end.AddMinutes(-Math.Max(1, (input.Hours ?? 24) * 60 / rule.WindowMinutes) * rule.WindowMinutes);
        var signals = await Scan(db, rule.Kind, rule.WindowMinutes, rule.Threshold, rule.MinRequests, Clean(rule.Firewall),
            Clean(rule.Target), start, end, PreviewLimit + 1, ct);
        var sent = new Dictionary<string, DateTimeOffset>(StringComparer.Ordinal);
        var matches = new List<(Signal Signal, Evidence Evidence)>();
        foreach (var signal in signals.Take(PreviewLimit))
        {
            var scope = Scope(signal);
            if (sent.TryGetValue(scope, out var last) && signal.Bucket < last.AddMinutes(rule.CooldownMinutes)) continue;
            sent[scope] = signal.Bucket;
            matches.Add((signal, Describe(rule.Kind, rule.WindowMinutes, signal)));
        }
        return Results.Ok(new
        {
            start, end, qualifying = Math.Min(signals.Count, PreviewLimit), notifications = matches.Count,
            suppressed = Math.Min(signals.Count, PreviewLimit) - matches.Count, truncated = signals.Count > PreviewLimit,
            items = matches.TakeLast(50).Reverse().Select(x => new { at = x.Signal.Bucket, x.Evidence.Message, x.Evidence.Path })
        });
    }

    public static async Task Queue(Store db, IConfiguration config, DateTimeOffset now, CancellationToken ct)
    {
        var rules = await db.NetworkRules.OrderBy(x => x.Id).ToListAsync(ct);
        await FirewallAlerts.Queue(db, config, now, rules.Exists(x => x.Kind == "firewall-blocks"),
            rules.Exists(x => x.Kind == "firewall-ports"), ct);
        foreach (var rule in rules.Where(x => x.Enabled))
        {
            var end = Boundary(now, rule.WindowMinutes);
            if (rule.EvaluatedThrough >= end) continue;
            var start = end.AddMinutes(-rule.WindowMinutes);
            var matches = await Scan(db, rule.Kind, rule.WindowMinutes, rule.Threshold, rule.MinRequests, rule.Firewall,
                rule.Target, start, end, PerWindow, ct);
            rule.EvaluatedThrough = end;
            if (matches.Count == 0) continue;
            var prefix = $"{Prefix}{rule.Id:N}:";
            var since = now.AddMinutes(-Math.Max(rule.CooldownMinutes, rule.WindowMinutes + 1));
            var existing = await db.OperationsNotices.Where(x => x.At >= since && x.Key.StartsWith(prefix))
                .Select(x => new { x.Key, x.At }).ToListAsync(ct);
            foreach (var match in matches)
            {
                var subject = prefix + Scope(match) + ":";
                var key = subject + match.Bucket.ToUnixTimeSeconds();
                if (existing.Any(x => x.Key == key || x.At > now.AddMinutes(-rule.CooldownMinutes) &&
                    x.Key.StartsWith(subject, StringComparison.Ordinal))) continue;
                var evidence = Describe(rule.Kind, rule.WindowMinutes, match);
                db.OperationsNotices.Add(new OperationsNotice { Key = key, At = now, Kind = rule.Name,
                    Message = evidence.Message, EvidencePath = evidence.Path, Severity = rule.Severity });
            }
        }
    }

    private static DateTimeOffset Boundary(DateTimeOffset now, int minutes)
    {
        var seconds = (now.AddSeconds(-15)).ToUnixTimeSeconds();
        var step = minutes * 60;
        return DateTimeOffset.FromUnixTimeSeconds(seconds / step * step);
    }

    private static string Scope(Signal signal) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
        System.Text.Json.JsonSerializer.Serialize(new[] { signal.Firewall, signal.Group, signal.Detail }))));

    private static Evidence Describe(string kind, int minutes, Signal signal)
    {
        var end = signal.Bucket.AddMinutes(minutes);
        var query = new Dictionary<string, string?>
        {
            ["view"] = "firewall", ["firewall"] = signal.Firewall,
            ["rangeFrom"] = signal.Bucket.ToString("O"), ["rangeUntil"] = end.ToString("O"),
            ["kind"] = kind == "proxy-5xx" ? "HAProxy" : kind == "suricata-repeat" ? "Suricata" : "Firewall",
        };
        string message;
        if (kind == "proxy-5xx")
        {
            query["backend"] = signal.Group;
            query["statusFamily"] = "5";
            var percentage = (100m * signal.Hits / signal.Total).ToString("0.##", CultureInfo.InvariantCulture);
            message = $"{signal.Group} returned {signal.Hits} HTTP 5xx responses out of {signal.Total} requests ({percentage}%).";
        }
        else if (kind == "suricata-repeat")
        {
            query["sourceIp"] = signal.Group;
            query["signature"] = signal.Detail;
            message = $"{signal.Hits} Suricata alerts from {signal.Group} for {signal.Detail}.";
        }
        else
        {
            query["interface"] = signal.Group;
            query["sourceIp"] = signal.Detail;
            query["action"] = "Blocked";
            query["direction"] = "in";
            message = signal.Detail is null ? $"{signal.Hits} inbound blocks on {signal.Group}." :
                $"{signal.Detail} was blocked on {signal.Hits} distinct destination ports on {signal.Group}.";
        }
        return new(SafeData.Text($"{message} {signal.Firewall} · {signal.Bucket:HH:mm}–{end:HH:mm} UTC.")!,
            "/" + QueryString.Create(query.Where(item => item.Value is not null)));
    }

    private static async Task<List<Signal>> Scan(Store db, string kind, int minutes, decimal threshold, int minRequests,
        string? firewall, string? target, DateTimeOffset start, DateTimeOffset end, int limit, CancellationToken ct)
    {
        var step = minutes * 60;
        var eventKind = kind == "proxy-5xx" ? "HAProxy" : kind == "suricata-repeat" ? "Suricata" : "Firewall";
        return await db.Database.SqlQuery<Signal>($"""
            WITH source AS (
                SELECT date_bin({step} * INTERVAL '1 second', "ReceivedAt", TIMESTAMPTZ 'epoch') AS "Bucket", "Firewall",
                    CASE WHEN {kind} = 'proxy-5xx' THEN "Backend"
                        WHEN {kind} = 'suricata-repeat' THEN "SourceIp" ELSE "Interface" END AS "Group",
                    CASE WHEN {kind} = 'suricata-repeat' THEN "Signature"
                        WHEN {kind} = 'firewall-ports' THEN "SourceIp" ELSE NULL END AS "Detail",
                    "DestinationPort", "HttpStatus"
                FROM "FirewallEvents"
                WHERE "Kind" = {eventKind} AND "ReceivedAt" >= {start} AND "ReceivedAt" < {end}
                    AND ({firewall}::text IS NULL OR "Firewall" = {firewall})
                    AND ({target}::text IS NULL OR
                        CASE WHEN {kind} = 'proxy-5xx' THEN "Backend" WHEN {kind} = 'suricata-repeat' THEN "Signature" ELSE "Interface" END = {target})
                    AND CASE WHEN {eventKind} = 'Firewall' THEN
                        "Action" = 'Blocked' AND "Direction" = 'in' AND NOT
                            ("SourceIp"::inet <<= 'fe80::/10'::inet OR "SourceIp"::inet <<= '169.254.0.0/16'::inet)
                        WHEN {eventKind} = 'HAProxy' THEN "HttpStatus" BETWEEN 100 AND 599
                        ELSE "Signature" IS NOT NULL END
            ), grouped AS (
                SELECT "Bucket", "Firewall", "Group", "Detail", COUNT(*) AS "Total",
                    CASE WHEN {kind} = 'proxy-5xx' THEN COUNT(*) FILTER (WHERE "HttpStatus" BETWEEN 500 AND 599)
                        WHEN {kind} = 'firewall-ports' THEN COUNT(DISTINCT "DestinationPort") ELSE COUNT(*) END AS "Hits"
                FROM source WHERE NULLIF("Group", '') IS NOT NULL
                GROUP BY "Bucket", "Firewall", "Group", "Detail"
            ), ranked AS (
                SELECT *, ROW_NUMBER() OVER (PARTITION BY "Bucket" ORDER BY "Hits" DESC, "Firewall", "Group", "Detail") AS rn
                FROM grouped
                WHERE CASE WHEN {kind} = 'proxy-5xx' THEN "Total" >= {minRequests} AND "Hits" * 100.0 >= {threshold} * "Total"
                    ELSE "Hits" >= {threshold} END
            )
            SELECT "Bucket", "Firewall", "Group", "Detail", "Hits", "Total"
            FROM ranked WHERE rn <= {PerWindow}
            ORDER BY "Bucket", rn LIMIT {limit}
            """).ToListAsync(ct);
    }
}
