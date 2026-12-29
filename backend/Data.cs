using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed partial class Store(DbContextOptions<Store> options) : IdentityDbContext<IdentityUser>(options)
{
    public DbSet<Site> Sites => Set<Site>();
    public DbSet<VulnerabilitySiteGrant> VulnerabilitySiteGrants => Set<VulnerabilitySiteGrant>();
    public DbSet<VulnerabilityStream> VulnerabilityStreams => Set<VulnerabilityStream>();
    public DbSet<VulnerabilityAgentState> VulnerabilityAgentStates => Set<VulnerabilityAgentState>();
    public DbSet<VulnerabilityStagedPage> VulnerabilityStagedPages => Set<VulnerabilityStagedPage>();
    public DbSet<VulnerabilityFinding> VulnerabilityFindings => Set<VulnerabilityFinding>();
    public DbSet<VulnerabilityReceipt> VulnerabilityReceipts => Set<VulnerabilityReceipt>();
    public DbSet<Integration> Integrations => Set<Integration>();
    public DbSet<Delivery> Deliveries => Set<Delivery>();
    public DbSet<Asset> Assets => Set<Asset>();
    public DbSet<AssetIdentity> Identities => Set<AssetIdentity>();
    public DbSet<Metric> Metrics => Set<Metric>();
    public DbSet<Alert> Alerts => Set<Alert>();
    public DbSet<Incident> Incidents => Set<Incident>();
    public DbSet<IncidentFollowUp> IncidentFollowUps => Set<IncidentFollowUp>();
    public DbSet<IncidentAlert> IncidentAlerts => Set<IncidentAlert>();
    public DbSet<IncidentEvidence> IncidentEvidence => Set<IncidentEvidence>();
    public DbSet<Activity> Activities => Set<Activity>();
    public DbSet<OpenRouterPolicy> OpenRouterPolicies => Set<OpenRouterPolicy>();
    public DbSet<Analysis> Analyses => Set<Analysis>();
    public DbSet<Usage> Usage => Set<Usage>();
    public DbSet<Setting> Settings => Set<Setting>();
    public DbSet<DashboardPreference> DashboardPreferences => Set<DashboardPreference>();
    public DbSet<TrafficAssetBinding> TrafficAssetBindings => Set<TrafficAssetBinding>();
    public DbSet<ApplicationTraceEvent> ApplicationTraceEvents => Set<ApplicationTraceEvent>();
    public DbSet<TrafficTraceEvent> TrafficTraceEvents => Set<TrafficTraceEvent>();
    public DbSet<FirewallEvent> FirewallEvents => Set<FirewallEvent>();
    public DbSet<ThreatIndicator> ThreatIndicators => Set<ThreatIndicator>();
    public DbSet<NocRecord> NocRecords => Set<NocRecord>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        base.OnModelCreating(b);
        ConfigureOperations(b);
        ConfigureUptime(b);
        ConfigureNotifications(b);
        ConfigureV0250(b);
        ConfigureRollups(b);
        b.Entity<ThreatIndicator>().HasIndex(x => x.Ip).IsUnique();
        b.Entity<TrafficAssetBinding>().HasIndex(x => new { x.IntegrationId, x.BackendAddress }).IsUnique();
        b.Entity<ApplicationTraceEvent>().HasIndex(x => new { x.IntegrationId, x.EventId }).IsUnique();
        b.Entity<ApplicationTraceEvent>().HasIndex(x => new { x.RequestId, x.ReceivedAt });
        b.Entity<TrafficTraceEvent>().HasIndex(x => new { x.IntegrationId, x.EventId }).IsUnique();
        b.Entity<TrafficTraceEvent>().HasIndex(x => x.ReceivedAt);
        b.Entity<FirewallEvent>().HasIndex(x => x.ReceivedAt);
        b.Entity<FirewallEvent>().HasIndex(x => x.ReceivedAt, "IX_FirewallEvents_ReceivedAt_Brin").HasMethod("brin");
        b.Entity<FirewallEvent>().HasIndex(x => new { x.Kind, x.ReceivedAt });
        b.Entity<FirewallEvent>().HasIndex(x => new { x.SourceIp, x.ReceivedAt }, "IX_FirewallEvents_IpTimeline")
            .IncludeProperties(x => new { x.Kind, x.Firewall, x.OccurredAt, x.Id })
            .IsCreatedConcurrently();
        b.Entity<Site>().HasKey(x => x.Name);
        b.Entity<VulnerabilitySiteGrant>().HasKey(x => new { x.UserId, x.Site });
        b.Entity<VulnerabilitySiteGrant>().HasOne<IdentityUser>().WithMany().HasForeignKey(x => x.UserId);
        b.Entity<VulnerabilitySiteGrant>().HasOne<Site>().WithMany().HasForeignKey(x => x.Site);
        b.Entity<VulnerabilityStream>().HasIndex(x => x.KeyHash).IsUnique();
        b.Entity<VulnerabilityStream>().HasIndex(x => new { x.IntegrationId, x.Active });
        b.Entity<VulnerabilityStream>().HasOne<Integration>().WithMany().HasForeignKey(x => x.IntegrationId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<VulnerabilityAgentState>().HasIndex(x => new { x.StreamId, x.AgentId }).IsUnique();
        b.Entity<VulnerabilityAgentState>().HasIndex(x => new { x.Site, x.AssetId });
        b.Entity<VulnerabilityAgentState>().HasOne<VulnerabilityStream>().WithMany().HasForeignKey(x => x.StreamId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<VulnerabilityAgentState>().HasOne<Asset>().WithMany().HasForeignKey(x => x.AssetId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<VulnerabilityStagedPage>().HasIndex(x => new { x.StreamId, x.AgentId, x.SnapshotId, x.PageNumber }).IsUnique();
        b.Entity<VulnerabilityStagedPage>().HasIndex(x => x.ExpiresAt);
        b.Entity<VulnerabilityStagedPage>().HasOne<VulnerabilityStream>().WithMany().HasForeignKey(x => x.StreamId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<VulnerabilityFinding>().HasIndex(x => new { x.AgentStateId, x.ProviderDocumentId }).IsUnique();
        b.Entity<VulnerabilityFinding>().HasIndex(x => new { x.Site, x.Severity, x.AssetId });
        b.Entity<VulnerabilityFinding>().HasIndex(x => new { x.AssetId, x.VulnerabilityId });
        b.Entity<VulnerabilityFinding>().HasOne<VulnerabilityAgentState>().WithMany().HasForeignKey(x => x.AgentStateId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<VulnerabilityReceipt>().HasIndex(x => new { x.AgentStateId, x.SnapshotId }).IsUnique();
        b.Entity<VulnerabilityReceipt>().HasIndex(x => new { x.AgentStateId, x.Generation, x.Sequence }).IsUnique();
        b.Entity<VulnerabilityReceipt>().HasOne<VulnerabilityAgentState>().WithMany().HasForeignKey(x => x.AgentStateId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<Integration>().HasIndex(x => x.KeyHash).IsUnique();
        b.Entity<Delivery>().HasIndex(x => new { x.IntegrationId, x.ExternalEventId, x.EventType }).IsUnique();
        b.Entity<Delivery>().HasIndex(x => new { x.State, x.DueAt });
        b.Entity<AssetIdentity>().HasIndex(x => new { x.Site, x.Source, x.Instance, x.ExternalId }).IsUnique();
        b.Entity<Asset>().HasIndex(x => new { x.Site, x.LastSeen });
        b.Entity<Alert>().HasIndex(x => new { x.IdentityId, x.GroupKey, x.LastSeen });
        b.Entity<Alert>().HasIndex(x => new { x.SourceStatus, x.Severity, x.LastSeen });
        b.Entity<Alert>().HasIndex(x => x.LastSeen);
        b.Entity<Metric>().HasIndex(x => new { x.AssetId, x.OccurredAt });
        b.Entity<IncidentAlert>().HasKey(x => new { x.IncidentId, x.AlertId });
        b.Entity<IncidentAlert>().HasIndex(x => x.AlertId);
        b.Entity<IncidentAlert>().HasOne<Incident>().WithMany().HasForeignKey(x => x.IncidentId);
        b.Entity<IncidentAlert>().HasOne<Alert>().WithMany().HasForeignKey(x => x.AlertId);
        b.Entity<IncidentEvidence>().HasKey(x => new { x.IncidentId, x.Source, x.EventId });
        b.Entity<IncidentEvidence>().HasOne<Incident>().WithMany().HasForeignKey(x => x.IncidentId);
        b.Entity<IncidentFollowUp>().HasOne<Incident>().WithMany().HasForeignKey(x => x.IncidentId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<IncidentFollowUp>().HasIndex(x => new { x.IncidentId, x.Status });
        b.Entity<IncidentFollowUp>().HasIndex(x => new { x.OwnerUsername, x.Status, x.DueAt });
        b.Entity<Activity>().HasIndex(x => new { x.Entity, x.EntityId, x.At });
        b.Entity<Activity>().HasIndex(x => new { x.Entity, x.At, x.Id });
        b.Entity<Activity>().HasIndex(x => new { x.Entity, x.IpAddress, x.At });
        b.Entity<Analysis>().HasIndex(x => new { x.IncidentId, x.CacheKey }).IsUnique();
        b.Entity<OpenRouterPolicy>().Property(x => x.Id).ValueGeneratedNever();
        b.Entity<Usage>().HasIndex(x => x.At);
        b.Entity<Setting>().HasKey(x => x.Key);
        b.Entity<DashboardPreference>().HasKey(x => x.UserId);
        b.Entity<DashboardPreference>().HasOne<IdentityUser>().WithOne()
            .HasForeignKey<DashboardPreference>(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<Alert>().HasIndex(x => new { x.Source, x.LastSeen });
        b.Entity<NocRecord>().HasIndex(x => new { x.Domain, x.Site, x.UpdatedAt });
        b.Entity<NocRecord>().HasIndex(x => new { x.Domain, x.Status });
    }
}

public sealed class Site
{
    public string Name { get; set; } = "";
    public string Environment { get; set; } = "";
}

public sealed class Integration
{
    public Guid Id { get; set; }
    public string Name { get; set; } = "";
    public string Source { get; set; } = "";
    public string Instance { get; set; } = "";
    public string Site { get; set; } = "";
    public string Environment { get; set; } = "";
    public string? SourceBaseUrl { get; set; }
    public string? KeyHash { get; set; }
    public bool Demo { get; set; }
    public DateTimeOffset? LastReceived { get; set; }
    public DateTimeOffset? LastProcessed { get; set; }
}

public sealed class Delivery
{
    public Guid Id { get; set; }
    public Guid IntegrationId { get; set; }
    public string ExternalEventId { get; set; } = "";
    public string EventType { get; set; } = "";
    public string Payload { get; set; } = "";
    public DateTimeOffset OccurredAt { get; set; }
    public DateTimeOffset ReceivedAt { get; set; }
    public DateTimeOffset DueAt { get; set; }
    public string State { get; set; } = "Queued";
    public int Attempts { get; set; }
    public string? Error { get; set; }
    public Guid? AlertId { get; set; }
    public Guid? AssetId { get; set; }
}

public sealed class Asset
{
    public Guid Id { get; set; }
    public string Name { get; set; } = "";
    public string Site { get; set; } = "";
    public string Environment { get; set; } = "";
    public string? Group { get; set; }
    public string[] Tags { get; set; } = [];
    public bool Demo { get; set; }
    public string Status { get; set; } = "Unknown";
    public DateTimeOffset? StatusAt { get; set; }
    public DateTimeOffset LastSeen { get; set; }
}

public sealed class AssetIdentity
{
    public Guid Id { get; set; }
    public Guid AssetId { get; set; }
    public string Site { get; set; } = "";
    public string Source { get; set; } = "";
    public string Instance { get; set; } = "";
    public string ExternalId { get; set; } = "";
}

public sealed class Metric
{
    public Guid Id { get; set; }
    public Guid AssetId { get; set; }
    public DateTimeOffset OccurredAt { get; set; }
    public double? Cpu { get; set; }
    public double? Ram { get; set; }
    public double? Disk { get; set; }
    public double? NetworkBps { get; set; }
    public double? LatencyMs { get; set; }
    public double? PacketLossPct { get; set; }
    public string? Probe { get; set; }
    public string? Target { get; set; }
    public string? SourceKey { get; set; }
}

public sealed class Alert
{
    public Guid Id { get; set; }
    public Guid IdentityId { get; set; }
    public Guid AssetId { get; set; }
    public bool Demo { get; set; }
    public string Source { get; set; } = "";
    public string Site { get; set; } = "";
    public string GroupKey { get; set; } = "";
    public string GroupingReason { get; set; } = "";
    public string Title { get; set; } = "";
    public string? Description { get; set; }
    public string OriginalSeverity { get; set; } = "";
    public int Severity { get; set; }
    public string SourceStatus { get; set; } = "Unknown";
    public string TeamStatus { get; set; } = "New";
    public string? Owner { get; set; }
    public string? RuleId { get; set; }
    public int? RuleLevel { get; set; }
    public string? Agent { get; set; }
    public string? SourceIp { get; set; }
    public string? DestinationIp { get; set; }
    public string[] Mitre { get; set; } = [];
    public string? SourceUrl { get; set; }
    public DateTimeOffset FirstSeen { get; set; }
    public DateTimeOffset LastSeen { get; set; }
    public DateTimeOffset StateAt { get; set; }
    public int Occurrences { get; set; }
}

public sealed class Incident
{
    public Guid Id { get; set; }
    public string Title { get; set; } = "";
    public string? Description { get; set; }
    public int Priority { get; set; }
    public string Status { get; set; } = "Open";
    public string? Owner { get; set; }
    public string? Resolution { get; set; }
    public bool Demo { get; set; }
    public DateTimeOffset OpenedAt { get; set; }
    public DateTimeOffset? ClosedAt { get; set; }
    public DateTimeOffset? DutyDueAt { get; set; }
    public DateTimeOffset? DutyEscalatedAt { get; set; }
    public string? DutyEscalation { get; set; }
    public DateTimeOffset? AcknowledgedAt { get; set; }
    public string? AcknowledgedBy { get; set; }
    public string[] Checklist { get; set; } = [];
    public Guid? ReviewedAnalysisId { get; set; }
    public string? AnalysisDecision { get; set; }
    public string? AnalysisReviewedBy { get; set; }
    public string ReviewState { get; set; } = "None";
    public DateTimeOffset? ReviewRequestedAt { get; set; }
    public DateTimeOffset? ReviewCompletedAt { get; set; }
    public string? ReviewedBy { get; set; }
}

public sealed class IncidentFollowUp
{
    public Guid Id { get; set; }
    public Guid IncidentId { get; set; }
    public string Title { get; set; } = "";
    public string? OwnerUsername { get; set; }
    public DateTimeOffset? DueAt { get; set; }
    public string Status { get; set; } = "Open";
    public string CreatedBy { get; set; } = "";
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
    public DateTimeOffset? CompletedAt { get; set; }
}

public sealed class IncidentAlert
{
    public Guid IncidentId { get; set; }
    public Guid AlertId { get; set; }
}

public sealed class Activity
{
    public long Id { get; set; }
    public string Entity { get; set; } = "";
    public string EntityId { get; set; } = "";
    public string Actor { get; set; } = "";
    public string? ActorId { get; set; }
    public string? IpAddress { get; set; }
    public string? Country { get; set; }
    public string? Region { get; set; }
    public string? City { get; set; }
    public long? Asn { get; set; }
    public string? Network { get; set; }
    public string? UserAgent { get; set; }
    public string? Platform { get; set; }
    public string? DeviceName { get; set; }
    public string? DeviceSource { get; set; }
    public string? VpnType { get; set; }
    public string? VpnUsername { get; set; }
    public string? VpnCommonName { get; set; }
    public string? VpnInstance { get; set; }
    public string? VpnPeerIp { get; set; }
    public string? RequestId { get; set; }
    public string? AuthenticationMethod { get; set; }
    public string? Outcome { get; set; }
    public string? ProviderSubject { get; set; }
    public string? Issuer { get; set; }
    public string? Assurance { get; set; }
    public string? AuthenticationFactors { get; set; }
    public string? Role { get; set; }
    public string Action { get; set; } = "";
    public string? Detail { get; set; }
    public DateTimeOffset At { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class Analysis
{
    public Guid Id { get; set; }
    public Guid IncidentId { get; set; }
    public string CacheKey { get; set; } = "";
    public string? PolicyKey { get; set; }
    public string Model { get; set; } = "";
    public string State { get; set; } = "Queued";
    public string Context { get; set; } = "";
    public string? Result { get; set; }
    public string? Error { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

public sealed class Usage
{
    public long Id { get; set; }
    public Guid AnalysisId { get; set; }
    public string Model { get; set; } = "";
    public DateTimeOffset At { get; set; }
    public decimal? Cost { get; set; }
    public decimal ReservedCost { get; set; }
    public string? PriceSource { get; set; }
    public int? InputTokens { get; set; }
    public int? OutputTokens { get; set; }
}

public sealed class Setting
{
    public string Key { get; set; } = "";
    public string Value { get; set; } = "";
}

public sealed class NocRecord
{
    public Guid Id { get; set; }
    public string Domain { get; set; } = "";
    public string Site { get; set; } = "";
    public string Title { get; set; } = "";
    public string Status { get; set; } = "Active";
    public string? Owner { get; set; }
    public string? Reference { get; set; }
    public string? Summary { get; set; }
    public DateTimeOffset? EffectiveAt { get; set; }
    public DateTimeOffset? ExpiresAt { get; set; }
    public string? MetadataJson { get; set; }
    public string CreatedBy { get; set; } = "";
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}
