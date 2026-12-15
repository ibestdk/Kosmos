using System.Diagnostics;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;

namespace Kosmos;

internal sealed class UptimeProbe(IConfiguration config)
{
    internal sealed record Result(string Outcome, int? StatusCode, int DurationMs, DateTimeOffset? CertificateUntil, string? Reason);

    internal Uri? Target(string? value)
    {
        var uri = Parse(value);
        if (uri is null) return null;
        if (InternalAddress(uri) is not null) return uri;
        if (!uri.IsDefaultPort) return null;
        return IPAddress.TryParse(uri.IdnHost, out var address) ? IsPublic(address) ? uri : null :
            uri.HostNameType == UriHostNameType.Dns && uri.IdnHost.Contains('.') && !uri.IdnHost.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase)
                ? uri : null;
    }

    internal async Task<Result> Check(UptimeCheck check, CancellationToken stopping)
    {
        var timer = Stopwatch.StartNew();
        var uri = Target(check.Url);
        if (uri is null) return new("Blocked", null, 0, null, "Target is not permitted");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stopping);
        timeout.CancelAfter(TimeSpan.FromSeconds(check.TimeoutSeconds));
        var approved = InternalAddress(uri);
        DateTimeOffset? certificateUntil = null;
        using var handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            UseProxy = false,
            MaxResponseHeadersLength = 32,
            ConnectCallback = (_, ct) => Connect(uri, approved, ct),
            SslOptions = new SslClientAuthenticationOptions
            {
                RemoteCertificateValidationCallback = (_, certificate, _, errors) =>
                {
                    if (errors != SslPolicyErrors.None || certificate is null) return false;
                    if (certificate is System.Security.Cryptography.X509Certificates.X509Certificate2 parsed)
                        certificateUntil = parsed.NotAfter.ToUniversalTime();
                    return true;
                }
            }
        };
        using var client = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
        using var request = new HttpRequestMessage(HttpMethod.Get, uri);
        request.Headers.UserAgent.ParseAdd("KOSMOS-Uptime/1.0");
        try
        {
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            var status = (int)response.StatusCode;
            return status == check.ExpectedStatus
                ? new("Passed", status, Elapsed(), certificateUntil, null)
                : new("Failed", status, Elapsed(), certificateUntil, $"Expected HTTP {check.ExpectedStatus}");
        }
        catch (OperationCanceledException) when (!stopping.IsCancellationRequested)
        {
            return new("Failed", null, Elapsed(), certificateUntil, "Request timed out");
        }
        catch (HttpRequestException e)
        {
            if (stopping.IsCancellationRequested) stopping.ThrowIfCancellationRequested();
            if (CausedBy<RestrictedAddressException>(e)) return new("Blocked", null, Elapsed(), null, "DNS returned an unapproved address");
            if (CausedBy<DnsLookupException>(e)) return new("Failed", null, Elapsed(), null, "DNS lookup failed");
            return new("Failed", null, Elapsed(), certificateUntil, e.HttpRequestError switch
            {
                HttpRequestError.NameResolutionError => "DNS lookup failed",
                HttpRequestError.SecureConnectionError => "TLS validation or handshake failed",
                HttpRequestError.ConnectionError => "Connection failed",
                _ => "HTTP request failed"
            });
        }
        int Elapsed() => (int)timer.ElapsedMilliseconds;
    }

    private async ValueTask<Stream> Connect(Uri uri, IPAddress? approved, CancellationToken ct)
    {
        IPAddress[] addresses;
        try
        {
            addresses = IPAddress.TryParse(uri.IdnHost, out var literal) ? [literal] :
                await Dns.GetHostAddressesAsync(uri.IdnHost, ct);
        }
        catch (SocketException ex) { throw new DnsLookupException(ex); }
        if (addresses.Length == 0) throw new DnsLookupException();
        if (approved is not null)
        {
            if (!addresses.Select(Normalize).Contains(approved)) throw new RestrictedAddressException();
            addresses = [approved];
        }
        else if (addresses.Any(address => !IsPublic(address))) throw new RestrictedAddressException();

        SocketException? last = null;
        foreach (var address in addresses.Distinct().Take(8))
        {
            var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
            try
            {
                await socket.ConnectAsync(address, uri.Port, ct);
                return new NetworkStream(socket, ownsSocket: true);
            }
            catch (SocketException ex) { socket.Dispose(); last = ex; }
            catch { socket.Dispose(); throw; }
        }
        throw last ?? new SocketException((int)SocketError.HostNotFound);
    }

    internal static Uri? Parse(string? value)
    {
        if (value is null || !Ingestion.Required(value, 512) || value.Any(char.IsControl) ||
            !Uri.TryCreate(value.Trim(), UriKind.Absolute, out var uri) ||
            uri.Scheme is not ("http" or "https") || uri.UserInfo.Length != 0 || uri.Query.Length != 0 ||
            uri.Fragment.Length != 0 || uri.Port <= 0 || uri.IdnHost.Contains('%') || value.Contains('\\')) return null;
        return uri;
    }

    private IPAddress? InternalAddress(Uri uri)
    {
        var origin = uri.GetLeftPart(UriPartial.Authority);
        foreach (var entry in (config["KOSMOS_UPTIME_INTERNAL_TARGETS"] ?? "").Split(',',
                     StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
        {
            var pair = entry.Split('=', 2, StringSplitOptions.TrimEntries);
            if (pair.Length != 2 || Parse(pair[0]) is not { AbsolutePath: "/" } approvedOrigin ||
                !string.Equals(origin, approvedOrigin.GetLeftPart(UriPartial.Authority), StringComparison.OrdinalIgnoreCase) ||
                !IPAddress.TryParse(pair[1], out var ip)) continue;
            ip = Normalize(ip);
            if (IsPrivate(ip)) return ip;
        }
        return null;
    }

    private static IPAddress Normalize(IPAddress ip) => ip.IsIPv4MappedToIPv6 ? ip.MapToIPv4() : ip;

    private static bool IsPrivate(IPAddress ip)
    {
        var b = ip.GetAddressBytes();
        return b.Length == 4 ? b[0] is 10 || b[0] == 172 && b[1] is >= 16 and <= 31 || b[0] == 192 && b[1] == 168 :
            (b[0] & 0xfe) == 0xfc && ip.ScopeId == 0;
    }

    internal static bool IsPublic(IPAddress address)
    {
        var ip = Normalize(address);
        if (IsPrivate(ip)) return false;
        var b = ip.GetAddressBytes();
        if (b.Length == 4)
            return b[0] is > 0 and < 224 and not 127 &&
                !(b[0] == 100 && b[1] is >= 64 and <= 127 ||
                  b[0] == 169 && b[1] == 254 ||
                  b[0] == 192 && (b[1] == 0 && (b[2] == 0 || b[2] == 2) || b[1] == 88 && b[2] == 99) ||
                  b[0] == 198 && (b[1] is 18 or 19 || b[1] == 51 && b[2] == 100) ||
                  b[0] == 203 && b[1] == 0 && b[2] == 113);
        return (b[0] & 0xe0) == 0x20 && ip.ScopeId == 0 &&
            !(b[0] == 0x20 && (b[1] == 0x02 || b[1] == 0x01 && (b[2] < 2 || b[2] == 0x0d && b[3] == 0xb8)) ||
              b[0] == 0x3f && b[1] == 0xff);
    }

    private static bool CausedBy<T>(Exception error) where T : Exception
    {
        for (Exception? current = error; current is not null; current = current.InnerException)
            if (current is T) return true;
        return false;
    }

    private sealed class RestrictedAddressException : IOException { }
    private sealed class DnsLookupException(SocketException? source = null) : IOException("DNS lookup failed", source) { }
}
