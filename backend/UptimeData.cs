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
    public bool Headquarters { get; set; } = true;
    public string AlertState { get; set; } = "Pending";
}

public sealed class UptimeResult
{
    public Guid Id { get; set; }
    public Guid CheckId { get; set; }
    public Guid? ProbeId { get; set; }
    public Guid Configuration { get; set; }
    public DateTimeOffset At { get; set; }
    public string Outcome { get; set; } = "";
    public int? StatusCode { get; set; }
    public int DurationMs { get; set; }
    public DateTimeOffset? CertificateUntil { get; set; }
    public string? Reason { get; set; }
}

public sealed class UptimeAgent
{
    public Guid Id { get; set; }
    public string Name { get; set; } = "";
    public string KeyHash { get; set; } = "";
    public bool Enabled { get; set; } = true;
    public DateTimeOffset? LastSeen { get; set; }
    public bool Offline { get; set; }
}

public sealed class UptimeAgentCheck
{
    public Guid CheckId { get; set; }
    public Guid ProbeId { get; set; }
    public DateTimeOffset NextAt { get; set; }
    public Guid? Lease { get; set; }
    public DateTimeOffset? LeaseUntil { get; set; }
    public string State { get; set; } = "Pending";
    public int Streak { get; set; }
    public DateTimeOffset? LastCheckedAt { get; set; }
    public bool ConfigBlocked { get; set; }
}

public sealed partial class Store
{
    public DbSet<UptimeCheck> UptimeChecks => Set<UptimeCheck>();
    public DbSet<UptimeResult> UptimeResults => Set<UptimeResult>();
    public DbSet<UptimeAgent> UptimeAgents => Set<UptimeAgent>();
    public DbSet<UptimeAgentCheck> UptimeAgentChecks => Set<UptimeAgentCheck>();

    private static void ConfigureUptime(ModelBuilder b)
    {
        b.Entity<UptimeCheck>().HasIndex(x => new { x.Enabled, x.NextAt });
        b.Entity<UptimeCheck>().HasOne<MonitoredService>().WithMany().HasForeignKey(x => x.ServiceId);
        b.Entity<UptimeResult>().HasOne<UptimeCheck>().WithMany().HasForeignKey(x => x.CheckId);
        b.Entity<UptimeCheck>().Property(x => x.Headquarters).HasDefaultValue(true).HasSentinel(true);
        b.Entity<UptimeCheck>().Property(x => x.AlertState).HasDefaultValue("Pending");
        b.Entity<UptimeResult>().HasIndex(x => new { x.CheckId, x.Configuration, x.ProbeId, x.At });
        b.Entity<UptimeResult>().HasIndex(x => x.At);
        b.Entity<UptimeAgent>().HasIndex(x => x.Name).IsUnique();
        b.Entity<UptimeAgentCheck>().HasKey(x => new { x.CheckId, x.ProbeId });
        b.Entity<UptimeAgentCheck>().HasIndex(x => new { x.ProbeId, x.NextAt });
        b.Entity<UptimeAgentCheck>().HasOne<UptimeCheck>().WithMany().HasForeignKey(x => x.CheckId);
        b.Entity<UptimeAgentCheck>().HasOne<UptimeAgent>().WithMany().HasForeignKey(x => x.ProbeId);
    }
}
