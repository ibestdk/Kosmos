using System.Diagnostics;
using System.Net;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class NocWorkerState
{
    public bool Enabled { get; set; } = true;
    public DateTimeOffset? LastCycleAt { get; set; }
    public DateTimeOffset? LastDnsSweepAt { get; set; }
    public DateTimeOffset? LastReportSweepAt { get; set; }
    public DateTimeOffset? LastExpirySweepAt { get; set; }
    public int DnsCheckedLastCycle { get; set; }
    public int ReportsGeneratedLastCycle { get; set; }
    public int ExpiryNoticesLastCycle { get; set; }
    public string? LastError { get; set; }
}

internal sealed class NocBackgroundWorker(
    IServiceScopeFactory scopes,
    IConfiguration config,
    NocWorkerState state,
    ILogger<NocBackgroundWorker> log) : BackgroundService
{
    private static readonly TimeSpan DnsInterval = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan ReportInterval = TimeSpan.FromMinutes(60);
    private static readonly TimeSpan ExpiryInterval = TimeSpan.FromHours(12);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var enabled = config.GetValue("NOC_BACKGROUND_WORKERS_ENABLED", true);
        state.Enabled = enabled;
        if (!enabled) return;

        try
        {
            await Task.Delay(TimeSpan.FromSeconds(20), stoppingToken);
        }
        catch (OperationCanceledException)
        {
            return;
        }

        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(60));
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await RunCycleAsync(stoppingToken);
                state.LastError = null;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                state.LastError = SafeData.Text(ex.Message) ?? "Worker cycle failed";
                log.LogWarning(ex, "NOC background worker cycle failed");
            }

            try
            {
                if (!await timer.WaitForNextTickAsync(stoppingToken)) break;
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    private async Task RunCycleAsync(CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        state.LastCycleAt = now;

        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<Store>();

        if (state.LastDnsSweepAt is null || now - state.LastDnsSweepAt.Value >= DnsInterval)
        {
            state.DnsCheckedLastCycle = await RunDnsSweepAsync(db, now, ct);
            state.LastDnsSweepAt = now;
        }

        if (state.LastReportSweepAt is null || now - state.LastReportSweepAt.Value >= ReportInterval)
        {
            state.ReportsGeneratedLastCycle = await RunScheduledReportsSweepAsync(db, now, ct);
            state.LastReportSweepAt = now;
        }

        if (state.LastExpirySweepAt is null || now - state.LastExpirySweepAt.Value >= ExpiryInterval)
        {
            state.ExpiryNoticesLastCycle = await RunExpirySweepAsync(db, now, ct);
            state.LastExpirySweepAt = now;
        }
    }

    private static Dictionary<string, object?> ParseMeta(string? json)
    {
        var dict = new Dictionary<string, object?>(StringComparer.Ordinal);
        if (string.IsNullOrEmpty(json)) return dict;
        try
        {
            var parsed = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(json);
            if (parsed is not null)
            {
                foreach (var kv in parsed) dict[kv.Key] = kv.Value;
            }
        }
        catch { /* ignore */ }
        return dict;
    }

    private static DateTimeOffset? MetaTimestamp(Dictionary<string, object?> meta, string key)
    {
        if (!meta.TryGetValue(key, out var raw) || raw is null) return null;
        var text = raw is JsonElement el && el.ValueKind == JsonValueKind.String ? el.GetString() : raw.ToString();
        return DateTimeOffset.TryParse(text, out var dt) ? dt.ToUniversalTime() : null;
    }

    private static int MetaInt(Dictionary<string, object?> meta, string key, int fallback)
    {
        if (!meta.TryGetValue(key, out var raw) || raw is null) return fallback;
        if (raw is JsonElement el)
        {
            if (el.ValueKind == JsonValueKind.Number && el.TryGetInt32(out var n)) return n;
            if (el.ValueKind == JsonValueKind.String && int.TryParse(el.GetString(), out var s)) return s;
        }
        return int.TryParse(raw.ToString(), out var parsed) ? parsed : fallback;
    }

    private static async Task<int> RunDnsSweepAsync(Store db, DateTimeOffset now, CancellationToken ct)
    {
        var probes = await db.NocRecords
            .Where(x => x.Domain == "dns-probe" && x.Status != "Paused")
            .OrderBy(x => x.UpdatedAt)
            .Take(25)
            .ToListAsync(ct);
        if (probes.Count == 0) return 0;

        var checkedCount = 0;
        foreach (var probe in probes)
        {
            var host = NocPlatform.ExtractHostname(probe);
            if (string.IsNullOrEmpty(host) || !NocPlatform.IsValidHostname(host)) continue;

            var meta = ParseMeta(probe.MetadataJson);
            string? expectedIp = meta.TryGetValue("expectedIp", out var expRaw) && expRaw is JsonElement expEl && expEl.ValueKind == JsonValueKind.String
                ? expEl.GetString()?.Trim()
                : null;

            var sw = Stopwatch.StartNew();
            string[] resolved = [];
            string? error = null;
            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                cts.CancelAfter(TimeSpan.FromSeconds(4));
                var addrs = await Dns.GetHostAddressesAsync(host, cts.Token);
                resolved = addrs.Select(a => a.ToString()).Distinct(StringComparer.OrdinalIgnoreCase).Take(8).ToArray();
            }
            catch (Exception ex)
            {
                error = SafeData.Text(ex.Message) ?? "DNS lookup failed";
            }
            sw.Stop();

            var prevStatus = probe.Status;
            var matched = resolved.Length > 0 && (string.IsNullOrWhiteSpace(expectedIp) || resolved.Contains(expectedIp, StringComparer.OrdinalIgnoreCase));
            probe.Status = matched ? "Healthy" : "Degraded";
            var ms = Math.Round(sw.Elapsed.TotalMilliseconds, 1);

            meta["hostname"] = host;
            meta["lastCheckedAt"] = now.ToString("O");
            meta["latencyMs"] = ms;
            meta["resolvedIps"] = string.Join(", ", resolved);
            meta["lastError"] = error ?? (resolved.Length == 0 ? "No DNS records returned" : matched ? "" : $"Expected {expectedIp}");
            probe.MetadataJson = SafeData.Redact(JsonSerializer.SerializeToElement(meta))?.GetRawText();
            probe.UpdatedAt = now;
            checkedCount++;

            if (prevStatus == "Healthy" && probe.Status == "Degraded")
            {
                db.NocRecords.Add(new NocRecord
                {
                    Id = Guid.NewGuid(),
                    Domain = "workflow-run",
                    Site = probe.Site,
                    Title = $"Auto DNS Alert: {probe.Title}",
                    Status = "Failed",
                    Owner = "noc-worker",
                    Reference = probe.Id.ToString(),
                    Summary = $"{host} transitioned Healthy -> Degraded ({ms}ms): {meta["lastError"]}",
                    MetadataJson = JsonSerializer.Serialize(new { actionType = "auto-dns-probe", hostname = host, durationMs = ms }),
                    CreatedBy = "noc-worker",
                    CreatedAt = now,
                    UpdatedAt = now,
                });
            }
        }

        await db.SaveChangesAsync(ct);
        return checkedCount;
    }

    private static async Task<int> RunScheduledReportsSweepAsync(Store db, DateTimeOffset now, CancellationToken ct)
    {
        var reports = await db.NocRecords
            .Where(x => x.Domain == "scheduled-report" && x.Status == "Active")
            .Take(20)
            .ToListAsync(ct);
        if (reports.Count == 0) return 0;

        var generated = 0;
        foreach (var report in reports)
        {
            var meta = ParseMeta(report.MetadataJson);
            var intervalHours = Math.Clamp(MetaInt(meta, "intervalHours", 24), 1, 720);
            var lastRun = MetaTimestamp(meta, "lastRunAt");
            if (lastRun.HasValue && now - lastRun.Value < TimeSpan.FromHours(intervalHours))
                continue;

            var siteFilter = string.IsNullOrWhiteSpace(report.Site) ? null : report.Site;
            var assetsQ = db.Assets.AsNoTracking();
            var alertsQ = db.Alerts.AsNoTracking().Where(a => a.SourceStatus == "Active");
            var servicesQ = db.MonitoredServices.AsNoTracking();
            if (siteFilter is not null)
            {
                assetsQ = assetsQ.Where(a => a.Site == siteFilter);
                alertsQ = alertsQ.Where(a => a.Site == siteFilter);
                servicesQ = servicesQ.Where(s => s.Site == siteFilter);
            }

            var totalAssets = await assetsQ.CountAsync(ct);
            var problemAssets = await assetsQ.CountAsync(a => a.Status == "Problem", ct);
            var activeAlerts = await alertsQ.CountAsync(ct);
            var openIncidents = await db.Incidents.AsNoTracking().CountAsync(i => i.Status != "Closed", ct);
            var services = await servicesQ.CountAsync(ct);
            var summaryText = $"[Auto] {(siteFilter ?? "All sites")}: {totalAssets} assets ({problemAssets} problem), {services} services, {activeAlerts} active alerts, {openIncidents} open incidents.";

            meta["lastRunAt"] = now.ToString("O");
            meta["lastSummary"] = summaryText;
            report.MetadataJson = SafeData.Redact(JsonSerializer.SerializeToElement(meta))?.GetRawText();
            report.UpdatedAt = now;

            db.NocRecords.Add(new NocRecord
            {
                Id = Guid.NewGuid(),
                Domain = "workflow-run",
                Site = report.Site,
                Title = $"Auto Report: {report.Title}",
                Status = "Completed",
                Owner = "noc-worker",
                Reference = report.Id.ToString(),
                Summary = summaryText,
                MetadataJson = JsonSerializer.Serialize(new { actionType = "auto-scheduled-report", totalAssets, problemAssets, services, activeAlerts, openIncidents }),
                CreatedBy = "noc-worker",
                CreatedAt = now,
                UpdatedAt = now,
            });
            generated++;
        }

        if (generated > 0) await db.SaveChangesAsync(ct);
        return generated;
    }

    private static async Task<int> RunExpirySweepAsync(Store db, DateTimeOffset now, CancellationToken ct)
    {
        var horizon = now.AddDays(30);
        var candidates = await db.NocRecords
            .Where(x => (x.Domain == "warranty" || x.Domain == "license")
                && x.Status != "Archived" && x.Status != "Decommissioned"
                && x.ExpiresAt != null && x.ExpiresAt <= horizon)
            .Take(50)
            .ToListAsync(ct);
        if (candidates.Count == 0) return 0;

        var notified = 0;
        foreach (var item in candidates)
        {
            var meta = ParseMeta(item.MetadataJson);
            var lastNotice = MetaTimestamp(meta, "lastExpiryNoticeAt");
            if (lastNotice.HasValue && now - lastNotice.Value < TimeSpan.FromDays(7))
                continue;

            var daysLeft = item.ExpiresAt.HasValue ? (int)Math.Ceiling((item.ExpiresAt.Value - now).TotalDays) : 0;
            var msg = daysLeft <= 0
                ? $"{item.Domain} '{item.Title}' ({item.Site}) expired on {item.ExpiresAt:yyyy-MM-dd}."
                : $"{item.Domain} '{item.Title}' ({item.Site}) expires in {daysLeft} day(s) ({item.ExpiresAt:yyyy-MM-dd}).";

            meta["lastExpiryNoticeAt"] = now.ToString("O");
            item.MetadataJson = SafeData.Redact(JsonSerializer.SerializeToElement(meta))?.GetRawText();
            if (daysLeft <= 0 && item.Status == "Active") item.Status = "Expired";

            db.NocRecords.Add(new NocRecord
            {
                Id = Guid.NewGuid(),
                Domain = "workflow-run",
                Site = item.Site,
                Title = $"Expiry Reminder: {item.Title}",
                Status = daysLeft <= 0 ? "Failed" : "Completed",
                Owner = "noc-worker",
                Reference = item.Id.ToString(),
                Summary = msg,
                MetadataJson = JsonSerializer.Serialize(new { actionType = "expiry-reminder", domain = item.Domain, daysLeft }),
                CreatedBy = "noc-worker",
                CreatedAt = now,
                UpdatedAt = now,
            });
            notified++;
        }

        if (notified > 0) await db.SaveChangesAsync(ct);
        return notified;
    }
}
