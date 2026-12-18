using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Kosmos;

internal static partial class OpnsenseLog
{
    [GeneratedRegex(@"^<[0-9]{1,3}>1 (?<time>\S+) \S+ (?<app>\S+) \S+ \S+ (?:-|(?:\[(?:\\.|[^\]\\])*\])+) (?<body>.*)$",
        RegexOptions.NonBacktracking)]
    private static partial Regex Modern();

    [GeneratedRegex(@"^<[0-9]{1,3}>[A-Za-z]{3} +[0-9]{1,2} [0-9]{2}:[0-9]{2}:[0-9]{2} \S+ (?<app>filterlog|suricata|haproxy)(?:\[[0-9]+\])?: *(?<body>.*)$",
        RegexOptions.NonBacktracking)]
    private static partial Regex Legacy();

    [GeneratedRegex(@"^(?<peer>\S+) +\[[^\]]+\] +(?<frontend>\S+) +(?<backend>[^/ ]+)/(?<server>\S+) +(?:-?[0-9]+/){4}(?<duration>\+?-?[0-9]+) +(?<status>[1-5][0-9]{2}) +[+]?[0-9]+(?: |$)",
        RegexOptions.NonBacktracking)]
    private static partial Regex HttpLog();

    [GeneratedRegex(@"(?:^| )kosmos_request_id=(?<id>[A-Za-z0-9_.:-]{1,128})$",
        RegexOptions.NonBacktracking)]
    private static partial Regex ProxyRequestId();

    public static FirewallEvent? Parse(string frame, string firewall, DateTimeOffset receivedAt)
    {
        var match = Modern().Match(frame);
        if (!match.Success) match = Legacy().Match(frame);
        if (!match.Success) return null;
        var time = Timestamp(match.Groups["time"].Value);
        var body = match.Groups["body"].Value.TrimStart('\uFEFF', ' ');
        var result = match.Groups["app"].Value switch
        {
            "filterlog" => FilterLog(body),
            "suricata" => Eve(body),
            "haproxy" => Proxy(body),
            _ => null
        };
        if (result is null) return null;
        result.Firewall = firewall;
        result.ReceivedAt = receivedAt;
        result.OccurredAt ??= time;
        return result;
    }

    private static FirewallEvent? Proxy(string body)
    {
        var match = HttpLog().Match(body);
        if (!match.Success) return null;
        var peer = match.Groups["peer"].Value;
        var delimiter = peer.LastIndexOf(':');
        if (delimiter < 1 || !ushort.TryParse(peer.AsSpan(delimiter + 1), NumberStyles.None, CultureInfo.InvariantCulture, out _) ||
            Address(peer[..delimiter].Trim('[', ']')) is not { } source) return null;
        return new FirewallEvent
        {
            Kind = "HAProxy",
            RequestId = ProxyRequestId().Match(body) is { Success: true } id ? id.Groups["id"].Value : null,
            Protocol = "HTTP",
            SourceIp = source,
            Frontend = Clean(match.Groups["frontend"].Value, 128),
            Backend = Clean(match.Groups["backend"].Value, 128),
            BackendServer = Clean(match.Groups["server"].Value, 128),
            HttpStatus = int.Parse(match.Groups["status"].Value, CultureInfo.InvariantCulture),
            DurationMs = int.TryParse(match.Groups["duration"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var duration)
                ? duration : null
        };
    }

    private static FirewallEvent? FilterLog(string body)
    {
        var fields = body.Split(',');
        if (fields.Length < 17 || fields[6] is not ("block" or "pass") || fields[7] is not ("in" or "out"))
            return null;

        var (protocol, source, family) = fields[8] switch
        {
            "4" => (16, 18, AddressFamily.InterNetwork),
            "6" => (12, 15, AddressFamily.InterNetworkV6),
            _ => (0, 0, AddressFamily.Unspecified)
        };
        if (source == 0 || fields.Length <= source + 1 ||
            Address(fields[source], family) is not { } src || Address(fields[source + 1], family) is not { } dst)
            return null;

        var transport = Clean(fields[protocol], 16).ToUpperInvariant();
        return new FirewallEvent
        {
            Kind = "Firewall",
            Action = fields[6] == "block" ? "Blocked" : "Passed",
            SourceIp = src,
            DestinationIp = dst,
            DestinationPort = (transport is "TCP" or "UDP") && fields.Length > source + 3 &&
                ushort.TryParse(fields[source + 3], NumberStyles.None, CultureInfo.InvariantCulture, out var port) ? port : null,
            Interface = Clean(fields[4], 64),
            Direction = fields[7],
            Protocol = transport,
            Rule = Clean(fields[3] is "" or "0" ? fields[0] : fields[3], 128)
        };
    }

    private static FirewallEvent? Eve(string body)
    {
        try
        {
            using var json = JsonDocument.Parse(body, new JsonDocumentOptions { MaxDepth = 32 });
            var root = json.RootElement;
            if (String(root, "event_type") != "alert" ||
                !root.TryGetProperty("alert", out var alert) || alert.ValueKind != JsonValueKind.Object ||
                Address(String(root, "src_ip")) is not { } src || Address(String(root, "dest_ip")) is not { } dst ||
                !alert.TryGetProperty("signature_id", out var signature) ||
                signature.ValueKind != JsonValueKind.Number || !signature.TryGetUInt32(out var sid))
                return null;
            return new FirewallEvent
            {
                Kind = "Suricata",
                Action = String(alert, "action") == "blocked" ? "Dropped" : "Detected",
                SourceIp = src,
                DestinationIp = dst,
                DestinationPort = root.TryGetProperty("dest_port", out var port) && port.ValueKind == JsonValueKind.Number &&
                    port.TryGetUInt16(out var number) ? number : null,
                Interface = Clean(String(root, "in_iface"), 64),
                Protocol = Clean(String(root, "proto"), 16),
                Rule = sid.ToString(CultureInfo.InvariantCulture),
                Signature = Clean(String(alert, "signature"), 256),
                OccurredAt = Timestamp(String(root, "timestamp"))
            };
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException) { return null; }
    }

    private static string? String(JsonElement element, string name) =>
        element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var value) &&
        value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static string? Address(string? value, AddressFamily? family = null) =>
        IPAddress.TryParse(value, out var address) && (family is null || address.AddressFamily == family) &&
        value?.Contains('%') == false ? address.ToString() : null;

    private static DateTimeOffset? Timestamp(string? value) =>
        DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var time)
            ? time.ToUniversalTime() : null;

    private static string Clean(string? value, int max) =>
        new((value ?? "").Where(c => !char.IsControl(c)).Take(max).ToArray());
}
