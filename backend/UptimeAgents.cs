using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class UptimeAgents
{
    internal const string Route = "/api/v1/ingest/uptime-probe";
    internal sealed record Job(Guid CheckId, Guid Lease, Guid Configuration, string Url, int ExpectedStatus, int TimeoutSeconds);
    internal sealed record Report(JobReference Job, string Outcome, int? StatusCode, int DurationMs, DateTimeOffset? CertificateUntil, string? Reason);
    internal sealed record JobReference(Guid CheckId, Guid Lease, Guid Configuration);
    private sealed record CreateInput(string Name);
    private sealed record ChangeInput(bool Enabled, bool Rotate);

    internal static void Map(WebApplication app)
    {
        var operators = app.MapGroup("/api/v1/uptime-probes").RequireAuthorization("Operate");
        operators.MapGet("", List);
        operators.MapPost("", Create).RequireAuthorization("Admin");
        operators.MapPut("/{id:guid}", Change).RequireAuthorization("Admin");
        var ingress = app.MapGroup(Route).RequireRateLimiting("ingress");
        ingress.MapPost("/poll", Poll);
        ingress.MapPost("/result", Record);
    }

    private static async Task<IResult> List(Store db, CancellationToken ct)
    {
        var cutoff = DateTimeOffset.UtcNow.AddSeconds(-UptimeAlerts.OfflineSeconds);
        return Results.Ok(await db.UptimeAgents.OrderBy(x => x.Name).Select(x => new
        {
            x.Id, x.Name, x.Enabled, x.LastSeen,
            status = !x.Enabled ? "Disabled" : x.LastSeen == null ? "Waiting" : x.LastSeen < cutoff ? "Offline" : "Online"
        }).ToListAsync(ct));
    }

    private static async Task<IResult> Create(CreateInput input, Store db, HttpContext c, CancellationToken ct)
    {
        var name = SafeData.Text(input.Name?.Trim());
        if (name is null || !Ingestion.Required(name, 80) || name.Any(char.IsControl)) return Results.BadRequest();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904030)", ct);
        if (await db.UptimeAgents.CountAsync(ct) >= 30 || await db.UptimeAgents.AnyAsync(x => x.Name == name, ct))
            return Results.Conflict(new { error = "The probe name already exists or the 30-probe limit was reached." });
        var probe = new UptimeAgent { Id = Guid.NewGuid(), Name = name };
        var token = AssignToken(probe);
        db.UptimeAgents.Add(probe);
        Operations.Record(db, c, "UptimeProbe", probe.Id, "Probe created", name);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.Ok(new { probe.Id, token });
    }

    private static async Task<IResult> Change(Guid id, ChangeInput input, Store db, HttpContext c, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var probe = await Lock(db, id, ct);
        if (probe is null) return Results.NotFound();
        var token = input.Rotate ? AssignToken(probe) : null;
        if (input.Rotate || probe.Enabled != input.Enabled)
        {
            probe.LastSeen = null;
            probe.Offline = false;
        }
        probe.Enabled = input.Enabled;
        Operations.Record(db, c, "UptimeProbe", id, input.Rotate ? "Probe credential rotated" : "Probe updated", $"Enabled={probe.Enabled}");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return token is null ? Results.NoContent() : Results.Ok(new { probe.Id, token });
    }

    private static string Hash(string data) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(data)));
    private static string AssignToken(UptimeAgent probe)
    {
        var token = $"{probe.Id:N}.{Convert.ToHexString(RandomNumberGenerator.GetBytes(32))}";
        probe.KeyHash = Hash(token);
        return token;
    }

    private static (Guid Id, string Hash)? Credential(HttpContext c)
    {
        if (!c.Request.IsHttps) return null;
        var header = c.Request.Headers.Authorization.ToString();
        if (header.Length != 104 || !header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)) return null;
        var token = header[7..];
        return token[32] == '.' && Guid.TryParseExact(token[..32], "N", out var id) ? (id, Hash(token)) : null;
    }

    private static bool Matches(UptimeAgent? probe, string hash) => probe is { Enabled: true } &&
        CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(probe.KeyHash), Encoding.ASCII.GetBytes(hash));

    private static Task<UptimeAgent?> Lock(Store db, Guid id, CancellationToken ct) => db.UptimeAgents.FromSqlInterpolated($"""
        SELECT * FROM "UptimeAgents" WHERE "Id" = {id} FOR UPDATE
        """).SingleOrDefaultAsync(ct);

    private static async Task<IResult> Poll(Store db, HttpContext c, CancellationToken ct)
    {
        if (Credential(c) is not { } auth) return Results.Unauthorized();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var probe = await Lock(db, auth.Id, ct);
        if (!Matches(probe, auth.Hash)) return Results.Unauthorized();
        var now = DateTimeOffset.UtcNow;
        if (probe!.LastSeen is null || probe.LastSeen < now.AddSeconds(-UptimeAlerts.OfflineSeconds))
            await db.UptimeAgentChecks.Where(x => x.ProbeId == auth.Id).ExecuteUpdateAsync(setters => setters
                .SetProperty(x => x.LastCheckedAt, (DateTimeOffset?)null).SetProperty(x => x.Streak, 0)
                .SetProperty(x => x.NextAt, now).SetProperty(x => x.Lease, (Guid?)null)
                .SetProperty(x => x.LeaseUntil, (DateTimeOffset?)null), ct);
        probe.LastSeen = now;
        if (probe.Offline)
        {
            probe.Offline = false;
            await QueueAgentNotice(db, probe, now, true, ct);
        }
        var rows = await db.UptimeAgentChecks.FromSqlInterpolated($"""
            SELECT p.* FROM "UptimeAgentChecks" p JOIN "UptimeChecks" c ON p."CheckId" = c."Id"
            WHERE p."ProbeId" = {probe.Id} AND c."Enabled" AND p."NextAt" <= {now}
                AND (p."LeaseUntil" IS NULL OR p."LeaseUntil" <= {now})
            ORDER BY p."NextAt", p."CheckId" LIMIT 1 FOR UPDATE OF p SKIP LOCKED
            """).ToListAsync(ct);
        var point = rows.SingleOrDefault();
        Job? job = null;
        if (point is not null)
        {
            var check = await db.UptimeChecks.AsNoTracking().SingleAsync(x => x.Id == point.CheckId, ct);
            point.Lease = Guid.NewGuid();
            point.LeaseUntil = now.AddSeconds(45);
            job = new(check.Id, point.Lease.Value, check.Configuration, check.Url, check.ExpectedStatus, check.TimeoutSeconds);
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return job is null ? Results.NoContent() : Results.Ok(job);
    }

    private static async Task<IResult> Record(Report input, Store db, HttpContext c, CancellationToken ct)
    {
        if (Credential(c) is not { } auth) return Results.Unauthorized();
        if (input.Job is null || input.Outcome is not ("Passed" or "Failed" or "Blocked") ||
            input.DurationMs is < 0 or > 60_000 || input.StatusCode is < 100 or > 599 ||
            input.Reason is { Length: > 100 }) return Results.BadRequest();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var probe = await Lock(db, auth.Id, ct);
        if (!Matches(probe, auth.Hash)) return Results.Unauthorized();
        var check = await db.UptimeChecks.FromSqlInterpolated($"""
            SELECT * FROM "UptimeChecks" WHERE "Id" = {input.Job.CheckId} FOR UPDATE
            """).SingleOrDefaultAsync(ct);
        if (check is null || !check.Enabled || check.Configuration != input.Job.Configuration) return Results.Conflict();
        var point = await db.UptimeAgentChecks.FromSqlInterpolated($"""
            SELECT * FROM "UptimeAgentChecks" WHERE "CheckId" = {check.Id} AND "ProbeId" = {auth.Id} FOR UPDATE
            """).SingleOrDefaultAsync(ct);
        var now = DateTimeOffset.UtcNow;
        if (point is null || point.Lease != input.Job.Lease || point.LeaseUntil == null || point.LeaseUntil < now ||
            probe!.LastSeen is null) return Results.Conflict();
        if ((input.Outcome == "Passed") != (input.StatusCode == check.ExpectedStatus) ||
            input.Outcome == "Blocked" && input.StatusCode != null) return Results.BadRequest();
        var row = new UptimeResult { Id = Guid.NewGuid(), CheckId = check.Id, ProbeId = auth.Id, Configuration = check.Configuration, At = now,
            Outcome = input.Outcome, StatusCode = input.StatusCode, DurationMs = input.DurationMs,
            CertificateUntil = input.CertificateUntil?.ToUniversalTime(), Reason = SafeData.Text(input.Reason) };
        db.UptimeResults.Add(row);
        point.Lease = null; point.LeaseUntil = null;
        point.LastCheckedAt = now; point.NextAt = now.AddSeconds(check.IntervalSeconds);
        point.ConfigBlocked = input.Outcome == "Blocked";
        (point.State, point.Streak) = UptimeAlerts.Advance(check, point.State, point.Streak, input.Outcome);
        await db.SaveChangesAsync(ct);
        await UptimeAlerts.Queue(db, check, row.Id, now, ct);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    internal static async Task Sweep(IServiceScopeFactory scopes, CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<Store>();
        var now = DateTimeOffset.UtcNow;
        var cutoff = now.AddSeconds(-UptimeAlerts.OfflineSeconds);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var probes = await db.UptimeAgents.FromSqlInterpolated($"""
            SELECT * FROM "UptimeAgents" WHERE "Enabled" AND NOT "Offline" AND "LastSeen" < {cutoff} FOR UPDATE SKIP LOCKED
            """).ToListAsync(ct);
        foreach (var probe in probes)
        {
            probe.Offline = true;
            await QueueAgentNotice(db, probe, now, false, ct);
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
    }

    private static async Task QueueAgentNotice(Store db, UptimeAgent probe, DateTimeOffset now, bool restored, CancellationToken ct)
    {
        var status = restored ? "Probe reconnected" : "Probe disconnected";
        var notice = new OperationsNotice { Key = $"{UptimeWorker.Prefix}probe:{probe.Id:N}:{Guid.NewGuid():N}",
            Kind = $"{status} · {probe.Name}", Message = restored ? "The probe is sending heartbeats again." :
                "The probe stopped polling. Checks from this location are unknown.", At = now, Severity = 3 };
        db.OperationsNotices.Add(notice);
        await Notifications.QueueOperations(db, [notice], ct);
    }
}
