using System.Diagnostics;
using System.Globalization;
using System.Net.NetworkInformation;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed record HostHealthPoint(
    DateTimeOffset At,
    double CpuPct,
    double RamPct,
    double DiskPct,
    double NetRxMbps,
    double NetTxMbps,
    double DiskReadMbps,
    double DiskWriteMbps,
    double DiskIops);

public sealed record HostHealthSnapshot(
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
    double DiskReadMbps,
    double DiskWriteMbps,
    double DiskReadIops,
    double DiskWriteIops,
    double NetRxMbps,
    double NetTxMbps,
    long NetTotalRxBytes,
    long NetTotalTxBytes,
    long UptimeSeconds,
    IReadOnlyList<HostHealthPoint> History);

public sealed class HostHealthStore
{
    private readonly object _gate = new();
    private readonly Queue<HostHealthPoint> _history = new(64);
    private HostHealthSnapshot? _latest;

    // Previous Linux /proc counters for delta computation
    private long _prevCpuTotal;
    private long _prevCpuIdle;
    private long _prevNetRx;
    private long _prevNetTx;
    private long _prevDiskReadSectors;
    private long _prevDiskWriteSectors;
    private long _prevDiskReads;
    private long _prevDiskWrites;
    private DateTimeOffset _prevSampleAt;
    private TimeSpan _prevProcCpu;

