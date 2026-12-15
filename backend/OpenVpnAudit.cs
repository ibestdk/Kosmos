using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace Kosmos;

public sealed class OpenVpnAudit(IConfiguration config, IHttpClientFactory clients, ILogger<OpenVpnAudit> log)
{
    internal async Task Enrich(Activity entry, IPAddress? address, GeoIp geo)
    {
        if (entry.Action != "Login" || entry.Outcome != "Success" || address is null) return;
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        if (!IPNetwork.TryParse(config["OPNSENSE_OPENVPN_AUDIT_CIDR"], out var pool) || !pool.Contains(address))
            return;

        var (state, data) = await ReadSessions();
        if (data is null)
        {
            log.LogDebug("OpenVPN attribution unavailable ({State})", state);
            return;
        }

        using var payload = data;
        var match = Match(payload.RootElement, address, entry.At);
        if (match is null) return;

        entry.VpnType = "OpenVPN";
        entry.VpnUsername = AuthAudit.Limit(Field(match.Value, "username"), 128);
        if (entry.VpnUsername == "UNDEF") entry.VpnUsername = null;
        entry.VpnCommonName = AuthAudit.Limit(Field(match.Value, "common_name"), 128);
        entry.VpnInstance = AuthAudit.Limit(Field(match.Value, "description"), 128);
        if (ReadPeer(Field(match.Value, "real_address")) is { } peerAddress)
        {
            entry.VpnPeerIp = peerAddress.ToString();
            geo.Populate(entry, peerAddress);
        }
    }

    internal async Task<object> Status()
    {
        var (state, payload) = await ReadSessions();
        using (payload)
        {
            var sessions = payload is null ? 0 : payload.RootElement.GetProperty("rows").EnumerateArray().Count(IsClient);
            var usableSessions = payload is null ? 0 : payload.RootElement.GetProperty("rows").EnumerateArray()
                .Count(row => IsClient(row) && Started(row) > 0);
            return new { state, sessions, usableSessions, checkedAt = DateTimeOffset.UtcNow };
        }
    }

    private async Task<(string State, JsonDocument? Data)> ReadSessions()
    {
        var url = config["OPNSENSE_OPENVPN_AUDIT_URL"];
        var key = config["OPNSENSE_OPENVPN_AUDIT_KEY"];
        var secret = config["OPNSENSE_OPENVPN_AUDIT_SECRET"];
        if (new[] { url, key, secret, config["OPNSENSE_OPENVPN_AUDIT_CIDR"] }.All(string.IsNullOrWhiteSpace))
            return ("Not configured", null);
        if (!Uri.TryCreate(url, UriKind.Absolute, out var origin) || (origin.Scheme != Uri.UriSchemeHttps && origin.Scheme != Uri.UriSchemeHttp) ||
            origin.UserInfo.Length != 0 || string.IsNullOrWhiteSpace(key) || string.IsNullOrWhiteSpace(secret) ||
            !IPNetwork.TryParse(config["OPNSENSE_OPENVPN_AUDIT_CIDR"], out _))
            return ("Invalid configuration", null);

        using var client = clients.CreateClient("OpenVpnAudit");
        using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(origin, "/api/openvpn/service/search_sessions"));
        request.Headers.Authorization = new AuthenticationHeaderValue("Basic",
            Convert.ToBase64String(Encoding.UTF8.GetBytes(key + ":" + secret)));
        try
        {
            using var response = await client.SendAsync(request);
            if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
                return ("Access denied", null);
            if ((int)response.StatusCode is >= 300 and < 400) return ("Redirected by OPNsense", null);
            if (!response.IsSuccessStatusCode) return ("HTTP " + (int)response.StatusCode, null);
            var payload = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync());
            if (ReadRows(payload.RootElement, out _)) return ("Connected", payload);
            payload.Dispose();
            return ("Incomplete session response", null);
        }
        catch (JsonException) { return ("Invalid JSON response", null); }
        catch (OperationCanceledException) { return ("Request timed out", null); }
        catch (HttpRequestException error) when (error.HttpRequestError == HttpRequestError.SecureConnectionError)
        { return ("TLS verification failed", null); }
        catch (HttpRequestException) { return ("Unreachable", null); }
    }

    internal static IPAddress? ReadPeer(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var separator = value.IndexOf(':');
        if (separator > 0 && value[..separator] is "udp" or "udp4" or "udp6" or "tcp" or "tcp4" or "tcp6")
            value = value[(separator + 1)..];
        if (!IPEndPoint.TryParse(value, out var peer)) return null;
        return peer.Address.IsIPv4MappedToIPv6 ? peer.Address.MapToIPv4() : peer.Address;
    }

    private static bool ReadRows(JsonElement root, out JsonElement rows)
    {
        rows = default;
        return root.ValueKind == JsonValueKind.Object &&
            root.TryGetProperty("rows", out rows) && rows.ValueKind == JsonValueKind.Array &&
            root.TryGetProperty("total", out var total) && total.ValueKind == JsonValueKind.Number &&
            total.TryGetInt32(out var count) && count == rows.GetArrayLength();
    }

    private static bool IsClient(JsonElement row) => row.ValueKind == JsonValueKind.Object &&
        row.TryGetProperty("is_client", out var flag) && flag.ValueKind == JsonValueKind.True;

    private static long Started(JsonElement row)
    {
        foreach (var name in new[] { "connected_since__time_t_", "connected_since_time_t", "connected_since_time_t_" })
        {
            if (!row.TryGetProperty(name, out var value)) continue;
            if (value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out var numeric)) return numeric;
            if (long.TryParse(Field(row, name), NumberStyles.None, CultureInfo.InvariantCulture, out var epoch)) return epoch;
        }
        return 0;
    }

    internal static JsonElement? Match(JsonElement root, IPAddress address, DateTimeOffset login)
    {
        if (!ReadRows(root, out var rows)) return null;

        JsonElement? match = null;
        foreach (var row in rows.EnumerateArray())
        {
            if (!IsClient(row)) continue;
            if (!MatchesAddress(row, "virtual_address", address) &&
                !MatchesAddress(row, "virtual_ipv6_address", address) &&
                !MatchesAddress(row, "virtual_address_ipv6", address)) continue;

            var started = Started(row);
            if (match is not null || started <= 0 || started > login.ToUnixTimeSeconds()) return null;
            match = row;
        }
        return match;
    }

    private static bool MatchesAddress(JsonElement row, string name, IPAddress address) =>
        IPAddress.TryParse(Field(row, name), out var candidate) && candidate.Equals(address);

    private static string? Field(JsonElement row, string name) =>
        row.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
