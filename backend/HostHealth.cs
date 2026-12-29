using System.Diagnostics;
using System.Globalization;
using System.Net.NetworkInformation;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal sealed record HostHealthPoint(
    DateTimeOffset At,
    double CpuPct,
    double RamPct,
    double DiskPct,
    double NetRxMbps,
    double NetTxMbps);

internal sealed record HostHealthSnapshot(
    DateTimeOffset SampledAtUtc,
    string Hostname,
    string OsDescription,
    int CpuCores,
    double CpuPct,
    double? Load1m,
    double? Load5m,
    double? Load15m,
    double RamUsedGb,
    double RamTotalGb,
    double RamPct,
    double DiskUsedGb,
    double DiskTotalGb,
    double DiskPct,
    string DiskMount,
    double NetRxMbps,
    double NetTxMbps,
    long NetTotalRxBytes,
    long NetTotalTxBytes,
    long UptimeSeconds,
    IReadOnlyList<HostHealthPoint> History);

internal sealed class HostHealthStore
{
    private readonly object _gate = new();
    private readonly Queue<HostHealthPoint> _history = new(64);
    private HostHealthSnapshot? _latest;

    // Previous Linux /proc counters for delta computation
    private long _prevCpuTotal;
    private long _prevCpuIdle;
    private long _prevNetRx;
    private long _prevNetTx;
    private DateTimeOffset _prevSampleAt;
    private TimeSpan _prevProcCpu;

    public HostHealthSnapshot SampleNow()
    {
        var now = DateTimeOffset.UtcNow;
        var cpuPct = ReadCpuPct(now);
        var (load1, load5, load15) = ReadLoadAverage();
        var (ramUsedGb, ramTotalGb, ramPct) = ReadMemory();
        var (diskUsedGb, diskTotalGb, diskPct, diskMount) = ReadDisk();
        var (rxMbps, txMbps, totalRx, totalTx) = ReadNetwork(now);
        var uptimeSec = ReadUptimeSeconds();

        lock (_gate)
        {
            _prevSampleAt = now;
            _history.Enqueue(new HostHealthPoint(now, cpuPct, ramPct, diskPct, rxMbps, txMbps));
            while (_history.Count > 60) _history.Dequeue();

            _latest = new HostHealthSnapshot(
                SampledAtUtc: now,
                Hostname: Environment.MachineName,
                OsDescription: System.Runtime.InteropServices.RuntimeInformation.OSDescription,
                CpuCores: Environment.ProcessorCount,
                CpuPct: cpuPct,
                Load1m: load1,
                Load5m: load5,
                Load15m: load15,
                RamUsedGb: ramUsedGb,
                RamTotalGb: ramTotalGb,
                RamPct: ramPct,
                DiskUsedGb: diskUsedGb,
                DiskTotalGb: diskTotalGb,
                DiskPct: diskPct,
                DiskMount: diskMount,
                NetRxMbps: rxMbps,
                NetTxMbps: txMbps,
                NetTotalRxBytes: totalRx,
                NetTotalTxBytes: totalTx,
                UptimeSeconds: uptimeSec,
                History: [.. _history]);
            return _latest;
        }
    }

    public HostHealthSnapshot GetLatest()
    {
        lock (_gate)
        {
            if (_latest is not null) return _latest;
        }
        return SampleNow();
    }

    private double ReadCpuPct(DateTimeOffset now)
    {
        try
        {
            if (File.Exists("/proc/stat"))
            {
                var line = File.ReadLines("/proc/stat").FirstOrDefault(l => l.StartsWith("cpu ", StringComparison.Ordinal));
                if (line is not null)
                {
                    var parts = line.Split(' ', StringSplitOptions.RemoveEmptyEntries).Skip(1).Select(x => long.TryParse(x, out var v) ? v : 0L).ToArray();
                    if (parts.Length >= 4)
                    {
                        var idle = parts[3] + (parts.Length > 4 ? parts[4] : 0L);
                        var total = parts.Sum();
                        lock (_gate)
                        {
                            var dt = total - _prevCpuTotal;
                            var di = idle - _prevCpuIdle;
                            _prevCpuTotal = total;
                            _prevCpuIdle = idle;
                            if (dt > 0 && _prevSampleAt != default)
                                return Math.Round(Math.Clamp(100.0 * (dt - di) / dt, 0, 100), 1);
                        }
                    }
                }
            }
        }
        catch { /* fallback below */ }

        // Fallback: process CPU %
        try
        {
            var proc = Process.GetCurrentProcess();
            var cur = proc.TotalProcessorTime;
            lock (_gate)
            {
                var elapsedMs = _prevSampleAt == default ? 0 : (now - _prevSampleAt).TotalMilliseconds;
                var deltaMs = (cur - _prevProcCpu).TotalMilliseconds;
                _prevProcCpu = cur;
                if (elapsedMs > 50)
                    return Math.Round(Math.Clamp(100.0 * deltaMs / (elapsedMs * Math.Max(1, Environment.ProcessorCount)), 0, 100), 1);
            }
        }
        catch { /* ignore */ }
        return 0;
    }

