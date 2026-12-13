using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class UptimeCheck
{
    public Guid Id { get; set; }
    public Guid ServiceId { get; set; }
    public string Name { get; set; } = "";
    public string Url { get; set; } = "";
    public bool Enabled { get; set; }
    public int IntervalSeconds { get; set; }
    public int TimeoutSeconds { get; set; }
    public int ExpectedStatus { get; set; }
    public int FailuresToAlert { get; set; }
    public int SuccessesToRecover { get; set; }
    public int Severity { get; set; }
    public Guid Configuration { get; set; }
    public Guid? Lease { get; set; }
    public DateTimeOffset? LeaseUntil { get; set; }
    public DateTimeOffset NextAt { get; set; }
    public string State { get; set; } = "Pending";
    public int Streak { get; set; }
    public DateTimeOffset? LastCheckedAt { get; set; }
    public DateTimeOffset? StateSince { get; set; }
    public bool ConfigBlocked { get; set; }
}

public sealed class UptimeResult
{
    public Guid Id { get; set; }
    public Guid CheckId { get; set; }
    public Guid Configuration { get; set; }
    public DateTimeOffset At { get; set; }
    public string Outcome { get; set; } = "";
    public int? StatusCode { get; set; }
    public int DurationMs { get; set; }
    public DateTimeOffset? CertificateUntil { get; set; }
    public string? Reason { get; set; }
}

public sealed partial class Store
{
    public DbSet<UptimeCheck> UptimeChecks => Set<UptimeCheck>();
    public DbSet<UptimeResult> UptimeResults => Set<UptimeResult>();

    private static void ConfigureUptime(ModelBuilder b)
    {
        b.Entity<UptimeCheck>().HasIndex(x => new { x.Enabled, x.NextAt });
        b.Entity<UptimeCheck>().HasOne<MonitoredService>().WithMany().HasForeignKey(x => x.ServiceId);
        b.Entity<UptimeResult>().HasOne<UptimeCheck>().WithMany().HasForeignKey(x => x.CheckId);
        b.Entity<UptimeResult>().HasIndex(x => new { x.CheckId, x.Configuration, x.At });
        b.Entity<UptimeResult>().HasIndex(x => x.At);
    }
}