    public HostHealthSnapshot SampleNow()
    {
        var now = DateTimeOffset.UtcNow;
        var cpuPct = ReadCpuPct(now);
        var (load1, load5, load15) = ReadLoadAverage();
        var (ramUsedGb, ramTotalGb, ramPct) = ReadMemory();
        var (diskUsedGb, diskTotalGb, diskPct, diskMount) = ReadDisk();
        var (diskReadMbps, diskWriteMbps, diskReadIops, diskWriteIops) = ReadDiskIo(now);
        var (rxMbps, txMbps, totalRx, totalTx) = ReadNetwork(now);
        var uptimeSec = ReadUptimeSeconds();

        lock (_gate)
        {
            _prevSampleAt = now;
            _history.Enqueue(new HostHealthPoint(
                now, cpuPct, ramPct, diskPct, rxMbps, txMbps,
                diskReadMbps, diskWriteMbps, Math.Round(diskReadIops + diskWriteIops, 1)));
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
                DiskReadMbps: diskReadMbps,
                DiskWriteMbps: diskWriteMbps,
                DiskReadIops: diskReadIops,
                DiskWriteIops: diskWriteIops,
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

    private (double ReadMbps, double WriteMbps, double ReadIops, double WriteIops) ReadDiskIo(DateTimeOffset now)
    {
        long reads = 0, readSectors = 0, writes = 0, writeSectors = 0;
        try
        {
            if (File.Exists("/proc/diskstats"))
            {
                foreach (var line in File.ReadLines("/proc/diskstats"))
                {
                    var cols = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
                    if (cols.Length < 10) continue;
                    var dev = cols[2];
                    // Include physical / virtual whole disks only (avoid double-counting partitions or loop/ram devices)
                    var isWholeDisk =
                        (dev.StartsWith("sd", StringComparison.Ordinal) && dev.Length == 3) ||
                        (dev.StartsWith("vd", StringComparison.Ordinal) && dev.Length == 3) ||
                        (dev.StartsWith("xvd", StringComparison.Ordinal) && dev.Length == 4) ||
                        (dev.StartsWith("nvme", StringComparison.Ordinal) && !dev.Contains('p'));
                    if (!isWholeDisk) continue;
                    if (long.TryParse(cols[3], out var r) &&
                        long.TryParse(cols[5], out var rs) &&
                        long.TryParse(cols[7], out var w) &&
                        long.TryParse(cols[9], out var ws))
                    {
                        reads += r;
                        readSectors += rs;
                        writes += w;
                        writeSectors += ws;
                    }
                }
            }
        }
        catch { /* non-fatal */ }

        lock (_gate)
        {
            var elapsedSec = _prevSampleAt == default ? 0 : (now - _prevSampleAt).TotalSeconds;
            var dReads = reads >= _prevDiskReads ? reads - _prevDiskReads : 0;
            var dWrites = writes >= _prevDiskWrites ? writes - _prevDiskWrites : 0;
            var dReadSec = readSectors >= _prevDiskReadSectors ? readSectors - _prevDiskReadSectors : 0;
            var dWriteSec = writeSectors >= _prevDiskWriteSectors ? writeSectors - _prevDiskWriteSectors : 0;
            _prevDiskReads = reads;
            _prevDiskWrites = writes;
            _prevDiskReadSectors = readSectors;
            _prevDiskWriteSectors = writeSectors;
            if (elapsedSec > 0.5)
            {
                // Linux /proc/diskstats sectors are 512 bytes each -> MB/s = sectors * 512 / (1024*1024) / sec
                var readMb = Math.Round(dReadSec * 512.0 / (1024.0 * 1024.0 * elapsedSec), 2);
                var writeMb = Math.Round(dWriteSec * 512.0 / (1024.0 * 1024.0 * elapsedSec), 2);
                var rIops = Math.Round(dReads / elapsedSec, 1);
                var wIops = Math.Round(dWrites / elapsedSec, 1);
                return (readMb, writeMb, rIops, wIops);
            }
            return (0, 0, 0, 0);
        }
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
    private sealed record TableSizeRow(string TableName, long TotalBytes, long EstRows);
    private sealed record BucketCountRow(DateTimeOffset Bucket, long Count);
    private sealed record PeakBucketRow(DateTimeOffset Bucket, long Passed, long Blocked, long Total);
    private sealed record RankDomainRow(string Host, string Provider, long Requests, long Errors5xx, long Errors4xx, double AvgMs);
    private sealed record RankNodeRow(string NodeName, string Provider, long Requests, long Errors5xx, double AvgMs);
    private sealed record RankClientRow(string ClientIp, long Requests, long Errors5xx, long Suspicious, double AvgMs);
    private sealed record RankBackendRow(string Service, string BackendAddress, string Provider, long Requests, long Errors5xx, double AvgMs);

    public static void Map(WebApplication app)
    {
        app.MapGet("/api/v1/overview/host-health", GetHostHealth).RequireAuthorization("Operate");
        app.MapGet("/api/v1/overview/host-telemetry", GetHostTelemetry).RequireAuthorization("Operate");
        app.MapGet("/api/v1/overview/firewall-peak", GetFirewallPeak).RequireAuthorization("Operate");
        app.MapGet("/api/v1/overview/ingress-rank", GetIngressRank).RequireAuthorization("Operate");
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

        var version = config["KOSMOS_VERSION"] ?? IngressAgentRunner.AgentVersion;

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
            disk = new
            {
                usedGb = snap.DiskUsedGb,
                totalGb = snap.DiskTotalGb,
                freeGb = Math.Round(Math.Max(0, snap.DiskTotalGb - snap.DiskUsedGb), 1),
                pct = snap.DiskPct,
                mount = snap.DiskMount,
                readMbps = snap.DiskReadMbps,
                writeMbps = snap.DiskWriteMbps,
                readIops = snap.DiskReadIops,
                writeIops = snap.DiskWriteIops,
            },
            network = new
            {
                rxMbps = snap.NetRxMbps,
                txMbps = snap.NetTxMbps,
                totalMbps = Math.Round(snap.NetRxMbps + snap.NetTxMbps, 2),
                totalRxBytes = snap.NetTotalRxBytes,
                totalTxBytes = snap.NetTotalTxBytes,
            },
            database = new { sizeMb = Math.Round(dbBytes / (1024.0 * 1024.0), 1), activeConnections = dbConns },
            uptimeSeconds = snap.UptimeSeconds,
            history = snap.History,
        });
    }

    private static (string Key, int Hours, int StepMinutes) ParseTelemetryWindow(string? raw) =>
        (raw ?? "24h").Trim().ToLowerInvariant() switch
        {
            "1h" => ("1h", 1, 5),
            "2h" => ("2h", 2, 10),
            "4h" => ("4h", 4, 15),
            "8h" => ("8h", 8, 30),
            "12h" => ("12h", 12, 60),
            "24h" => ("24h", 24, 60),
            "7d" => ("7d", 168, 360),
            "14d" => ("14d", 336, 720),
            "30d" => ("30d", 720, 1440),
            _ => ("24h", 24, 60),
        };

    private static async Task<IResult> GetHostTelemetry(
        string? window,
        HostHealthStore store,
        Store db,
        QueryCache cache,
        FirewallRollupService rollups,
        CancellationToken ct)
    {
        var (winKey, hours, stepMinutes) = ParseTelemetryWindow(window);

        var (payload, _) = await cache.GetOrCreateAsync(
            $"overview:host-telemetry:{winKey}",
            async token =>
            {
                var now = DateTimeOffset.UtcNow;
                var start = now.AddHours(-hours);
                var currentHour = FirewallRollupService.TruncateToHour(now);
                var startHour = FirewallRollupService.TruncateToHour(start);

                // Use Rollups for FirewallEvents when step >= 60m and rollups exist, else raw for short windows
                var useRollup = stepMinutes >= 60 && await rollups.IsWindowCoveredAsync(db, startHour, currentHour, token);
                // Even if 14d/30d isn't fully covered back to day 30, still prefer rollups + live hour over scanning 300M raw rows
                var hasAnyRollups = stepMinutes >= 60 && await db.FirewallRollupHours.AsNoTracking().AnyAsync(x => x.BucketHour >= startHour, token);

                List<BucketCountRow> fwBuckets;
                if (useRollup || (hours > 24 && hasAnyRollups))
                {
                    fwBuckets = await db.Database.SqlQuery<BucketCountRow>($"""
                        WITH combined AS (
                            SELECT date_bin({stepMinutes} * INTERVAL '1 minute', "BucketHour", TIMESTAMPTZ 'epoch') AS b, "EventCount" AS c
                            FROM "FirewallHourlyRollups"
                            WHERE "BucketHour" >= {startHour} AND "BucketHour" < {currentHour}
                            UNION ALL
                            SELECT date_bin({stepMinutes} * INTERVAL '1 minute', "ReceivedAt", TIMESTAMPTZ 'epoch') AS b, COUNT(*)::bigint AS c
                            FROM "FirewallEvents"
                            WHERE "ReceivedAt" >= {currentHour} AND "ReceivedAt" <= {now}
                            GROUP BY 1
                        )
                        SELECT b AS "Bucket", SUM(c)::bigint AS "Count"
                        FROM combined
                        GROUP BY 1
                        ORDER BY 1 ASC
                        """).ToListAsync(token);
                }
                else
                {
                    fwBuckets = await db.Database.SqlQuery<BucketCountRow>($"""
                        SELECT date_bin({stepMinutes} * INTERVAL '1 minute', "ReceivedAt", TIMESTAMPTZ 'epoch') AS "Bucket",
                               COUNT(*)::bigint AS "Count"
                        FROM "FirewallEvents"
                        WHERE "ReceivedAt" >= {start} AND "ReceivedAt" <= {now}
                        GROUP BY 1
                        ORDER BY 1 ASC
                        """).ToListAsync(token);
                }

                var ingressBuckets = await db.Database.SqlQuery<BucketCountRow>($"""
                    SELECT date_bin({stepMinutes} * INTERVAL '1 minute', "ReceivedAt", TIMESTAMPTZ 'epoch') AS "Bucket",
                           COUNT(*)::bigint AS "Count"
                    FROM "TrafficTraceEvents"
                    WHERE "ReceivedAt" >= {start} AND "ReceivedAt" <= {now}
                    GROUP BY 1
                    ORDER BY 1 ASC
                    """).ToListAsync(token);

                var netbirdBuckets = await db.Database.SqlQuery<BucketCountRow>($"""
                    SELECT date_bin({stepMinutes} * INTERVAL '1 minute', "ReceivedAt", TIMESTAMPTZ 'epoch') AS "Bucket",
                           COUNT(*)::bigint AS "Count"
                    FROM "NetBirdFlowEvents"
                    WHERE "ReceivedAt" >= {start} AND "ReceivedAt" <= {now}
                    GROUP BY 1
                    ORDER BY 1 ASC
                    """).ToListAsync(token);

                var alertCount = await db.Alerts.AsNoTracking().LongCountAsync(a => a.LastSeen >= start, token);

                var merged = new SortedDictionary<DateTimeOffset, (long Fw, long Ingress, long NetBird)>();
                foreach (var r in fwBuckets) merged[r.Bucket] = (r.Count, 0, 0);
                foreach (var r in ingressBuckets)
                {
                    var cur = merged.GetValueOrDefault(r.Bucket);
                    merged[r.Bucket] = (cur.Fw, cur.Ingress + r.Count, cur.NetBird);
                }
                foreach (var r in netbirdBuckets)
                {
                    var cur = merged.GetValueOrDefault(r.Bucket);
                    merged[r.Bucket] = (cur.Fw, cur.Ingress, cur.NetBird + r.Count);
                }

                var fwTotal = fwBuckets.Sum(x => x.Count);
                var ingressTotal = ingressBuckets.Sum(x => x.Count);
                var nbTotal = netbirdBuckets.Sum(x => x.Count);
                var totalEvents = fwTotal + ingressTotal + nbTotal + alertCount;
                var eventsPerHour = Math.Round((double)totalEvents / Math.Max(1, hours), 1);
                var eventsPerSec = Math.Round((double)totalEvents / Math.Max(1, hours * 3600.0), 2);

                // Disk exhaustion forecast based on real DB footprint + 24h ingestion velocity + active retention policies
                var snap = store.GetLatest();
                var tableSizes = await db.Database.SqlQuery<TableSizeRow>($"""
                    SELECT relname AS "TableName",
                           pg_total_relation_size(relid)::bigint AS "TotalBytes",
                           GREATEST(0, COALESCE(n_live_tup, 0))::bigint AS "EstRows"
                    FROM pg_stat_user_tables
                    WHERE relname IN ('FirewallEvents', 'TrafficTraceEvents', 'NetBirdFlowEvents', 'FirewallHourlyRollups', 'FirewallSourceIpHourly', 'FirewallDestHourly')
                    """).ToListAsync(token);

                var dbTotalBytes = await db.Database.SqlQuery<long>($"""SELECT pg_database_size(current_database())::bigint AS "Value" """).SingleOrDefaultAsync(token);
                var fwTable = tableSizes.FirstOrDefault(x => x.TableName == "FirewallEvents");
                var trTable = tableSizes.FirstOrDefault(x => x.TableName == "TrafficTraceEvents");
                var nbTable = tableSizes.FirstOrDefault(x => x.TableName == "NetBirdFlowEvents");
                var rollupBytes = tableSizes.Where(x => x.TableName.StartsWith("Firewall", StringComparison.Ordinal) && x.TableName != "FirewallEvents").Sum(x => x.TotalBytes);

                // Compute 24h row velocity (always 24h regardless of selected chart window)
                var dayAgo = now.AddHours(-24);
                var dayStartHour = FirewallRollupService.TruncateToHour(dayAgo);
                var fw24h = await rollups.IsWindowCoveredAsync(db, dayStartHour, currentHour, token)
                    ? await db.Database.SqlQuery<long>($"""
                        SELECT (
                            COALESCE((SELECT SUM("EventCount") FROM "FirewallHourlyRollups" WHERE "BucketHour" >= {dayStartHour} AND "BucketHour" < {currentHour}), 0)
                            + COALESCE((SELECT COUNT(*) FROM "FirewallEvents" WHERE "ReceivedAt" >= {currentHour}), 0)
                        )::bigint AS "Value"
                        """).SingleAsync(token)
                    : (hours == 24 ? fwTotal : await db.FirewallEvents.AsNoTracking().LongCountAsync(x => x.ReceivedAt >= dayAgo, token));

                var ingress24h = hours == 24 ? ingressTotal : await db.TrafficTraceEvents.AsNoTracking().LongCountAsync(x => x.ReceivedAt >= dayAgo, token);
                var nb24h = hours == 24 ? nbTotal : await db.NetBirdFlowEvents.AsNoTracking().LongCountAsync(x => x.ReceivedAt >= dayAgo, token);

                var fwBytesPerRow = fwTable is { EstRows: > 1000 } ? (double)fwTable.TotalBytes / fwTable.EstRows : 420.0;
                var trBytesPerRow = trTable is { EstRows: > 100 } ? (double)trTable.TotalBytes / trTable.EstRows : 600.0;
                var nbBytesPerRow = nbTable is { EstRows: > 100 } ? (double)nbTable.TotalBytes / nbTable.EstRows : 750.0;

                const double gib = 1024.0 * 1024.0 * 1024.0;
                var dailyFwGb = (fw24h * fwBytesPerRow) / gib;
                var dailyIngressGb = (ingress24h * trBytesPerRow) / gib;
                var dailyNbGb = (nb24h * nbBytesPerRow) / gib;
                var dailyWriteGb = Math.Round(dailyFwGb + dailyIngressGb + dailyNbGb, 2);

                var fwPassedDays = Math.Clamp(int.TryParse(Environment.GetEnvironmentVariable("FIREWALL_PASSED_RETENTION_DAYS"), out var p1) ? p1 : 3, 1, 365);
                var fwRawDays = Math.Clamp(int.TryParse(Environment.GetEnvironmentVariable("FIREWALL_RAW_RETENTION_DAYS"), out var p2) ? p2 : 14, 1, 365);
                var ingressDays = Math.Clamp(int.TryParse(Environment.GetEnvironmentVariable("INGRESS_LOG_RETENTION_DAYS"), out var p3) ? p3 : 30, 1, 365);
                var nbDays = Math.Clamp(int.TryParse(Environment.GetEnvironmentVariable("NETBIRD_FLOW_RETENTION_DAYS"), out var p4) ? p4 : 30, 1, 365);

                // Weighted steady-state ceiling: ~88% Firewall is Passed (kept fwPassedDays), ~12% Blocked/Other (kept fwRawDays)
                var effectiveFwDays = fwPassedDays * 0.88 + fwRawDays * 0.12;
                var steadyStateDbGb = Math.Round(dailyFwGb * effectiveFwDays + dailyIngressGb * ingressDays + dailyNbGb * nbDays + 0.5, 1);
                var dbTotalGb = Math.Round(dbTotalBytes / gib, 2);
                var nonDbUsedGb = Math.Max(0, snap.DiskUsedGb - dbTotalGb);
                var projectedSteadyDiskGb = Math.Round(nonDbUsedGb + steadyStateDbGb, 1);
                var diskFreeGb = Math.Round(Math.Max(0, snap.DiskTotalGb - snap.DiskUsedGb), 1);

                // Days to full under unretented/gross write rate vs net growth towards ceiling
                var willExceedDisk = snap.DiskTotalGb > 0 && projectedSteadyDiskGb >= snap.DiskTotalGb * 0.92;
                var isShrinkingTowardCeiling = dbTotalGb > steadyStateDbGb * 1.15;
                int? estimatedDaysToFull = null;
                DateTimeOffset? projectedFullAt = null;
                if (dailyWriteGb >= 0.05 && diskFreeGb > 0)
                {
                    var grossDays = (int)Math.Ceiling(diskFreeGb / dailyWriteGb);
                    if (willExceedDisk || snap.DiskPct >= 85)
                    {
                        estimatedDaysToFull = Math.Max(1, grossDays);
                        projectedFullAt = now.AddDays(estimatedDaysToFull.Value);
                    }
                    else if (!isShrinkingTowardCeiling && projectedSteadyDiskGb > snap.DiskUsedGb)
                    {
                        // Show worst-case gross days if retention were ever paused
                        estimatedDaysToFull = grossDays;
                    }
                }

                var steadyPct = snap.DiskTotalGb > 0 ? Math.Round(Math.Clamp(100.0 * projectedSteadyDiskGb / snap.DiskTotalGb, 0, 150), 1) : 0;
                var riskLevel = snap.DiskPct >= 90 || steadyPct >= 95 ? "Critical"
                    : snap.DiskPct >= 80 || steadyPct >= 82 ? "High"
                    : snap.DiskPct >= 65 || steadyPct >= 65 ? "Moderate"
                    : "Low";
                var riskPct = (int)Math.Clamp(Math.Round(Math.Max(snap.DiskPct, steadyPct * 0.9)), 5, 100);

                var verdict = riskLevel switch
                {
                    "Critical" => $"Disk at high exhaustion risk ({snap.DiskPct:0.1}% used). Steady-state target ({projectedSteadyDiskGb:0.1} GiB) approaches or exceeds {snap.DiskTotalGb:0.1} GiB capacity.",
                    "High" => $"Watch disk capacity closely: writing {dailyWriteGb:0.2} GiB/day; steady-state projection is {projectedSteadyDiskGb:0.1} / {snap.DiskTotalGb:0.1} GiB.",
                    _ when isShrinkingTowardCeiling => $"Safe — retention is actively trimming DB ({dbTotalGb:0.1} GiB → ~{steadyStateDbGb:0.1} GiB steady-state). Disk will stabilize around {steadyPct:0.0}%.",
                    _ => $"Safe — at {dailyWriteGb:0.2} GiB/day with active retention ({fwPassedDays}d Passed / {fwRawDays}d Blocked / {ingressDays}d Ingress), disk stabilizes around {projectedSteadyDiskGb:0.1} / {snap.DiskTotalGb:0.1} GiB ({steadyPct:0.0}%).",
                };

                object res = new
                {
                    generatedAt = now,
                    logWrite = new
                    {
                        window = winKey,
                        hours,
                        stepMinutes,
                        totalEvents,
                        eventsPerHour,
                        eventsPerSecond = eventsPerSec,
                        breakdown = new { firewall = fwTotal, ingress = ingressTotal, netbird = nbTotal, alerts = alertCount },
                        buckets = merged.Select(kv => new
                        {
                            at = kv.Key,
                            firewall = kv.Value.Fw,
                            ingress = kv.Value.Ingress,
                            netbird = kv.Value.NetBird,
                            total = kv.Value.Fw + kv.Value.Ingress + kv.Value.NetBird,
                        }).ToArray(),
                    },
                    diskForecast = new
                    {
                        diskUsedGb = snap.DiskUsedGb,
                        diskTotalGb = snap.DiskTotalGb,
                        diskFreeGb,
                        diskPct = snap.DiskPct,
                        dbTotalGb,
                        tables = new
                        {
                            firewallGb = Math.Round((fwTable?.TotalBytes ?? 0) / gib, 2),
                            ingressGb = Math.Round((trTable?.TotalBytes ?? 0) / gib, 2),
                            netbirdGb = Math.Round((nbTable?.TotalBytes ?? 0) / gib, 2),
                            rollupsGb = Math.Round(rollupBytes / gib, 3),
                        },
                        dailyWriteGb,
                        steadyStateDbGb,
                        projectedSteadyDiskGb,
                        steadyStateDiskPct = steadyPct,
                        willFillUp = willExceedDisk,
                        isTrimming = isShrinkingTowardCeiling,
                        estimatedDaysToFull,
                        projectedFullAt,
                        riskLevel,
                        riskPct,
                        retention = new { firewallPassedDays = fwPassedDays, firewallRawDays = fwRawDays, ingressDays, netbirdDays = nbDays },
                        verdict,
                    },
                };
                return (res, totalEvents);
            },
            shouldCache: r => r.totalEvents >= 50,
            ct: ct);

        return Results.Ok(payload);
    }

    private static async Task<IResult> GetFirewallPeak(
        int? hours,
        Store db,
        QueryCache cache,
        FirewallRollupService rollups,
        CancellationToken ct)
    {
        var allowed = new[] { 1, 2, 4, 6, 8, 10, 12, 24 };
        var requested = hours ?? 24;
        var windowHours = allowed.OrderBy(x => Math.Abs(x - requested)).First();
        var stepMinutes = windowHours switch
        {
            <= 2 => 5,
            <= 8 => 15,
            <= 12 => 30,
            _ => 60,
        };

        var (payload, _) = await cache.GetOrCreateAsync(
            $"overview:firewall-peak:{windowHours}",
            async token =>
            {
                var now = DateTimeOffset.UtcNow;
                var start = now.AddHours(-windowHours);
                var (useRollup, rollupStartHour, currentHour) = stepMinutes >= 60
                    ? await rollups.ResolveHybridWindowAsync(db, windowHours, now, token)
                    : (false, default, default);

                List<PeakBucketRow> buckets;
                if (useRollup)
                {
                    buckets = await db.Database.SqlQuery<PeakBucketRow>($"""
                        WITH combined AS (
                            SELECT "BucketHour" AS b,
                                   CASE WHEN "Action" = 'Passed' THEN "EventCount" ELSE 0 END AS p,
                                   CASE WHEN "Action" = 'Blocked' THEN "EventCount" ELSE 0 END AS blk,
                                   "EventCount" AS t
                            FROM "FirewallHourlyRollups"
                            WHERE "Kind" = 'Firewall' AND "Direction" = 'in'
                              AND "BucketHour" >= {rollupStartHour} AND "BucketHour" < {currentHour}
                            UNION ALL
                            SELECT date_bin(INTERVAL '60 minutes', "ReceivedAt", TIMESTAMPTZ 'epoch') AS b,
                                   COUNT(*) FILTER (WHERE "Action" = 'Passed')::bigint AS p,
                                   COUNT(*) FILTER (WHERE "Action" = 'Blocked')::bigint AS blk,
                                   COUNT(*)::bigint AS t
                            FROM "FirewallEvents"
                            WHERE "Kind" = 'Firewall' AND "Direction" = 'in'
                              AND "ReceivedAt" >= {currentHour} AND "ReceivedAt" <= {now}
                            GROUP BY 1
                        )
                        SELECT b AS "Bucket", SUM(p)::bigint AS "Passed", SUM(blk)::bigint AS "Blocked", SUM(t)::bigint AS "Total"
                        FROM combined
                        GROUP BY 1
                        ORDER BY 1 ASC
                        """).ToListAsync(token);
                }
                else
                {
                    buckets = await db.Database.SqlQuery<PeakBucketRow>($"""
                        SELECT date_bin({stepMinutes} * INTERVAL '1 minute', "ReceivedAt", TIMESTAMPTZ 'epoch') AS "Bucket",
                               COUNT(*) FILTER (WHERE "Action" = 'Passed')::bigint AS "Passed",
                               COUNT(*) FILTER (WHERE "Action" = 'Blocked')::bigint AS "Blocked",
                               COUNT(*)::bigint AS "Total"
                        FROM "FirewallEvents"
                        WHERE "Kind" = 'Firewall' AND "Direction" = 'in'
                          AND "ReceivedAt" >= {start} AND "ReceivedAt" <= {now}
                        GROUP BY 1
                        ORDER BY 1 ASC
                        """).ToListAsync(token);
                }

                var totalConn = buckets.Sum(x => x.Total);
                var passedTotal = buckets.Sum(x => x.Passed);
                var blockedTotal = buckets.Sum(x => x.Blocked);
                var peak = buckets.OrderByDescending(x => x.Total).FirstOrDefault();
                var avgPerBucket = buckets.Count > 0 ? Math.Round((double)totalConn / buckets.Count, 1) : 0;

                object res = new
                {
                    hours = windowHours,
                    stepMinutes,
                    totalConnections = totalConn,
                    passedTotal,
                    blockedTotal,
                    blockedRatioPct = totalConn > 0 ? Math.Round(100.0 * blockedTotal / totalConn, 1) : 0,
                    avgPerBucket,
                    peak = peak is null ? null : new
                    {
                        at = peak.Bucket,
                        total = peak.Total,
                        passed = peak.Passed,
                        blocked = peak.Blocked,
                        connPerSec = Math.Round((double)peak.Total / (stepMinutes * 60.0), 1),
                    },
                    buckets = buckets.Select(b => new { at = b.Bucket, passed = b.Passed, blocked = b.Blocked, total = b.Total }).ToArray(),
                };
                return (res, totalConn);
            },
            shouldCache: r => r.totalConn >= 50,
            ct: ct);

        return Results.Ok(payload);
    }

    private static async Task<IResult> GetIngressRank(
        int? hours,
        Store db,
        GeoIp geo,
        QueryCache cache,
        CancellationToken ct)
    {
        var windowHours = Math.Clamp(hours ?? 24, 1, 168);

        var (payload, _) = await cache.GetOrCreateAsync(
            $"overview:ingress-rank:{windowHours}",
            async token =>
            {
                var start = DateTimeOffset.UtcNow.AddHours(-windowHours);

                var topDomains = await db.Database.SqlQuery<RankDomainRow>($"""
                    SELECT "Host",
                           COALESCE(NULLIF(MIN("Provider"), ''), 'traefik') AS "Provider",
                           COUNT(*)::bigint AS "Requests",
                           COUNT(*) FILTER (WHERE "Status" >= 500)::bigint AS "Errors5xx",
                           COUNT(*) FILTER (WHERE "Status" BETWEEN 400 AND 499)::bigint AS "Errors4xx",
                           COALESCE(AVG("DurationMs"), 0)::float8 AS "AvgMs"
                    FROM "TrafficTraceEvents"
                    WHERE "ReceivedAt" >= {start} AND "Host" <> ''
                    GROUP BY "Host"
                    ORDER BY COUNT(*) DESC
                    LIMIT 12
                    """).ToListAsync(token);

                var topNodes = await db.Database.SqlQuery<RankNodeRow>($"""
                    SELECT COALESCE(NULLIF("NodeName", ''), "Provider") AS "NodeName",
                           COALESCE(NULLIF("Provider", ''), 'traefik') AS "Provider",
                           COUNT(*)::bigint AS "Requests",
                           COUNT(*) FILTER (WHERE "Status" >= 500)::bigint AS "Errors5xx",
                           COALESCE(AVG("DurationMs"), 0)::float8 AS "AvgMs"
                    FROM "TrafficTraceEvents"
                    WHERE "ReceivedAt" >= {start}
                    GROUP BY 1, 2
                    ORDER BY COUNT(*) DESC
                    LIMIT 12
                    """).ToListAsync(token);

                var topClients = await db.Database.SqlQuery<RankClientRow>($"""
                    SELECT "ClientIp",
                           COUNT(*)::bigint AS "Requests",
                           COUNT(*) FILTER (WHERE "Status" >= 500)::bigint AS "Errors5xx",
                           COUNT(*) FILTER (WHERE "AttackTag" IS NOT NULL)::bigint AS "Suspicious",
                           COALESCE(AVG("DurationMs"), 0)::float8 AS "AvgMs"
                    FROM "TrafficTraceEvents"
                    WHERE "ReceivedAt" >= {start} AND "ClientIp" <> ''
                    GROUP BY "ClientIp"
                    ORDER BY COUNT(*) DESC
                    LIMIT 12
                    """).ToListAsync(token);

                var topBackends = await db.Database.SqlQuery<RankBackendRow>($"""
                    SELECT COALESCE(NULLIF("Service", ''), "Router") AS "Service",
                           "BackendAddress",
                           COALESCE(NULLIF(MIN("Provider"), ''), 'traefik') AS "Provider",
                           COUNT(*)::bigint AS "Requests",
                           COUNT(*) FILTER (WHERE "Status" >= 500)::bigint AS "Errors5xx",
                           COALESCE(AVG("DurationMs"), 0)::float8 AS "AvgMs"
                    FROM "TrafficTraceEvents"
                    WHERE "ReceivedAt" >= {start} AND ("Service" <> '' OR "BackendAddress" <> '')
                    GROUP BY 1, 2
                    ORDER BY COUNT(*) DESC
                    LIMIT 12
                    """).ToListAsync(token);

                var totalReq = topNodes.Sum(x => x.Requests);
                var total5xx = topNodes.Sum(x => x.Errors5xx);
                var denom = Math.Max(1L, totalReq);

                object res = new
                {
                    hours = windowHours,
                    totalRequests = totalReq,
                    total5xx,
                    topDomains = topDomains.Select((d, i) => new
                    {
                        rank = i + 1,
                        host = d.Host,
                        provider = d.Provider,
                        requests = d.Requests,
                        errors5xx = d.Errors5xx,
                        errors4xx = d.Errors4xx,
                        errorRatePct = d.Requests > 0 ? Math.Round(100.0 * d.Errors5xx / d.Requests, 2) : 0,
                        avgLatencyMs = Math.Round(d.AvgMs, 1),
                        sharePct = Math.Round(100.0 * d.Requests / denom, 1),
                    }).ToArray(),
                    topNodes = topNodes.Select((n, i) => new
                    {
                        rank = i + 1,
                        nodeName = n.NodeName,
                        provider = n.Provider,
                        requests = n.Requests,
                        errors5xx = n.Errors5xx,
                        errorRatePct = n.Requests > 0 ? Math.Round(100.0 * n.Errors5xx / n.Requests, 2) : 0,
                        avgLatencyMs = Math.Round(n.AvgMs, 1),
                        sharePct = Math.Round(100.0 * n.Requests / denom, 1),
                    }).ToArray(),
                    topClients = topClients.Select((c, i) => new
                    {
                        rank = i + 1,
                        clientIp = c.ClientIp,
                        country = TrafficEvidence.ResolveCountry(geo, c.ClientIp),
                        requests = c.Requests,
                        errors5xx = c.Errors5xx,
                        suspicious = c.Suspicious,
                        avgLatencyMs = Math.Round(c.AvgMs, 1),
                        sharePct = Math.Round(100.0 * c.Requests / denom, 1),
                    }).ToArray(),
                    topBackends = topBackends.Select((b, i) => new
                    {
                        rank = i + 1,
                        service = b.Service,
                        backendAddress = b.BackendAddress,
                        provider = b.Provider,
                        requests = b.Requests,
                        errors5xx = b.Errors5xx,
                        avgLatencyMs = Math.Round(b.AvgMs, 1),
                        sharePct = Math.Round(100.0 * b.Requests / denom, 1),
                    }).ToArray(),
                };
                return (res, totalReq);
            },
            shouldCache: r => r.totalReq >= 50,
            ct: ct);

        return Results.Ok(payload);
    }
}
