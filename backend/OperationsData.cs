using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class DutyHour
{
    public int Hour { get; set; }
    public string Primary { get; set; } = "";
    public string Escalation { get; set; } = "";
    public int EscalateAfter { get; set; }
}

public sealed class OperationsNotice
{
    public string Key { get; set; } = "";
    public string Kind { get; set; } = "";
    public string Message { get; set; } = "";
    public string? Recipient { get; set; }
    public Guid? IncidentId { get; set; }
    public DateTimeOffset At { get; set; }
    public DateTimeOffset? ForwardedAt { get; set; }
    public string? EvidencePath { get; set; }
    public int? Severity { get; set; }
}

public sealed class MonitoredService
{
    public Guid Id { get; set; }
    public string Name { get; set; } = "";
    public string Site { get; set; } = "";
    public decimal Target { get; set; }
    public string? Owner { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

public sealed class ServiceDependency
{
    public Guid ServiceId { get; set; }
    public Guid AssetId { get; set; }
}

public sealed class ServiceProxyBackend
{
    public Guid ServiceId { get; set; }
    public string Firewall { get; set; } = "";
    public string Backend { get; set; } = "";
}

public sealed class ServiceMinute
{
    public Guid ServiceId { get; set; }
    public DateTimeOffset At { get; set; }
    public string Status { get; set; } = "";
}

public sealed class AuditReceipt
{
    public long ActivityId { get; set; }
    public DateTimeOffset At { get; set; }
}

public sealed partial class Store
{
    public DbSet<DutyHour> DutyHours => Set<DutyHour>();
    public DbSet<OperationsNotice> OperationsNotices => Set<OperationsNotice>();
    public DbSet<NetworkRule> NetworkRules => Set<NetworkRule>();
    public DbSet<MonitoredService> MonitoredServices => Set<MonitoredService>();
    public DbSet<ServiceDependency> ServiceDependencies => Set<ServiceDependency>();
    public DbSet<ServiceProxyBackend> ServiceProxyBackends => Set<ServiceProxyBackend>();
    public DbSet<ServiceMinute> ServiceMinutes => Set<ServiceMinute>();
    public DbSet<AuditReceipt> AuditReceipts => Set<AuditReceipt>();

    private static void ConfigureOperations(ModelBuilder b)
    {
        b.Entity<DutyHour>().HasKey(x => x.Hour);
        b.Entity<DutyHour>().Property(x => x.Hour).ValueGeneratedNever();
        b.Entity<OperationsNotice>().HasKey(x => x.Key);
        b.Entity<OperationsNotice>().HasIndex(x => x.At);
        b.Entity<OperationsNotice>().HasIndex(x => new { x.ForwardedAt, x.At });
        b.Entity<OperationsNotice>().HasOne<Incident>().WithMany().HasForeignKey(x => x.IncidentId);
        b.Entity<MonitoredService>().HasIndex(x => new { x.Site, x.Name }).IsUnique();
        b.Entity<MonitoredService>().HasOne<Site>().WithMany().HasForeignKey(x => x.Site);
        b.Entity<ServiceDependency>().HasKey(x => new { x.ServiceId, x.AssetId });
        b.Entity<ServiceDependency>().HasOne<MonitoredService>().WithMany().HasForeignKey(x => x.ServiceId);
        b.Entity<ServiceDependency>().HasOne<Asset>().WithMany().HasForeignKey(x => x.AssetId);
        b.Entity<ServiceProxyBackend>().HasKey(x => new { x.ServiceId, x.Firewall, x.Backend });
        b.Entity<ServiceProxyBackend>().HasIndex(x => new { x.Firewall, x.Backend });
        b.Entity<ServiceProxyBackend>().HasOne<MonitoredService>().WithMany().HasForeignKey(x => x.ServiceId);
        b.Entity<ServiceMinute>().HasKey(x => new { x.ServiceId, x.At });
        b.Entity<ServiceMinute>().HasIndex(x => x.At);
        b.Entity<ServiceMinute>().HasOne<MonitoredService>().WithMany().HasForeignKey(x => x.ServiceId);
        b.Entity<AuditReceipt>().HasKey(x => x.ActivityId);
        b.Entity<AuditReceipt>().HasOne<Activity>().WithOne().HasForeignKey<AuditReceipt>(x => x.ActivityId);
        b.Entity<Alert>().HasIndex(x => new { x.AssetId, x.Source, x.LastSeen });
    }
}
