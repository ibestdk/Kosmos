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
            WHERE "Enabled" AND "NextAt" <= {now} AND ("LeaseUntil" IS NULL OR "LeaseUntil" <= {now})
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
        Advance(row, sample.Outcome, now);
        var notify = row.State != previous && (row.State == "Down" || previous == "Down" && row.State == "Up");
        if (notify)
        {
            var service = await db.MonitoredServices.SingleAsync(x => x.Id == row.ServiceId, ct);
            var recovered = row.State == "Up";
            var evidence = "/" + QueryString.Create(new Dictionary<string, string?>
            {
                ["view"] = "operations", ["tab"] = "Service health", ["service"] = service.Id.ToString(), ["uptime"] = row.Id.ToString()
            });
            var detail = sample.StatusCode is int status ? $"HTTP {status} · {sample.DurationMs} ms" : sample.Reason ?? "No HTTP response";
            var notice = new OperationsNotice
            {
                Key = $"{Prefix}{row.Id:N}:{sample.Id:N}", At = now, Severity = row.Severity,
                Kind = $"Uptime {(recovered ? "recovered" : "down")} · {service.Name} / {row.Name}",
                Message = recovered ? $"Check recovered after {row.SuccessesToRecover} consecutive successes. {detail}" :
                    $"Check failed {row.FailuresToAlert} times in a row. {detail}",
                EvidencePath = evidence
            };
            db.OperationsNotices.Add(notice);
            await Notifications.QueueOperations(db, [notice], ct);
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return notify;
    }

    private static void Advance(UptimeCheck check, string outcome, DateTimeOffset now)
    {
        check.Streak = outcome switch
        {
            "Passed" => Math.Max(0, check.Streak) + 1,
            "Failed" => Math.Min(0, check.Streak) - 1,
            _ => 0
        };
        if (check.State != "Down" && check.Streak <= -check.FailuresToAlert)
        {
            check.State = "Down";
            check.StateSince = now;
        }
        else if ((check.State == "Down" && check.Streak >= check.SuccessesToRecover) ||
                 (check.State == "Pending" && outcome == "Passed"))
        {
            check.State = "Up";
            check.StateSince = now;
        }
        check.Streak = Math.Clamp(check.Streak, -check.FailuresToAlert, check.SuccessesToRecover);
    }
}
