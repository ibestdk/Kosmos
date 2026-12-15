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

        if (!Uri.TryCreate(config["OPNSENSE_OPENVPN_AUDIT_URL"], UriKind.Absolute, out var origin) ||
            origin.Scheme != Uri.UriSchemeHttps || origin.UserInfo.Length != 0 ||
            string.IsNullOrWhiteSpace(config["OPNSENSE_OPENVPN_AUDIT_KEY"]) ||
            string.IsNullOrWhiteSpace(config["OPNSENSE_OPENVPN_AUDIT_SECRET"]))
            return;

        using var client = clients.CreateClient("OpenVpnAudit");
        using var request = new HttpRequestMessage(HttpMethod.Get,
            new Uri(origin, "/api/openvpn/service/search_sessions"));
        var credentials = config["OPNSENSE_OPENVPN_AUDIT_KEY"] + ":" + config["OPNSENSE_OPENVPN_AUDIT_SECRET"];
        request.Headers.Authorization = new AuthenticationHeaderValue("Basic",
            Convert.ToBase64String(Encoding.UTF8.GetBytes(credentials)));
        try
        {
            using var response = await client.SendAsync(request);
            response.EnsureSuccessStatusCode();
            using var payload = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync());
            var match = Match(payload.RootElement, address, entry.At);
            if (match is null) return;

            entry.VpnUsername = AuthAudit.Limit(Field(match.Value, "username"), 128);
            if (entry.VpnUsername == "UNDEF") entry.VpnUsername = null;
            entry.VpnCommonName = AuthAudit.Limit(Field(match.Value, "common_name"), 128);
            entry.VpnInstance = AuthAudit.Limit(Field(match.Value, "description"), 128);
            if (IPEndPoint.TryParse(Field(match.Value, "real_address"), out var peer))
            {
                var peerAddress = peer.Address.IsIPv4MappedToIPv6 ? peer.Address.MapToIPv4() : peer.Address;
                entry.VpnPeerIp = peerAddress.ToString();
                geo.Populate(entry, peerAddress);
            }
        }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException or JsonException)
        {
            log.LogWarning("OpenVPN audit lookup unavailable ({ErrorType})", error.GetType().Name);
        }
    }

    internal static JsonElement? Match(JsonElement root, IPAddress address, DateTimeOffset login)
    {
        if (root.ValueKind != JsonValueKind.Object ||
            !root.TryGetProperty("rows", out var rows) || rows.ValueKind != JsonValueKind.Array ||
            !root.TryGetProperty("total", out var total) || total.ValueKind != JsonValueKind.Number ||
            !total.TryGetInt32(out var count) || count != rows.GetArrayLength()) return null;

        JsonElement? match = null;
        foreach (var row in rows.EnumerateArray())
        {
            if (row.ValueKind != JsonValueKind.Object || !row.TryGetProperty("is_client", out var flag) ||
                flag.ValueKind != JsonValueKind.True) continue;
            if (!MatchesAddress(row, "virtual_address", address) &&
                !MatchesAddress(row, "virtual_ipv6_address", address) &&
                !MatchesAddress(row, "virtual_address_ipv6", address)) continue;

            if (match is not null ||
                !long.TryParse(Field(row, "connected_since__time_t_"), NumberStyles.None,
                    CultureInfo.InvariantCulture, out var started) ||
                started <= 0 || started > login.ToUnixTimeSeconds()) return null;
            match = row;
        }
        return match;
    }

    private static bool MatchesAddress(JsonElement row, string name, IPAddress address) =>
        IPAddress.TryParse(Field(row, name), out var candidate) && candidate.Equals(address);

    private static string? Field(JsonElement row, string name) =>
        row.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
