using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class UptimeAlerts
{
    internal const int OfflineSeconds = 90;
    internal sealed record Location(Guid? Id, string Name, string State, DateTimeOffset? LastCheckedAt);

    internal static string Visible(string state, bool blocked, DateTimeOffset? at, DateTimeOffset stale) =>
        blocked || at == null || at < stale || state == "Pending" ? "Unknown" : state;

    internal static async Task<List<Location>> Locations(Store db, UptimeCheck check, DateTimeOffset now, CancellationToken ct)
    {
        var stale = now.AddSeconds(-(2 * check.IntervalSeconds + 45));
        var list = new List<Location>();
        if (check.Headquarters) list.Add(new(null, "Headquarters",
            Visible(check.State, check.ConfigBlocked, check.LastCheckedAt, stale), check.LastCheckedAt));
        var rows = await db.UptimeAgentChecks.Where(x => x.CheckId == check.Id).Join(db.UptimeAgents,
            x => x.ProbeId, x => x.Id, (x, p) => new { Point = x, p.Name, p.Enabled, p.LastSeen })
            .OrderBy(x => x.Name).ToListAsync(ct);
        foreach (var row in rows)
        {
            var state = !row.Enabled || row.LastSeen is null || row.LastSeen < now.AddSeconds(-OfflineSeconds)
                ? "Unknown" : Visible(row.Point.State, row.Point.ConfigBlocked, row.Point.LastCheckedAt, stale);
            list.Add(new(row.Point.ProbeId, row.Name, state, row.Point.LastCheckedAt));
        }
        return list;
    }

    internal static string Summary(IEnumerable<Location> locations)
    {
        var states = locations.Select(x => x.State).ToArray();
        var down = states.Count(x => x == "Down");
        if (down >= 2) return "Multiple sites down";
        if (states.Length == 0 || states.Contains("Unknown")) return "Unknown";
        return down == 1 ? "One site down" : "Up";
    }

    internal static async Task<bool> Queue(Store db, UptimeCheck check, Guid sampleId, DateTimeOffset now, CancellationToken ct)
    {
        var locations = await Locations(db, check, now, ct);
        var state = Summary(locations);
        var prior = check.AlertState;
        if (state == "Unknown" || state == prior) return false;
        check.AlertState = state;
        if (state == "Up" && prior == "Pending") return false;
        var serviceName = await db.MonitoredServices.Where(x => x.Id == check.ServiceId).Select(x => x.Name).SingleAsync(ct);
        var evidence = "/" + QueryString.Create(new Dictionary<string, string?>
        {
            ["view"] = "operations", ["tab"] = "Service health", ["service"] = check.ServiceId.ToString(),
            ["uptime"] = check.Id.ToString()
        });
        var category = state switch
        {
            "Up" => "Uptime recovered",
            "Multiple sites down" => "Uptime down at multiple sites",
            _ => "Uptime down at one site"
        };
        var notice = new OperationsNotice
        {
            Key = $"{UptimeWorker.Prefix}{check.Id:N}:{sampleId:N}", At = now, Severity = check.Severity,
            Kind = $"{category} · {serviceName} / {check.Name}",
            Message = string.Join(" · ", locations.Select(x => $"{x.Name}: {x.State}")),
            EvidencePath = evidence
        };
        db.OperationsNotices.Add(notice);
        await Notifications.QueueOperations(db, [notice], ct);
        return true;
    }

    internal static (string State, int Streak) Advance(UptimeCheck check, string state, int streak, string outcome)
    {
        streak = outcome switch
        {
            "Passed" => Math.Max(0, streak) + 1,
            "Failed" => Math.Min(0, streak) - 1,
            _ => 0
        };
        if (streak <= -check.FailuresToAlert) state = "Down";
        else if (state == "Down" && streak >= check.SuccessesToRecover || state == "Pending" && outcome == "Passed") state = "Up";
        return (state, Math.Clamp(streak, -check.FailuresToAlert, check.SuccessesToRecover));
    }
}
