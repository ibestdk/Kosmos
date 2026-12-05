using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class NotificationChannel
{
    public Guid Id { get; set; }
    public string Name { get; set; } = "";
    public string Provider { get; set; } = "";
    public string ProtectedConfiguration { get; set; } = "";
    public bool Enabled { get; set; }
    public int MinSeverity { get; set; }
    public string[] Events { get; set; } = [];
    public DateTimeOffset CreatedAt { get; set; }
}

public sealed class NotificationDelivery
{
    public Guid Id { get; set; }
    public Guid ChannelId { get; set; }
    public string EventKey { get; set; } = "";
    public string Kind { get; set; } = "";
    public string Text { get; set; } = "";
    public int Severity { get; set; }
    public Guid? SubjectId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset DueAt { get; set; }
    public int Attempts { get; set; }
    public string Status { get; set; } = "Queued";
    public string? Error { get; set; }
}

public sealed partial class Store
{
    public DbSet<NotificationChannel> NotificationChannels => Set<NotificationChannel>();
    public DbSet<NotificationDelivery> NotificationDeliveries => Set<NotificationDelivery>();

    private static void ConfigureNotifications(ModelBuilder b)
    {
        b.Entity<NotificationDelivery>().HasOne<NotificationChannel>().WithMany().HasForeignKey(x => x.ChannelId);
        b.Entity<NotificationDelivery>().HasIndex(x => new { x.ChannelId, x.EventKey }).IsUnique();
        b.Entity<NotificationDelivery>().HasIndex(x => new { x.Status, x.DueAt });
        b.Entity<NotificationDelivery>().HasIndex(x => x.CreatedAt);
    }
}