    private static (double? L1, double? L5, double? L15) ReadLoadAverage()
    {
        try
        {
            if (File.Exists("/proc/loadavg"))
            {
                var parts = File.ReadAllText("/proc/loadavg").Split(' ', StringSplitOptions.RemoveEmptyEntries);
                if (parts.Length >= 3 &&
                    double.TryParse(parts[0], CultureInfo.InvariantCulture, out var l1) &&
                    double.TryParse(parts[1], CultureInfo.InvariantCulture, out var l5) &&
                    double.TryParse(parts[2], CultureInfo.InvariantCulture, out var l15))
                {
                    return (Math.Round(l1, 2), Math.Round(l5, 2), Math.Round(l15, 2));
                }
            }
        }
        catch { /* non-Linux */ }
        return (null, null, null);
    }

    private static (double UsedGb, double TotalGb, double Pct) ReadMemory()
    {
        try
        {
            if (File.Exists("/proc/meminfo"))
            {
                long totalKb = 0, availKb = 0;
                foreach (var line in File.ReadLines("/proc/meminfo"))
                {
                    if (line.StartsWith("MemTotal:", StringComparison.Ordinal)) totalKb = ParseKb(line);
                    else if (line.StartsWith("MemAvailable:", StringComparison.Ordinal)) availKb = ParseKb(line);
                }
                if (totalKb > 0)
                {
                    var usedKb = Math.Max(0, totalKb - availKb);
                    var totalGb = Math.Round(totalKb / (1024.0 * 1024.0), 2);
                    var usedGb = Math.Round(usedKb / (1024.0 * 1024.0), 2);
                    var pct = Math.Round(100.0 * usedKb / totalKb, 1);
                    return (usedGb, totalGb, pct);
                }
            }
        }
        catch { /* fallback below */ }

        var gcInfo = GC.GetGCMemoryInfo();
        var totalBytes = gcInfo.TotalAvailableMemoryBytes > 0 ? gcInfo.TotalAvailableMemoryBytes : 1024L * 1024 * 1024;
        var usedBytes = Process.GetCurrentProcess().WorkingSet64;
        return (
            Math.Round(usedBytes / (1024.0 * 1024.0 * 1024.0), 2),
            Math.Round(totalBytes / (1024.0 * 1024.0 * 1024.0), 2),
            Math.Round(Math.Clamp(100.0 * usedBytes / totalBytes, 0, 100), 1));
    }

    private static long ParseKb(string line)
    {
        var parts = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return parts.Length >= 2 && long.TryParse(parts[1], out var v) ? v : 0;
    }

    private static (double UsedGb, double TotalGb, double Pct, string Mount) ReadDisk()
    {
        try
        {
            var root = Path.GetPathRoot(AppContext.BaseDirectory) ?? "/";
            var drive = DriveInfo.GetDrives().FirstOrDefault(d => d.IsReady && string.Equals(d.Name, root, StringComparison.OrdinalIgnoreCase))
                        ?? DriveInfo.GetDrives().FirstOrDefault(d => d.IsReady && d.TotalSize > 0);
            if (drive is not null && drive.TotalSize > 0)
            {
                var totalGb = Math.Round(drive.TotalSize / (1024.0 * 1024.0 * 1024.0), 1);
                var usedBytes = Math.Max(0, drive.TotalSize - drive.AvailableFreeSpace);
                var usedGb = Math.Round(usedBytes / (1024.0 * 1024.0 * 1024.0), 1);
                var pct = Math.Round(100.0 * usedBytes / drive.TotalSize, 1);
                return (usedGb, totalGb, pct, drive.Name);
            }
        }
        catch { /* ignore */ }
        return (0, 0, 0, "/");
    }

