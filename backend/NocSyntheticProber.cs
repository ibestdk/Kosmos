using System.Diagnostics;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed record SyntheticProbeInput(
    string Title,
    string Target,
    string? Kind,
    string? Site,
    int? ExpectedStatus,
    int? IntervalSeconds,
    int? TimeoutMs);

public sealed record SyntheticHistoryPoint(
    DateTimeOffset At,
    bool Ok,
    int LatencyMs,
    int? StatusCode,
    string? Error);

internal sealed class SyntheticProbeMeta
{
    public string Kind { get; set; } = "https";
    public int ExpectedStatus { get; set; } = 200;
    public int IntervalSeconds { get; set; } = 300;
    public int TimeoutMs { get; set; } = 5000;
    public int? LastLatencyMs { get; set; }
    public int? LastStatusCode { get; set; }
    public string? LastError { get; set; }
    public DateTimeOffset? LastCheckedAt { get; set; }
    public DateTimeOffset? SslExpiresAt { get; set; }
    public int? SslDaysRemaining { get; set; }
    public double? UptimePct { get; set; }
    public List<SyntheticHistoryPoint> History { get; set; } = [];
}

internal sealed class NocSyntheticProbeService
{
    public const string Domain = "synthetic-probe";
    private const int MaxHistory = 48;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public static bool IsBlockedIp(IPAddress ip)
    {
        if (IPAddress.IsLoopback(ip)) return true;
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            if (b[0] == 127 || b[0] == 0) return true;
            if (b[0] == 169 && b[1] == 254) return true; // Cloud metadata / link-local
        }
        else if (ip.AddressFamily == AddressFamily.InterNetworkV6)
        {
            if (ip.IsIPv6LinkLocal || ip.IsIPv6Multicast || ip.Equals(IPAddress.IPv6Any)) return true;
        }
        return false;
    }

    public static async Task<(bool Ok, string? Error, string NormalizedTarget, string Kind)> ValidateTargetAsync(
        string? rawTarget,
        string? rawKind,
        CancellationToken ct)
    {
        var target = (rawTarget ?? "").Trim();
        if (string.IsNullOrWhiteSpace(target) || target.Length > 300)
            return (false, "Target URL or tcp://host:port is required.", "", "https");

        var kind = string.Equals(rawKind, "tcp", StringComparison.OrdinalIgnoreCase) || target.StartsWith("tcp://", StringComparison.OrdinalIgnoreCase)
            ? "tcp" : "https";

        if (!Uri.TryCreate(target, UriKind.Absolute, out var uri))
            return (false, "Target must be a valid absolute URL (https://..., http://..., or tcp://host:port).", "", kind);

        if (kind == "tcp")
        {
            if (!string.Equals(uri.Scheme, "tcp", StringComparison.OrdinalIgnoreCase) || uri.Port <= 0 || uri.Port > 65535)
                return (false, "TCP target must use tcp://host:port with a valid port.", "", kind);
        }
        else
        {
            if (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp)
                return (false, "HTTP/HTTPS probe target must use http:// or https://.", "", kind);
        }

        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(4));
            var addrs = await Dns.GetHostAddressesAsync(uri.DnsSafeHost, cts.Token);
            if (addrs.Length == 0 || addrs.Any(IsBlockedIp))
                return (false, "Target host resolves to a blocked loopback, unspecified, or link-local address.", "", kind);
        }
        catch
        {
            return (false, "Could not resolve target host.", "", kind);
        }

        return (true, null, uri.ToString(), kind);
    }

    public static SyntheticProbeMeta ParseMeta(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return new SyntheticProbeMeta();
        try
        {
            return JsonSerializer.Deserialize<SyntheticProbeMeta>(json, JsonOptions) ?? new SyntheticProbeMeta();
        }
        catch
        {
            return new SyntheticProbeMeta();
        }
    }

    public static object ToDto(NocRecord rec)
    {
        var meta = ParseMeta(rec.MetadataJson);
        return new
        {
            id = rec.Id,
            title = rec.Title,
            site = rec.Site,
            target = rec.Reference ?? "",
            status = rec.Status,
            kind = meta.Kind,
            expectedStatus = meta.ExpectedStatus,
            intervalSeconds = meta.IntervalSeconds,
            timeoutMs = meta.TimeoutMs,
            lastLatencyMs = meta.LastLatencyMs,
            lastStatusCode = meta.LastStatusCode,
            lastError = meta.LastError,
            lastCheckedAt = meta.LastCheckedAt,
            sslExpiresAt = meta.SslExpiresAt,
            sslDaysRemaining = meta.SslDaysRemaining,
            uptimePct = meta.UptimePct,
            history = meta.History,
            updatedAt = rec.UpdatedAt,
        };
    }

    public async Task<object> RunCheckAsync(Store db, NocRecord rec, CancellationToken ct)
    {
        var meta = ParseMeta(rec.MetadataJson);
        var target = rec.Reference ?? "";
        var timeoutMs = Math.Clamp(meta.TimeoutMs, 1000, 15_000);
        var now = DateTimeOffset.UtcNow;

        var (valid, valErr, normalized, kind) = await ValidateTargetAsync(target, meta.Kind, ct);
        bool ok = false;
        int? statusCode = null;
        string? error = null;
        DateTimeOffset? sslExpiresAt = meta.SslExpiresAt;
        int? sslDaysRemaining = meta.SslDaysRemaining;
        var sw = Stopwatch.StartNew();

        if (!valid)
        {
            error = valErr ?? "Target blocked.";
        }
        else if (kind == "tcp")
        {
            try
            {
                var uri = new Uri(normalized);
                using var tcp = new TcpClient();
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                cts.CancelAfter(timeoutMs);
                await tcp.ConnectAsync(uri.DnsSafeHost, uri.Port, cts.Token);
                ok = true;
            }
            catch (Exception ex)
            {
                error = ex.Message.Length > 180 ? ex.Message[..180] : ex.Message;
            }
        }
        else
        {
            DateTimeOffset? capturedExpiry = null;
            using var handler = new HttpClientHandler
            {
                AllowAutoRedirect = false,
                ServerCertificateCustomValidationCallback = (_, cert, _, errors) =>
                {
                    if (cert is X509Certificate2 x509)
                        capturedExpiry = new DateTimeOffset(x509.NotAfter.ToUniversalTime(), TimeSpan.Zero);
                    else if (cert is not null)
                        capturedExpiry = new DateTimeOffset(DateTime.Parse(cert.GetExpirationDateString()).ToUniversalTime(), TimeSpan.Zero);
                    return errors == SslPolicyErrors.None;
                },
            };
            using var http = new HttpClient(handler)
            {
                Timeout = TimeSpan.FromMilliseconds(timeoutMs),
                MaxResponseContentBufferSize = 256 * 1024,
            };
            try
            {
                using var res = await http.GetAsync(normalized, HttpCompletionOption.ResponseHeadersRead, ct);
                statusCode = (int)res.StatusCode;
                ok = statusCode == meta.ExpectedStatus || (meta.ExpectedStatus == 200 && statusCode is >= 200 and < 400);
                if (!ok) error = $"Unexpected HTTP {statusCode} (expected {meta.ExpectedStatus})";
            }
            catch (Exception ex)
            {
                error = ex.Message.Length > 180 ? ex.Message[..180] : ex.Message;
            }
            if (capturedExpiry.HasValue)
            {
                sslExpiresAt = capturedExpiry;
                sslDaysRemaining = (int)Math.Floor((capturedExpiry.Value - now).TotalDays);
            }
        }

        sw.Stop();
        var latencyMs = (int)Math.Max(1, sw.ElapsedMilliseconds);

        meta.LastCheckedAt = now;
        meta.LastLatencyMs = latencyMs;
        meta.LastStatusCode = statusCode;
        meta.LastError = error;
        meta.SslExpiresAt = sslExpiresAt;
        meta.SslDaysRemaining = sslDaysRemaining;

        meta.History.Add(new SyntheticHistoryPoint(now, ok, latencyMs, statusCode, error));
        if (meta.History.Count > MaxHistory)
            meta.History = meta.History.Skip(meta.History.Count - MaxHistory).ToList();

        var okCount = meta.History.Count(h => h.Ok);
        meta.UptimePct = meta.History.Count > 0 ? Math.Round((double)okCount / meta.History.Count * 100.0, 2) : null;

        rec.Status = !ok ? "Down"
            : (sslDaysRemaining.HasValue && sslDaysRemaining.Value <= 14) || latencyMs >= 1500 ? "Degraded"
            : "Up";
        rec.Summary = ok
            ? $"{(statusCode.HasValue ? $"HTTP {statusCode}" : "TCP OK")} · {latencyMs} ms{(sslDaysRemaining.HasValue ? $" · SSL {sslDaysRemaining}d" : "")}"
            : $"Failed: {error ?? "Unreachable"}";
        rec.MetadataJson = JsonSerializer.Serialize(meta, JsonOptions);
        rec.UpdatedAt = now;

        await db.SaveChangesAsync(ct);
        return ToDto(rec);
    }
}

