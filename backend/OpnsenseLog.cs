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

    [GeneratedRegex(@"^<[0-9]{1,3}>[A-Za-z]{3} +[0-9]{1,2} [0-9]{2}:[0-9]{2}:[0-9]{2} \S+ (?<app>filterlog|suricata|haproxy|audit|dpinger|gateways|kernel|openvpn|unbound|resolver|configd(?:\.py)?)(?:\[[0-9]+\])?: *(?<body>.*)$",
        RegexOptions.NonBacktracking)]
    private static partial Regex Legacy();

    [GeneratedRegex(@"^(?<peer>\S+) +\[[^\]]+\] +(?<frontend>\S+) +(?<backend>[^/ ]+)/(?<server>\S+) +(?:-?[0-9]+/){4}(?<duration>\+?-?[0-9]+) +(?<status>[1-5][0-9]{2}) +[+]?[0-9]+(?: |$)",
        RegexOptions.NonBacktracking)]
    private static partial Regex HttpLog();

    [GeneratedRegex(@"^(?<peer>\S+) +\[[^\]]+\] +(?<frontend>\S+) +(?<backend>[^/ ]+)/(?<server>\S+) +-?[0-9]+/-?[0-9]+/(?<duration>\+?-?[0-9]+) +[+]?[0-9]+ +(?<term>[A-Za-z-]{2}) +[0-9]+/[0-9]+/[0-9]+/[0-9]+/\+?[0-9]+(?: |$)",
        RegexOptions.NonBacktracking)]
    private static partial Regex TcpProxyLog();

    [GeneratedRegex(@"(?<ip>(?:\d{1,3}\.){3}\d{1,3}|(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4})",
        RegexOptions.NonBacktracking)]
    private static partial Regex AnyIp();

    [GeneratedRegex(@"^(?<gw>\S+)\s+(?<target>(?:\d{1,3}\.){3}\d{1,3}|[0-9a-fA-F:]+):\s*(?<msg>.*)$",
        RegexOptions.NonBacktracking)]
    private static partial Regex DpingerLine();

    [GeneratedRegex(@"(?:info|notice|warning|error):\s+(?<ip>(?:\d{1,3}\.){3}\d{1,3}|[0-9a-fA-F:]+)\s+(?<domain>[A-Za-z0-9._-]+)\.?\s+(?<qtype>[A-Z0-9]+)\s+IN(?:\s+(?<rcode>[A-Z]+))?",
        RegexOptions.NonBacktracking)]
    private static partial Regex UnboundQueryLine();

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
        var app = match.Groups["app"].Value.Trim().ToLowerInvariant();
        var result = app switch
        {
            "filterlog" => FilterLog(body),
            "suricata" => Eve(body),
            "haproxy" => Proxy(body),
            "audit" => AuditLog(body),
            "dpinger" or "gateways" => GatewayLog(body),
            "kernel" => KernelLog(body),
            "openvpn" => OpenVpnLog(body),
            "unbound" or "resolver" => DnsLog(body),
            "configd.py" or "configd" => ConfigdLog(body),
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
        if (match.Success)
        {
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

        // HAProxy TCP / SNI passthrough log format (e.g. TLS passthrough to Traefik/K3s)
        var tcp = TcpProxyLog().Match(body);
        if (!tcp.Success) return null;
        var tcpPeer = tcp.Groups["peer"].Value;
        var tcpDelim = tcpPeer.LastIndexOf(':');
        if (tcpDelim < 1 || !ushort.TryParse(tcpPeer.AsSpan(tcpDelim + 1), NumberStyles.None, CultureInfo.InvariantCulture, out _) ||
            Address(tcpPeer[..tcpDelim].Trim('[', ']')) is not { } tcpSource) return null;
        var term = tcp.Groups["term"].Value;
        var isTcpErr = term.Length == 2 && (term[0] is 'S' or 'P' or 'L' or 'R');
        return new FirewallEvent
        {
            Kind = "HAProxy",
            Action = isTcpErr ? "Blocked" : "Passed",
            Protocol = "TCP",
            SourceIp = tcpSource,
            Frontend = Clean(tcp.Groups["frontend"].Value, 128),
            Backend = Clean(tcp.Groups["backend"].Value, 128),
            BackendServer = Clean(tcp.Groups["server"].Value, 128),
            HttpStatus = isTcpErr ? 502 : 200,
            DurationMs = int.TryParse(tcp.Groups["duration"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var tcpDur)
                ? tcpDur : null,
            Rule = Clean(term, 16)
        };
    }

    private static FirewallEvent? AuditLog(string body)
    {
        if (string.IsNullOrWhiteSpace(body)) return null;
        var lower = body.ToLowerInvariant();
        var action = lower.Contains("authentication error") || lower.Contains("failed") || lower.Contains("denied") || lower.Contains("invalid")
            ? "AuthFail"
            : lower.Contains("logged in") || lower.Contains("login") || lower.Contains("successful")
                ? "Login"
                : "ConfigChange";
        var ip = ExtractFirstIp(body);
        return new FirewallEvent
        {
            Kind = "Audit",
            Action = action,
            SourceIp = ip ?? "",
            Protocol = "AUDIT",
            Signature = Clean(body, 256),
        };
    }

    private static FirewallEvent? GatewayLog(string body)
    {
        if (string.IsNullOrWhiteSpace(body)) return null;
        var lower = body.ToLowerInvariant();
        var action = lower.Contains("down") || lower.Contains("send_interval") && lower.Contains("loss")
            ? "GatewayDown"
            : lower.Contains("alarm") || lower.Contains("latency") || lower.Contains("loss")
                ? "GatewayAlarm"
                : lower.Contains("clear") || lower.Contains("online")
                    ? "GatewayUp"
                    : "GatewayAlarm";
        var m = DpingerLine().Match(body);
        var gwName = m.Success ? Clean(m.Groups["gw"].Value, 64) : "WAN";
        var targetIp = m.Success ? Address(m.Groups["target"].Value) : ExtractFirstIp(body);
        return new FirewallEvent
        {
            Kind = "Gateway",
            Action = action,
            Interface = gwName,
            DestinationIp = targetIp ?? "",
            Protocol = "ICMP",
            Signature = Clean(body, 256),
        };
    }

    private static FirewallEvent? KernelLog(string body)
    {
        if (string.IsNullOrWhiteSpace(body)) return null;
        var lower = body.ToLowerInvariant();
        if (lower.Contains("carp:"))
        {
            var action = lower.Contains("master") ? "CarpMaster"
                : lower.Contains("backup") || lower.Contains("demoted") ? "CarpBackup"
                : "CarpEvent";
            return new FirewallEvent
            {
                Kind = "Kernel",
                Action = action,
                Protocol = "CARP",
                Signature = Clean(body, 256),
            };
        }
        if (lower.Contains("link state changed to down") || lower.Contains("link state changed to up"))
        {
            var iface = body.Split(':', 2)[0].Trim();
            return new FirewallEvent
            {
                Kind = "Kernel",
                Action = lower.Contains("down") ? "LinkDown" : "LinkUp",
                Interface = Clean(iface, 64),
                Protocol = "LINK",
                Signature = Clean(body, 256),
            };
        }
        return null; // Ignore noisy unrelated kernel lines
    }

    private static FirewallEvent? OpenVpnLog(string body)
    {
        if (string.IsNullOrWhiteSpace(body)) return null;
        var lower = body.ToLowerInvariant();
        string? action = null;
        if (lower.Contains("auth_failed") || lower.Contains("tls error") || lower.Contains("verify error") || lower.Contains("authentication failed"))
            action = "VpnAuthFail";
        else if (lower.Contains("peer connection initiated") || lower.Contains("multi_sva: pool returned") || lower.Contains("client-connect") || lower.Contains("initialization sequence completed"))
            action = "VpnConnect";
        else if (lower.Contains("client-disconnect") || lower.Contains("inactivity timeout") || lower.Contains("connection reset") || lower.Contains("sigterm") || lower.Contains("soft,ping-restart"))
            action = "VpnDisconnect";
        if (action is null) return null;

        return new FirewallEvent
        {
            Kind = "OpenVPN",
            Action = action,
            SourceIp = ExtractFirstIp(body) ?? "",
            Protocol = "OPENVPN",
            Signature = Clean(body, 256),
        };
    }

    private static FirewallEvent? DnsLog(string body)
    {
        if (string.IsNullOrWhiteSpace(body)) return null;
        var m = UnboundQueryLine().Match(body);
        if (m.Success)
        {
            var rcode = m.Groups["rcode"].Value.ToUpperInvariant();
            var action = rcode is "NXDOMAIN" or "REFUSED" ? "DnsBlocked"
                : rcode is "SERVFAIL" ? "DnsError"
                : "DnsQuery";
            return new FirewallEvent
            {
                Kind = "Dns",
                Action = action,
                SourceIp = Address(m.Groups["ip"].Value) ?? "",
                Protocol = Clean(m.Groups["qtype"].Value, 16),
                Rule = Clean(rcode, 32),
                Signature = Clean(m.Groups["domain"].Value.TrimEnd('.'), 256),
            };
        }
        var lower = body.ToLowerInvariant();
        if (lower.Contains("block") || lower.Contains("refused") || lower.Contains("servfail") || lower.Contains("error:"))
        {
            return new FirewallEvent
            {
                Kind = "Dns",
                Action = lower.Contains("block") || lower.Contains("refused") ? "DnsBlocked" : "DnsError",
                SourceIp = ExtractFirstIp(body) ?? "",
                Protocol = "DNS",
                Signature = Clean(body, 256),
            };
        }
        return null;
    }

    private static FirewallEvent? ConfigdLog(string body)
    {
        if (string.IsNullOrWhiteSpace(body)) return null;
        var lower = body.ToLowerInvariant();
        if (!lower.Contains("error") && !lower.Contains("exception") && !lower.Contains("sync") && !lower.Contains("reload") && !lower.Contains("haproxy") && !lower.Contains("filter"))
            return null;
        return new FirewallEvent
        {
            Kind = "Configd",
            Action = lower.Contains("error") || lower.Contains("exception") ? "ConfigError" : "ConfigReload",
            Protocol = "CONFIGD",
            Signature = Clean(body, 256),
        };
    }

    private static string? ExtractFirstIp(string text)
    {
        foreach (Match m in AnyIp().Matches(text))
        {
            if (Address(m.Groups["ip"].Value) is { } valid) return valid;
        }
        return null;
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
