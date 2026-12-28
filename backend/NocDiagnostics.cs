using System.Diagnostics;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed record DiagnosticRunRequest(string Mode, string Target, int? Port, string? Site);

public sealed record LatencySample(int Seq, bool Ok, int LatencyMs, string? Error);

public sealed record LatencyDiagnosticResult(
    string ResolvedIp,
    int Port,
    int Sent,
    int Received,
    double LossPct,
    int? MinMs,
    double? AvgMs,
    int? MaxMs,
    double? JitterMs,
    List<LatencySample> Samples);

public sealed record DnsDiagnosticResult(
    string Hostname,
    string CanonicalName,
    int LookupMs,
    List<string> Ipv4,
    List<string> Ipv6,
    List<string> Aliases,
    int TotalRecords);

public sealed record TlsDiagnosticResult(
    string Hostname,
    string ResolvedIp,
    int Port,
    int HandshakeMs,
    string Protocol,
    string CipherSuite,
    string Subject,
    string Issuer,
    string Thumbprint,
    string SerialNumber,
    DateTimeOffset NotBefore,
    DateTimeOffset NotAfter,
    int DaysRemaining,
    bool IsExpired,
    bool IsSelfSigned,
    bool ChainValid,
    List<string> ChainErrors,
    List<string> Sans);

static class NocDiagnostics
{
    public const string Domain = "diag-run";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public static void Map(WebApplication app)
    {
        var api = app.MapGroup("/api/v1/noc/diagnostics").RequireAuthorization("Operate");

        api.MapGet("/history", async (Store db, string? site, int? limit, CancellationToken ct) =>
        {
            var max = Math.Clamp(limit ?? 20, 1, 50);
            var query = db.NocRecords.AsNoTracking().Where(r => r.Domain == Domain);
            if (!string.IsNullOrWhiteSpace(site))
                query = query.Where(r => r.Site == site.Trim());

            var rows = await query.OrderByDescending(r => r.UpdatedAt).Take(max).ToListAsync(ct);
            var items = rows.Select(r =>
            {
                string mode = "latency";
                int port = 443;
                bool ok = string.Equals(r.Status, "Healthy", StringComparison.OrdinalIgnoreCase);
                try
                {
                    using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(r.MetadataJson) ? "{}" : r.MetadataJson);
                    if (doc.RootElement.TryGetProperty("mode", out var m) && m.ValueKind == JsonValueKind.String)
                        mode = m.GetString() ?? "latency";
                    if (doc.RootElement.TryGetProperty("port", out var p) && p.TryGetInt32(out var pv))
                        port = pv;
                    if (doc.RootElement.TryGetProperty("ok", out var o) && (o.ValueKind == JsonValueKind.True || o.ValueKind == JsonValueKind.False))
                        ok = o.GetBoolean();
                }
                catch { /* ignore malformed metadata */ }

                return new
                {
                    id = r.Id,
                    mode,
                    host = r.Reference ?? "",
                    port,
                    site = r.Site,
                    ok,
                    status = r.Status,
                    title = r.Title,
                    summary = r.Summary,
                    actor = r.CreatedBy,
                    executedAt = r.UpdatedAt,
                };
            }).ToList();

            return Results.Ok(new { items });
        });