internal sealed class NocSyntheticProbeWorker(
    IServiceScopeFactory scopes,
    NocSyntheticProbeService service,
    ILogger<NocSyntheticProbeWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await Task.Delay(TimeSpan.FromSeconds(25), stoppingToken);
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<Store>();
                var probes = await db.NocRecords
                    .Where(r => r.Domain == NocSyntheticProbeService.Domain && r.Status != "Paused")
                    .OrderBy(r => r.UpdatedAt)
                    .Take(20)
                    .ToListAsync(stoppingToken);

                var now = DateTimeOffset.UtcNow;
                foreach (var probe in probes)
                {
                    var meta = NocSyntheticProbeService.ParseMeta(probe.MetadataJson);
                    var interval = Math.Clamp(meta.IntervalSeconds, 60, 86_400);
                    if (meta.LastCheckedAt is null || (now - meta.LastCheckedAt.Value).TotalSeconds >= interval)
                    {
                        await service.RunCheckAsync(db, probe, stoppingToken);
                    }
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                log.LogWarning(ex, "Synthetic probe worker iteration failed.");
            }
            await Task.Delay(TimeSpan.FromSeconds(60), stoppingToken);
        }
    }
}

internal static class NocSyntheticProber
{
    public static void Map(WebApplication app)
    {
        var grp = app.MapGroup("/api/v1/noc/synthetic").RequireAuthorization();
        grp.MapGet("", ListProbes);
        grp.MapPost("", CreateProbe).RequireAuthorization("Operate");
        grp.MapDelete("/{id:guid}", DeleteProbe).RequireAuthorization("Operate");
        grp.MapPost("/{id:guid}/check", CheckNow).RequireAuthorization("Operate");
    }

