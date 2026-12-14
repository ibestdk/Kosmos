using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal sealed class UptimeWorker(IServiceScopeFactory scopes, UptimeProbe probe, IHubContext<Updates> hub,
    ILogger<UptimeWorker> log) : BackgroundService
{
    internal const string Prefix = "uptime:";

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(3));
        do
        {
            try
            {
                await UptimeAgents.Sweep(scopes, ct);
                var due = await Claim(ct);
                await Parallel.ForEachAsync(due, new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = ct },
                    async (check, token) =>
                    {
                        try
                        {
                            var result = await probe.Check(check, token);
                            if (await Record(check, result, token))
                                await hub.Clients.All.SendAsync("changed", cancellationToken: token);
                        }
                        catch (Exception ex) when (!token.IsCancellationRequested)
                        {
                            log.LogWarning("Uptime check {Id} did not complete ({ErrorType})", check.Id, ex.GetType().Name);
                        }
                    });
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogWarning("Uptime scheduling cycle failed ({ErrorType})", ex.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(ct));
    }

    private async Task<List<UptimeCheck>> Claim(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<Store>();
        var now = DateTimeOffset.UtcNow;
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var rows = await db.UptimeChecks.FromSqlInterpolated($"""
            SELECT * FROM "UptimeChecks"
            WHERE "Enabled" AND "Headquarters" AND "NextAt" <= {now} AND ("LeaseUntil" IS NULL OR "LeaseUntil" <= {now})
            ORDER BY "NextAt", "Id" LIMIT 8 FOR UPDATE SKIP LOCKED
            """).ToListAsync(ct);
        foreach (var row in rows)
        {
            row.Lease = Guid.NewGuid();
            row.LeaseUntil = now.AddMinutes(1);
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return rows;
    }

    private async Task<bool> Record(UptimeCheck claim, UptimeProbe.Result result, CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<Store>();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var row = await UptimeApi.Locked(db, claim.ServiceId, claim.Id, ct);
        if (row is null || !row.Enabled || row.Lease != claim.Lease || row.Configuration != claim.Configuration) return false;
        var now = DateTimeOffset.UtcNow;
        var sample = new UptimeResult { Id = Guid.NewGuid(), CheckId = row.Id, Configuration = row.Configuration,
            At = now, Outcome = result.Outcome, StatusCode = result.StatusCode, DurationMs = result.DurationMs,
            CertificateUntil = result.CertificateUntil, Reason = result.Reason };
        db.UptimeResults.Add(sample);
        row.Lease = null;
        row.LeaseUntil = null;
        row.NextAt = now.AddSeconds(row.IntervalSeconds);
        row.LastCheckedAt = now;
        row.ConfigBlocked = result.Outcome == "Blocked";

        var previous = row.State;
        (row.State, row.Streak) = UptimeAlerts.Advance(row, row.State, row.Streak, sample.Outcome);
        if (row.State != previous) row.StateSince = now;
        await db.SaveChangesAsync(ct);
        var notify = await UptimeAlerts.Queue(db, row, sample.Id, now, ct);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return notify;
    }
}
