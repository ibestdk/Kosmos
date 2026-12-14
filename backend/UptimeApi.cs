using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class UptimeApi
{
    private const string ConfigLock = "SELECT pg_advisory_xact_lock(712904029)";
    private sealed record Input(string Name, string Url, bool Enabled, int IntervalSeconds, int TimeoutSeconds,
        int ExpectedStatus, int FailuresToAlert, int SuccessesToRecover, int Severity, bool? Headquarters, Guid[]? Probes);
    private sealed record Bucket(DateTimeOffset At, long Passed, long Failed, long Blocked, double? MeanMs);

    internal static void Map(RouteGroupBuilder group)
    {
        group.MapGet("/uptime", List);
        group.MapGet("/uptime/{check:guid}/history", History);
        group.MapPost("/uptime", (Guid id, Input input, Store db, UptimeProbe probe, HttpContext c, CancellationToken ct) =>
            Save(id, null, input, db, probe, c, ct)).RequireAuthorization("Admin");
        group.MapPut("/uptime/{check:guid}", (Guid id, Guid check, Input input, Store db, UptimeProbe probe, HttpContext c, CancellationToken ct) =>
            Save(id, check, input, db, probe, c, ct)).RequireAuthorization("Admin");
        group.MapDelete("/uptime/{check:guid}", Delete).RequireAuthorization("Admin");
        group.MapPost("/uptime/{check:guid}/run", RequestRun).RequireAuthorization("Admin");
    }

    private static async Task<IResult> List(Guid id, Store db, CancellationToken ct)
    {
        var checks = await db.UptimeChecks.AsNoTracking().Where(x => x.ServiceId == id).OrderBy(x => x.Name).ThenBy(x => x.Id).ToListAsync(ct);
        var now = DateTimeOffset.UtcNow;
        var response = new List<object>(checks.Count);
        foreach (var x in checks)
        {
            var locations = await UptimeAlerts.Locations(db, x, now, ct);
            var latest = await db.UptimeResults.Where(r => r.CheckId == x.Id && r.Configuration == x.Configuration && r.ProbeId == null)
                .OrderByDescending(r => r.At).Select(r => new { r.Outcome, r.StatusCode, r.DurationMs, r.CertificateUntil, r.Reason }).FirstOrDefaultAsync(ct);
            response.Add(new
            {
                x.Id, x.Name, x.Url, x.Enabled, x.IntervalSeconds, x.TimeoutSeconds, x.ExpectedStatus, x.Headquarters,
                x.FailuresToAlert, x.SuccessesToRecover, x.Severity, x.State, x.StateSince, x.ConfigBlocked, x.NextAt, x.LastCheckedAt,
                latest, locations, overall = UptimeAlerts.Summary(locations)
            });
        }
        return Results.Ok(response);
    }

    private static async Task<IResult> Save(Guid id, Guid? check, Input input, Store db, UptimeProbe probe, HttpContext c, CancellationToken ct)
    {
        var uri = UptimeProbe.Parse(input.Url);
        var name = SafeData.Text(input.Name?.Trim());
        if (name is null || !Ingestion.Required(name, 100) || name.Any(char.IsControl) || uri is null ||
            input.IntervalSeconds is not (30 or 60 or 120 or 300 or 900) ||
            input.TimeoutSeconds is < 1 or > 15 || input.ExpectedStatus is < 200 or > 599 ||
            input.FailuresToAlert is < 1 or > 10 || input.SuccessesToRecover is < 1 or > 10 || input.Severity is < 1 or > 4 ||
            input.Probes is { Length: > 8 })
            return Results.BadRequest(new { error = "Enter an allowed HTTP/HTTPS URL and valid check settings. Private endpoints require a deployment allowlist." });
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(ConfigLock, ct);
        if (!await db.MonitoredServices.AnyAsync(x => x.Id == id, ct)) return Results.NotFound();
        var row = check.HasValue ? await Locked(db, id, check.Value, ct) : null;
        if (check.HasValue && row is null) return Results.NotFound();
        var creating = row is null;
        if (creating && (await db.UptimeChecks.CountAsync(ct) >= 100 ||
            await db.UptimeChecks.CountAsync(x => x.ServiceId == id, ct) >= 10))
            return Results.Conflict(new { error = "The uptime check limit was reached." });
        var now = DateTimeOffset.UtcNow;
        row ??= new UptimeCheck { Id = Guid.NewGuid(), ServiceId = id };
        var existing = await db.UptimeAgentChecks.Where(x => x.CheckId == row.Id).ToListAsync(ct);
        var ids = (input.Probes ?? existing.Select(x => x.ProbeId).ToArray()).Distinct().ToArray();
        var headquarters = input.Headquarters ?? row.Headquarters;
        if (!headquarters && ids.Length == 0 || headquarters && probe.Target(input.Url) is null ||
            await db.UptimeAgents.CountAsync(x => ids.Contains(x.Id), ct) != ids.Length)
            return Results.BadRequest(new { error = "Select at least one valid probe location. Headquarters needs an allowed target." });
        var reset = creating || row.Url != uri.AbsoluteUri || row.ExpectedStatus != input.ExpectedStatus;
        if (reset || row.Headquarters != headquarters)
        {
            if (reset) row.Configuration = Guid.NewGuid();
            row.State = "Pending";
            row.StateSince = null;
            row.LastCheckedAt = null;
            row.ConfigBlocked = false;
        }
        if (reset || row.Headquarters != headquarters || !existing.Select(x => x.ProbeId).ToHashSet().SetEquals(ids) || row.Enabled != input.Enabled)
            row.AlertState = "Pending";
        row.Headquarters = headquarters;
        db.UptimeAgentChecks.RemoveRange(existing.Where(x => !ids.Contains(x.ProbeId)));
        foreach (var point in existing.Where(x => ids.Contains(x.ProbeId)))
        {
            point.Lease = null; point.LeaseUntil = null; point.NextAt = now; point.Streak = 0;
            if (!reset) continue;
            point.LastCheckedAt = null; point.ConfigBlocked = false; point.State = "Pending";
        }
        db.UptimeAgentChecks.AddRange(ids.Except(existing.Select(x => x.ProbeId))
            .Select(agent => new UptimeAgentCheck { CheckId = row.Id, ProbeId = agent, NextAt = now }));
        row.Name = name;
        row.Url = uri.AbsoluteUri;
        row.Enabled = input.Enabled;
        row.IntervalSeconds = input.IntervalSeconds;
        row.TimeoutSeconds = input.TimeoutSeconds;
        row.ExpectedStatus = input.ExpectedStatus;
        row.FailuresToAlert = input.FailuresToAlert;
        row.SuccessesToRecover = input.SuccessesToRecover;
        row.Severity = input.Severity;
        row.Streak = 0;
        row.NextAt = now;
        row.Lease = null;
        row.LeaseUntil = null;
        if (creating) db.UptimeChecks.Add(row);
        Operations.Record(db, c, "UptimeCheck", row.Id, creating ? "Check created" : "Check updated",
            $"{name} · {uri.GetLeftPart(UriPartial.Authority)} · enabled={row.Enabled}");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Ok(new { row.Id });
    }

    private static async Task<IResult> Delete(Guid id, Guid check, Store db, HttpContext c, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var row = await Locked(db, id, check, ct);
        if (row is null) return Results.NotFound();
        db.UptimeChecks.Remove(row);
        Operations.Record(db, c, "UptimeCheck", check, "Check removed", row.Name);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> RequestRun(Guid id, Guid check, Store db, HttpContext c, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var row = await Locked(db, id, check, ct);
        if (row is null) return Results.NotFound();
        var now = DateTimeOffset.UtcNow;
        var remote = await db.UptimeAgentChecks.Where(x => x.CheckId == check).ToListAsync(ct);
        if (!row.Enabled || row.LeaseUntil > now || row.LastCheckedAt > now.AddSeconds(-15) ||
            remote.Any(x => x.LeaseUntil > now || x.LastCheckedAt > now.AddSeconds(-15)))
            return Results.Conflict(new { error = "Enable the check and wait at least 15 seconds after its last run." });
        row.NextAt = now;
        foreach (var point in remote) point.NextAt = now;
        Operations.Record(db, c, "UptimeCheck", check, "Check run requested", row.Name);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    internal static Task<UptimeCheck?> Locked(Store db, Guid id, Guid check, CancellationToken ct) =>
        db.UptimeChecks.FromSqlInterpolated($"""
            SELECT * FROM "UptimeChecks" WHERE "ServiceId" = {id} AND "Id" = {check} FOR UPDATE
            """).SingleOrDefaultAsync(ct);

    private static async Task<IResult> History(Guid id, Guid check, int? hours, DateTimeOffset? from, DateTimeOffset? until, Guid? probe,
        Store db, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        if (from.HasValue != until.HasValue || until > now || until < now.AddDays(-30)) return Results.BadRequest();
        var end = until?.ToUniversalTime() ?? now;
        var start = from?.ToUniversalTime() ?? end.AddHours(-Math.Clamp(hours ?? 24, 1, 168));
        if (start >= end || start < now.AddDays(-30) || end - start > TimeSpan.FromDays(7)) return Results.BadRequest();
        var row = await db.UptimeChecks.AsNoTracking().SingleOrDefaultAsync(x => x.ServiceId == id && x.Id == check, ct);
        if (row is null) return Results.NotFound();
        if (probe.HasValue && !await db.UptimeAgentChecks.AnyAsync(x => x.CheckId == check && x.ProbeId == probe, ct))
            return Results.NotFound();
        var duration = (end - start).TotalHours;
        var step = duration <= 1 ? 5 : duration <= 24 ? 30 : duration <= 72 ? 120 : 240;
        var seconds = step * 60;
        var buckets = await db.Database.SqlQuery<Bucket>($"""
            SELECT date_bin({seconds} * INTERVAL '1 second', "At", TIMESTAMPTZ 'epoch') AS "At",
                COUNT(*) FILTER (WHERE "Outcome" = 'Passed') AS "Passed",
                COUNT(*) FILTER (WHERE "Outcome" = 'Failed') AS "Failed",
                COUNT(*) FILTER (WHERE "Outcome" = 'Blocked') AS "Blocked",
                (AVG("DurationMs") FILTER (WHERE "Outcome" = 'Passed'))::float8 AS "MeanMs"
            FROM "UptimeResults" WHERE "CheckId" = {row.Id} AND "Configuration" = {row.Configuration}
                AND "ProbeId" IS NOT DISTINCT FROM {probe}::uuid
                AND "At" >= {start} AND "At" < {end}
            GROUP BY 1 ORDER BY 1
            """).ToListAsync(ct);
        var recent = await db.UptimeResults.AsNoTracking().Where(x => x.CheckId == row.Id && x.Configuration == row.Configuration && x.ProbeId == probe &&
                x.At >= start && x.At < end).OrderByDescending(x => x.At).ThenBy(x => x.Id).Take(25)
            .Select(x => new { x.Id, x.At, x.Outcome, x.StatusCode, x.DurationMs, x.CertificateUntil, x.Reason }).ToListAsync(ct);
        return Results.Ok(new { start, end, step, buckets, recent });
    }
}