    private static async Task<IResult> ListProbes(Store db, string? site, CancellationToken ct)
    {
        var q = db.NocRecords.AsNoTracking().Where(r => r.Domain == NocSyntheticProbeService.Domain);
        if (!string.IsNullOrWhiteSpace(site)) q = q.Where(r => r.Site == site.Trim());
        var rows = await q.OrderBy(r => r.Title).Take(100).ToListAsync(ct);
        return Results.Ok(rows.Select(NocSyntheticProbeService.ToDto).ToArray());
    }

    private static async Task<IResult> CreateProbe(SyntheticProbeInput input, HttpContext c, Store db, CancellationToken ct)
    {
        var title = (input.Title ?? "").Trim();
        if (string.IsNullOrWhiteSpace(title) || title.Length > 140)
            return Results.BadRequest(new { error = "Probe name is required (max 140 characters)." });

        var (ok, error, normalized, kind) = await NocSyntheticProbeService.ValidateTargetAsync(input.Target, input.Kind, ct);
        if (!ok) return Results.BadRequest(new { error });

        var now = DateTimeOffset.UtcNow;
        var meta = new SyntheticProbeMeta
        {
            Kind = kind,
            ExpectedStatus = Math.Clamp(input.ExpectedStatus ?? 200, 100, 599),
            IntervalSeconds = Math.Clamp(input.IntervalSeconds ?? 300, 60, 86_400),
            TimeoutMs = Math.Clamp(input.TimeoutMs ?? 5000, 1000, 15_000),
        };

        var rec = new NocRecord
        {
            Id = Guid.CreateVersion7(),
            Domain = NocSyntheticProbeService.Domain,
            Site = string.IsNullOrWhiteSpace(input.Site) ? "Default" : input.Site.Trim(),
            Title = title,
            Status = "Pending",
            Reference = normalized,
            Summary = "Awaiting first active probe",
            MetadataJson = JsonSerializer.Serialize(meta, new JsonSerializerOptions(JsonSerializerDefaults.Web)),
            CreatedBy = c.User.Identity?.Name ?? "operator",
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.NocRecords.Add(rec);
        await db.SaveChangesAsync(ct);
        return Results.Created($"/api/v1/noc/synthetic/{rec.Id}", NocSyntheticProbeService.ToDto(rec));
    }

    private static async Task<IResult> DeleteProbe(Guid id, Store db, CancellationToken ct)
    {
        var deleted = await db.NocRecords
            .Where(r => r.Id == id && r.Domain == NocSyntheticProbeService.Domain)
            .ExecuteDeleteAsync(ct);
        return deleted == 0 ? Results.NotFound() : Results.NoContent();
    }

    private static async Task<IResult> CheckNow(Guid id, Store db, NocSyntheticProbeService service, CancellationToken ct)
    {
        var rec = await db.NocRecords.SingleOrDefaultAsync(r => r.Id == id && r.Domain == NocSyntheticProbeService.Domain, ct);
        if (rec is null) return Results.NotFound();
        var result = await service.RunCheckAsync(db, rec, ct);
        return Results.Ok(result);
    }
}