    private (double RxMbps, double TxMbps, long TotalRx, long TotalTx) ReadNetwork(DateTimeOffset now)
    {
        long totalRx = 0, totalTx = 0;
        var readLinux = false;
        try
        {
            if (File.Exists("/proc/net/dev"))
            {
                foreach (var line in File.ReadLines("/proc/net/dev").Skip(2))
                {
                    var colon = line.IndexOf(':');
                    if (colon < 0) continue;
                    var iface = line[..colon].Trim();
                    if (iface == "lo") continue;
                    var cols = line[(colon + 1)..].Split(' ', StringSplitOptions.RemoveEmptyEntries);
                    if (cols.Length >= 9 && long.TryParse(cols[0], out var rx) && long.TryParse(cols[8], out var tx))
                    {
                        totalRx += rx;
                        totalTx += tx;
                    }
                }
                readLinux = true;
            }
        }
        catch { /* fallback below */ }

        if (!readLinux)
        {
            try
            {
                foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (nic.OperationalStatus != OperationalStatus.Up || nic.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    var stats = nic.GetIPStatistics();
                    totalRx += stats.BytesReceived;
                    totalTx += stats.BytesSent;
                }
            }
            catch { /* ignore */ }
        }

        lock (_gate)
        {
            var elapsedSec = _prevSampleAt == default ? 0 : (now - _prevSampleAt).TotalSeconds;
            var dRx = totalRx >= _prevNetRx ? totalRx - _prevNetRx : 0;
            var dTx = totalTx >= _prevNetTx ? totalTx - _prevNetTx : 0;
            _prevNetRx = totalRx;
            _prevNetTx = totalTx;
            if (elapsedSec > 0.5)
            {
                var rxMbps = Math.Round(dRx * 8.0 / (elapsedSec * 1_000_000.0), 2);
                var txMbps = Math.Round(dTx * 8.0 / (elapsedSec * 1_000_000.0), 2);
                return (rxMbps, txMbps, totalRx, totalTx);
            }
            return (0, 0, totalRx, totalTx);
        }
    }

    private static long ReadUptimeSeconds()
    {
        try
        {
            if (File.Exists("/proc/uptime"))
            {
                var first = File.ReadAllText("/proc/uptime").Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
                if (double.TryParse(first, CultureInfo.InvariantCulture, out var secs)) return (long)secs;
            }
        }
        catch { /* fallback */ }
        return Environment.TickCount64 / 1000;
    }
}

internal sealed class HostHealthSamplerWorker(HostHealthStore store) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            store.SampleNow();
            await Task.Delay(TimeSpan.FromSeconds(10), ct);
        }
    }
}

internal static class HostHealthApi
{
    private sealed record DbFootprintRow(long SizeBytes, int ActiveConnections);

    public static void Map(WebApplication app)
    {
        app.MapGet("/api/v1/overview/host-health", GetHostHealth).RequireAuthorization("Operate");
    }

    private static async Task<IResult> GetHostHealth(HostHealthStore store, Store db, IConfiguration config, CancellationToken ct)
    {
        var snap = store.GetLatest();
        long dbBytes = 0;
        int dbConns = 0;
        try
        {
            var row = await db.Database.SqlQuery<DbFootprintRow>($"""
                SELECT pg_database_size(current_database())::bigint AS "SizeBytes",
                       (SELECT COUNT(*)::int FROM pg_stat_activity WHERE datname = current_database()) AS "ActiveConnections"
                """).SingleOrDefaultAsync(ct);
            if (row is not null)
            {
                dbBytes = row.SizeBytes;
                dbConns = row.ActiveConnections;
            }
        }
        catch { /* non-fatal */ }

        var version = config["KOSMOS_VERSION"] ?? typeof(HostHealthApi).Assembly.GetName().Version?.ToString(3) ?? "0.25.0";

        return Results.Ok(new
        {
            snap.SampledAtUtc,
            snap.Hostname,
            snap.OsDescription,
            kosmosVersion = version,
            snap.CpuCores,
            snap.CpuPct,
            loadAverage = new { m1 = snap.Load1m, m5 = snap.Load5m, m15 = snap.Load15m },
            memory = new { usedGb = snap.RamUsedGb, totalGb = snap.RamTotalGb, pct = snap.RamPct },
            disk = new { usedGb = snap.DiskUsedGb, totalGb = snap.DiskTotalGb, pct = snap.DiskPct, mount = snap.DiskMount },
            network = new { rxMbps = snap.NetRxMbps, txMbps = snap.NetTxMbps, totalRxBytes = snap.NetTotalRxBytes, totalTxBytes = snap.NetTotalTxBytes },
            database = new { sizeMb = Math.Round(dbBytes / (1024.0 * 1024.0), 1), activeConnections = dbConns },
            uptimeSeconds = snap.UptimeSeconds,
            history = snap.History,
        });
    }
}