        api.MapPost("/run", async (HttpContext ctx, Store db, DiagnosticRunRequest body, CancellationToken ct) =>
        {
            var mode = (body.Mode ?? "").Trim().ToLowerInvariant();
            if (mode is not ("latency" or "dns" or "tls"))
                return Results.BadRequest(new { error = "Mode must be 'latency', 'dns', or 'tls'." });

            var (parsedOk, parseErr, host, port) = ParseTarget(body.Target, body.Port, mode);
            if (!parsedOk)
                return Results.BadRequest(new { error = parseErr });

            var site = (body.Site ?? "").Trim();
            if (site.Length > 80) site = site[..80];

            // Pre-check literal IP inputs to immediately reject blocked targets before DNS
            if (IPAddress.TryParse(host, out var literalIp) && IsBlockedIp(literalIp))
                return Results.BadRequest(new { error = "Target resolves to a blocked loopback, unspecified, link-local, or metadata address." });

            // Resolve DNS with timeout and validate every returned address against SSRF rules
            IPAddress[] resolved;
            int dnsMs;
            string canonicalName = host;
            var aliases = new List<string>();
            var dnsSw = Stopwatch.StartNew();
            try
            {
                using var dnsCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                dnsCts.CancelAfter(TimeSpan.FromSeconds(4));
                var entry = await Dns.GetHostEntryAsync(host, dnsCts.Token);
                dnsSw.Stop();
                dnsMs = (int)dnsSw.ElapsedMilliseconds;
                resolved = entry.AddressList;
                if (!string.IsNullOrWhiteSpace(entry.HostName)) canonicalName = entry.HostName;
                if (entry.Aliases is { Length: > 0 }) aliases.AddRange(entry.Aliases.Take(10));
            }
            catch (Exception ex) when (mode == "dns")
            {
                dnsSw.Stop();
                var nowFail = DateTimeOffset.UtcNow;
                return await PersistAndReturnAsync(db, ctx, mode, host, port, site, false,
                    $"DNS lookup failed: {ex.Message}", null,
                    new DnsDiagnosticResult(host, host, (int)dnsSw.ElapsedMilliseconds, [], [], [], 0),
                    null, nowFail, ct);
            }
            catch
            {
                return Results.BadRequest(new { error = $"Could not resolve host '{host}'." });
            }

            if (resolved.Length == 0)
                return Results.BadRequest(new { error = $"Host '{host}' returned no DNS addresses." });

            if (resolved.Any(IsBlockedIp))
                return Results.BadRequest(new { error = "Target resolves to a blocked loopback, unspecified, link-local, or metadata address." });

            var preferredIp = resolved.FirstOrDefault(a => a.AddressFamily == AddressFamily.InterNetwork) ?? resolved[0];
            var now = DateTimeOffset.UtcNow;

            if (mode == "dns")
            {
                var ipv4 = resolved.Where(a => a.AddressFamily == AddressFamily.InterNetwork).Select(a => a.ToString()).Distinct().Take(16).ToList();
                var ipv6 = resolved.Where(a => a.AddressFamily == AddressFamily.InterNetworkV6).Select(a => a.ToString()).Distinct().Take(16).ToList();
                var dnsRes = new DnsDiagnosticResult(host, canonicalName, dnsMs, ipv4, ipv6, aliases, ipv4.Count + ipv6.Count);
                var summary = $"Resolved {dnsRes.TotalRecords} record(s) in {dnsMs} ms ({string.Join(", ", ipv4.Concat(ipv6).Take(3))})";
                return await PersistAndReturnAsync(db, ctx, mode, host, port, site, dnsRes.TotalRecords > 0, summary, null, dnsRes, null, now, ct);
            }

            if (mode == "latency")
            {
                var samples = new List<LatencySample>(5);
                for (var i = 1; i <= 5; i++)
                {
                    var sw = Stopwatch.StartNew();
                    try
                    {
                        using var tcp = new TcpClient(preferredIp.AddressFamily);
                        using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                        probeCts.CancelAfter(TimeSpan.FromSeconds(3));
                        await tcp.ConnectAsync(preferredIp, port, probeCts.Token);
                        sw.Stop();
                        samples.Add(new LatencySample(i, true, (int)sw.ElapsedMilliseconds, null));
                    }
                    catch (Exception ex)
                    {
                        sw.Stop();
                        samples.Add(new LatencySample(i, false, (int)sw.ElapsedMilliseconds, ex.Message.Length > 120 ? ex.Message[..120] : ex.Message));
                    }
                }

                var okLatencies = samples.Where(s => s.Ok).Select(s => s.LatencyMs).ToList();
                var received = okLatencies.Count;
                var lossPct = Math.Round((5 - received) / 5.0 * 100.0, 1);
                int? minMs = received > 0 ? okLatencies.Min() : null;
                int? maxMs = received > 0 ? okLatencies.Max() : null;
                double? avgMs = received > 0 ? Math.Round(okLatencies.Average(), 1) : null;
                double? jitterMs = null;
                if (okLatencies.Count >= 2)
                {
                    double deltaSum = 0;
                    for (var i = 1; i < okLatencies.Count; i++)
                        deltaSum += Math.Abs(okLatencies[i] - okLatencies[i - 1]);
                    jitterMs = Math.Round(deltaSum / (okLatencies.Count - 1), 1);
                }

                var latRes = new LatencyDiagnosticResult(preferredIp.ToString(), port, 5, received, lossPct, minMs, avgMs, maxMs, jitterMs, samples);
                var ok = received > 0 && lossPct < 50.0;
                var summary = received > 0
                    ? $"TCP:{port} avg {avgMs} ms · min {minMs} / max {maxMs} ms · jitter {jitterMs ?? 0} ms · loss {lossPct}%"
                    : $"TCP:{port} unreachable (100% packet loss across 5 probes)";
                return await PersistAndReturnAsync(db, ctx, mode, host, port, site, ok, summary, latRes, null, null, now, ct);
            }

            // TLS Inspector mode
            try
            {
                var sw = Stopwatch.StartNew();
                using var tcp = new TcpClient(preferredIp.AddressFamily);
                using var tlsCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                tlsCts.CancelAfter(TimeSpan.FromSeconds(5));
                await tcp.ConnectAsync(preferredIp, port, tlsCts.Token);

                var chainValid = false;
                var chainErrors = new List<string>();
                X509Certificate2? leafCert = null;

                using var ssl = new SslStream(tcp.GetStream(), false, (_, cert, chain, policyErrors) =>
                {
                    chainValid = policyErrors == SslPolicyErrors.None;
                    if (policyErrors != SslPolicyErrors.None)
                        chainErrors.Add(policyErrors.ToString());
                    if (chain is not null)
                    {
                        foreach (var st in chain.ChainStatus)
                        {
                            var msg = string.IsNullOrWhiteSpace(st.StatusInformation) ? st.Status.ToString() : st.StatusInformation.Trim();
                            if (!chainErrors.Contains(msg)) chainErrors.Add(msg);
                        }
                    }
                    if (cert is not null)
                        leafCert = cert as X509Certificate2 ?? new X509Certificate2(cert);
                    return true; // inspect certificate even if expired/self-signed
                });

                await ssl.AuthenticateAsClientAsync(new SslClientAuthenticationOptions
                {
                    TargetHost = host,
                    EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13,
                    CertificateRevocationCheckMode = X509RevocationMode.NoCheck,
                }, tlsCts.Token);
                sw.Stop();

                if (leafCert is null)
                    return await PersistAndReturnAsync(db, ctx, mode, host, port, site, false, "TLS handshake completed without presenting a peer certificate.", null, null, null, now, ct);

                using (leafCert)
                {
                    var notBefore = new DateTimeOffset(leafCert.NotBefore.ToUniversalTime(), TimeSpan.Zero);
                    var notAfter = new DateTimeOffset(leafCert.NotAfter.ToUniversalTime(), TimeSpan.Zero);
                    var daysRemaining = (int)Math.Floor((notAfter - now).TotalDays);
                    var isExpired = now > notAfter;
                    var isSelfSigned = string.Equals(leafCert.Subject, leafCert.Issuer, StringComparison.OrdinalIgnoreCase);
                    var sans = ExtractSans(leafCert);
                    var cipher = ssl.NegotiatedCipherSuite.ToString();
                    var protocol = ssl.SslProtocol.ToString();

                    var tlsRes = new TlsDiagnosticResult(
                        host,
                        preferredIp.ToString(),
                        port,
                        (int)sw.ElapsedMilliseconds,
                        protocol,
                        cipher,
                        leafCert.Subject,
                        leafCert.Issuer,
                        leafCert.Thumbprint ?? "",
                        leafCert.SerialNumber ?? "",
                        notBefore,
                        notAfter,
                        daysRemaining,
                        isExpired,
                        isSelfSigned,
                        chainValid,
                        chainErrors,
                        sans);

                    var ok = !isExpired && chainValid && daysRemaining > 7;
                    var summary = $"{protocol} · {daysRemaining}d remaining · {(chainValid ? "Chain valid" : "Chain warning")} · {sans.Count} SAN(s)";
                    return await PersistAndReturnAsync(db, ctx, mode, host, port, site, ok, summary, null, null, tlsRes, now, ct);
                }
            }
            catch (Exception ex)
            {
                var summary = $"TLS handshake failed on {host}:{port} — {ex.Message}";
                return await PersistAndReturnAsync(db, ctx, mode, host, port, site, false, summary, null, null, null, now, ct);
            }
        });
    }

    private static async Task<IResult> PersistAndReturnAsync(
        Store db,
        HttpContext ctx,
        string mode,
        string host,
        int port,
        string site,
        bool ok,
        string summary,
        LatencyDiagnosticResult? latency,
        DnsDiagnosticResult? dns,
        TlsDiagnosticResult? tls,
        DateTimeOffset now,
        CancellationToken ct)
    {
        var actor = ctx.User.Identity?.Name ?? "operator";
        var id = Guid.CreateVersion7();
        var rec = new NocRecord
        {
            Id = id,
            Domain = Domain,
            Title = $"{mode.ToUpperInvariant()} · {host}:{port}",
            Site = string.IsNullOrWhiteSpace(site) ? "Default" : site,
            Status = ok ? "Healthy" : "Degraded",
            Reference = host,
            Summary = summary.Length > 400 ? summary[..400] : summary,
            MetadataJson = JsonSerializer.Serialize(new { mode, host, port, ok }, JsonOptions),
            CreatedBy = actor,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.NocRecords.Add(rec);
        await db.SaveChangesAsync(ct);

        return Results.Ok(new
        {
            id,
            mode,
            host,
            port,
            site,
            ok,
            status = rec.Status,
            summary,
            actor,
            executedAt = now,
            latency,
            dns,
            tls,
        });
    }

    internal static (bool Ok, string? Error, string Host, int Port) ParseTarget(string? rawTarget, int? explicitPort, string mode)
    {
        var text = (rawTarget ?? "").Trim();
        if (string.IsNullOrWhiteSpace(text) || text.Length > 253)
            return (false, "Target hostname, IP, or URL is required.", "", 443);

        if (text.Any(char.IsWhiteSpace) || text.Any(char.IsControl))
            return (false, "Target must not contain whitespace or control characters.", "", 443);

        var defaultPort = mode == "dns" ? 53 : 443;
        var host = text;
        int? uriPort = null;

        if (text.Contains("://", StringComparison.Ordinal))
        {
            if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) || string.IsNullOrWhiteSpace(uri.DnsSafeHost))
                return (false, "Invalid target URL.", "", defaultPort);
            host = uri.DnsSafeHost;
            if (!uri.IsDefaultPort && uri.Port > 0) uriPort = uri.Port;
            else if (uri.Scheme.Equals("http", StringComparison.OrdinalIgnoreCase)) uriPort = 80;
            else if (uri.Scheme.Equals("https", StringComparison.OrdinalIgnoreCase)) uriPort = 443;
        }
        else
        {
            // Strip any trailing path
            var slash = host.IndexOf('/');
            if (slash >= 0) host = host[..slash];

            // Handle host:port for non-IPv6 inputs
            var colonCount = host.Count(c => c == ':');
            if (colonCount == 1)
            {
                var idx = host.IndexOf(':');
                var portPart = host[(idx + 1)..];
                if (int.TryParse(portPart, out var parsedPort))
                {
                    uriPort = parsedPort;
                    host = host[..idx];
                }
            }
        }

        host = host.Trim().Trim('[', ']');
        if (string.IsNullOrWhiteSpace(host) || host.Length > 253)
            return (false, "Target hostname is invalid.", "", defaultPort);

        var hostType = Uri.CheckHostName(host);
        if (hostType == UriHostNameType.Unknown)
            return (false, "Target must be a valid DNS hostname or IP address.", "", defaultPort);

        var port = explicitPort ?? uriPort ?? defaultPort;
        if (port < 1 || port > 65535)
            return (false, "Port must be between 1 and 65535.", "", defaultPort);

        return (true, null, host, port);
    }

    internal static bool IsBlockedIp(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (IPAddress.IsLoopback(ip)) return true;
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            if (b[0] == 127 || b[0] == 0) return true;
            if (b[0] == 169 && b[1] == 254) return true; // link-local & cloud metadata
            if (b[0] >= 224) return true; // multicast / reserved
        }
        else if (ip.AddressFamily == AddressFamily.InterNetworkV6)
        {
            if (ip.IsIPv6LinkLocal || ip.IsIPv6Multicast || ip.IsIPv6SiteLocal || ip.Equals(IPAddress.IPv6Any))
                return true;
        }
        return false;
    }

    private static List<string> ExtractSans(X509Certificate2 cert)
    {
        var results = new List<string>();
        var ext = cert.Extensions["2.5.29.17"];
        if (ext is null) return results;
        var formatted = ext.Format(true);
        foreach (var rawLine in formatted.Split(['\r', '\n', ','], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var idx = rawLine.IndexOf('=');
            var val = idx >= 0 ? rawLine[(idx + 1)..].Trim() : rawLine;
            if (!string.IsNullOrWhiteSpace(val) && !results.Contains(val))
                results.Add(val);
            if (results.Count >= 24) break;
        }
        return results;
    }
}
