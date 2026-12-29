using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class IngressNode
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public Guid IntegrationId { get; set; }
    public string Site { get; set; } = "";
    public string Provider { get; set; } = "traefik"; // traefik | npm | k3s
    public string NodeName { get; set; } = "";
    public string ClusterGroup { get; set; } = "default";
    public string DriftMode { get; set; } = "ActiveActive"; // ActiveActive | SplitRole
    public string Version { get; set; } = "";
    public string AgentVersion { get; set; } = "";
    public string Status { get; set; } = "Online"; // Online | Degraded | Offline
    public DateTimeOffset LastHeartbeatAt { get; set; }
    public DateTimeOffset? LastSnapshotAt { get; set; }
    public string ConfigHash { get; set; } = "";
    public string FileTreeHash { get; set; } = "";
    public int RouteCount { get; set; }
    public int ServiceCount { get; set; }
    public int MiddlewareCount { get; set; }
    public int FileCount { get; set; }
    public int ErrorCount { get; set; }
    public int WarningCount { get; set; }
    public long SpoolBytes { get; set; }
    public long DroppedEvents { get; set; }
    public string SummaryJson { get; set; } = "{}";
}

public sealed class IngressRoute
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public Guid NodeId { get; set; }
    public string Provider { get; set; } = "traefik";
    public string RouteKey { get; set; } = "";
    public string Name { get; set; } = "";
    public string ProjectGroup { get; set; } = "";
    public string SourceFile { get; set; } = "";
    public string Protocol { get; set; } = "http"; // http | tcp | udp
    public string[] Domains { get; set; } = [];
    public string Rule { get; set; } = "";
    public string[] EntryPoints { get; set; } = [];
    public string ServiceName { get; set; } = "";
    public string[] BackendTargets { get; set; } = [];
    public string[] Middlewares { get; set; } = [];
    public bool TlsEnabled { get; set; }
    public string CertResolver { get; set; } = "";
    public DateTimeOffset? CertExpiresAt { get; set; }
    public string Status { get; set; } = "Enabled"; // Enabled | Warning | Error | Disabled
    public string[] Errors { get; set; } = [];
    public string[] Warnings { get; set; } = [];
    public int? ReadyEndpoints { get; set; }
    public int? TotalEndpoints { get; set; }
    public string ConfigHash { get; set; } = "";
    public DateTimeOffset UpdatedAt { get; set; }
}

public sealed class IngressConfigFile
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public Guid NodeId { get; set; }
    public string RelativePath { get; set; } = "";
    public string ProjectGroup { get; set; } = "";
    public string Sha256 { get; set; } = "";
    public long SizeBytes { get; set; }
    public bool IsBackupStray { get; set; }
    public bool SyntaxValid { get; set; } = true;
    public string? SyntaxError { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

public sealed class IngressAuditFinding
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public string Site { get; set; } = "";
    public string Provider { get; set; } = "";
    public string ClusterGroup { get; set; } = "";
    public Guid? NodeId { get; set; }
    public string NodeName { get; set; } = "";
    public string RouteKey { get; set; } = "";
    public string RuleCode { get; set; } = "";
    public string Severity { get; set; } = "Medium"; // Critical | High | Medium | Low | Info
    public string Title { get; set; } = "";
    public string Detail { get; set; } = "";
    public string Fingerprint { get; set; } = "";
    public DateTimeOffset FirstSeenAt { get; set; }
    public DateTimeOffset LastSeenAt { get; set; }
    public DateTimeOffset? ResolvedAt { get; set; }
}

public sealed class NetBirdPeerDirectoryEntry
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public string Site { get; set; } = "";
    public string PeerId { get; set; } = "";
    public string Name { get; set; } = "";
    public string OverlayIp { get; set; } = "";
    public string? UserId { get; set; }
    public string? UserEmail { get; set; }
    public string? UserName { get; set; }
    public string Role { get; set; } = "Endpoint"; // Endpoint | Routing peer | Unbound router
    public string Os { get; set; } = "";
    public string Version { get; set; } = "";
    public bool Connected { get; set; }
    public string[] Groups { get; set; } = [];
    public DateTimeOffset? LastSeenAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

public sealed class NetBirdResourceEntry
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public string Site { get; set; } = "";
    public string NetworkName { get; set; } = "";
    public string ResourceName { get; set; } = "";
    public string Address { get; set; } = "";
    public string Scope { get; set; } = "Internal"; // Internal | External
    public bool Enabled { get; set; } = true;
    public string[] Groups { get; set; } = [];
    public string[] Routers { get; set; } = [];
    public DateTimeOffset UpdatedAt { get; set; }
}

public sealed class NetBirdResourceDnsCacheEntry
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public string Domain { get; set; } = "";
    public string ResolvedIp { get; set; } = "";
    public string ResourceName { get; set; } = "";
    public string NetworkName { get; set; } = "";
    public string Scope { get; set; } = "External";
    public DateTimeOffset FirstSeenAt { get; set; }
    public DateTimeOffset LastSeenAt { get; set; }
}

public sealed class NetBirdFlowEvent
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public Guid? IntegrationId { get; set; }
    public string EventId { get; set; } = "";
    public string Site { get; set; } = "";
    public string RouterName { get; set; } = "";
    public DateTimeOffset OccurredAt { get; set; }
    public DateTimeOffset ReceivedAt { get; set; }
    public string SourcePeerIp { get; set; } = "";
    public int? SourcePort { get; set; }
    public string? NatSourceIp { get; set; }
    public int? NatSourcePort { get; set; }
    public string DestinationIp { get; set; } = "";
    public int? DestinationPort { get; set; }
    public string Protocol { get; set; } = "tcp";
    public string DestinationScope { get; set; } = "Internal"; // Internal | External | Overlay
    public string? MatchedResource { get; set; }
    public string? PeerId { get; set; }
    public string? PeerName { get; set; }
    public string? UserEmail { get; set; }
    public string? UserName { get; set; }
    public string[] PeerGroups { get; set; } = [];
    public long BytesSent { get; set; }
    public long BytesReceived { get; set; }
    public double DurationMs { get; set; }
    public string Action { get; set; } = "Allowed"; // Allowed | Blocked | Observed
    public string SourceKind { get; set; } = "conntrack"; // conntrack | opnsense-wt0
    public string? AnomalyTag { get; set; }
}

public sealed class NetBirdManagementEvent
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public string Site { get; set; } = "";
    public string ExternalId { get; set; } = "";
    public DateTimeOffset OccurredAt { get; set; }
    public string ActivityCode { get; set; } = "";
    public string ActivityName { get; set; } = "";
    public string? InitiatorEmail { get; set; }
    public string? InitiatorName { get; set; }
    public string? TargetName { get; set; }
    public string Detail { get; set; } = "";
}

public sealed class Iso27001Attestation
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
    public string ControlFamily { get; set; } = ""; // e.g. A.5.15, A.8.13, A.8.15
    public string Title { get; set; } = "";
    public string Status { get; set; } = "Verified"; // Verified | Exception | Planned
    public string? Notes { get; set; }
    public string? EvidenceHash { get; set; }
    public string AttestedBy { get; set; } = "";
    public DateTimeOffset AttestedAt { get; set; }
    public DateTimeOffset? NextReviewDueAt { get; set; }
}

public sealed partial class Store
{
    public DbSet<IngressNode> IngressNodes => Set<IngressNode>();
    public DbSet<IngressRoute> IngressRoutes => Set<IngressRoute>();
    public DbSet<IngressConfigFile> IngressConfigFiles => Set<IngressConfigFile>();
    public DbSet<IngressAuditFinding> IngressAuditFindings => Set<IngressAuditFinding>();
    public DbSet<NetBirdPeerDirectoryEntry> NetBirdPeerDirectory => Set<NetBirdPeerDirectoryEntry>();
    public DbSet<NetBirdResourceEntry> NetBirdResources => Set<NetBirdResourceEntry>();
    public DbSet<NetBirdResourceDnsCacheEntry> NetBirdResourceDnsCache => Set<NetBirdResourceDnsCacheEntry>();
    public DbSet<NetBirdFlowEvent> NetBirdFlowEvents => Set<NetBirdFlowEvent>();
    public DbSet<NetBirdManagementEvent> NetBirdManagementEvents => Set<NetBirdManagementEvent>();
    public DbSet<Iso27001Attestation> Iso27001Attestations => Set<Iso27001Attestation>();

    private static void ConfigureV0250(ModelBuilder b)
    {
        // TrafficTraceEvents forensic 30-day indexes
        b.Entity<TrafficTraceEvent>().Property(x => x.Provider).HasDefaultValue("traefik");
        b.Entity<TrafficTraceEvent>().HasIndex(x => new { x.ClientIp, x.ReceivedAt });
        b.Entity<TrafficTraceEvent>().HasIndex(x => new { x.Host, x.ReceivedAt });
        b.Entity<TrafficTraceEvent>().HasIndex(x => new { x.Status, x.ReceivedAt });
        b.Entity<TrafficTraceEvent>().HasIndex(x => new { x.Provider, x.NodeName, x.ReceivedAt });
        b.Entity<TrafficTraceEvent>().HasIndex(x => x.RequestId);
        b.Entity<TrafficTraceEvent>().HasIndex(x => new { x.AttackTag, x.ReceivedAt });

        // IngressNodes / Routes / ConfigFiles / AuditFindings
        b.Entity<IngressNode>().HasIndex(x => new { x.IntegrationId, x.Provider, x.NodeName }).IsUnique();
        b.Entity<IngressNode>().HasIndex(x => new { x.Site, x.Provider, x.ClusterGroup });
        b.Entity<IngressNode>().HasOne<Integration>().WithMany().HasForeignKey(x => x.IntegrationId).OnDelete(DeleteBehavior.Cascade);

        b.Entity<IngressRoute>().HasIndex(x => new { x.NodeId, x.RouteKey }).IsUnique();
        b.Entity<IngressRoute>().HasIndex(x => new { x.Provider, x.Status });
        b.Entity<IngressRoute>().HasOne<IngressNode>().WithMany().HasForeignKey(x => x.NodeId).OnDelete(DeleteBehavior.Cascade);

        b.Entity<IngressConfigFile>().HasIndex(x => new { x.NodeId, x.RelativePath }).IsUnique();
        b.Entity<IngressConfigFile>().HasOne<IngressNode>().WithMany().HasForeignKey(x => x.NodeId).OnDelete(DeleteBehavior.Cascade);

        b.Entity<IngressAuditFinding>().HasIndex(x => x.Fingerprint).IsUnique();
        b.Entity<IngressAuditFinding>().HasIndex(x => new { x.ResolvedAt, x.Severity, x.LastSeenAt });

        // NetBird Forensic Directory, Resources, DNS Cache, Flows & Management Events
        b.Entity<NetBirdPeerDirectoryEntry>().HasIndex(x => new { x.Site, x.PeerId }).IsUnique();
        b.Entity<NetBirdPeerDirectoryEntry>().HasIndex(x => new { x.OverlayIp, x.UpdatedAt });
        b.Entity<NetBirdPeerDirectoryEntry>().HasIndex(x => x.UserEmail);

        b.Entity<NetBirdResourceEntry>().HasIndex(x => new { x.Site, x.NetworkName, x.ResourceName }).IsUnique();

        b.Entity<NetBirdResourceDnsCacheEntry>().HasIndex(x => new { x.Domain, x.ResolvedIp }).IsUnique();
        b.Entity<NetBirdResourceDnsCacheEntry>().HasIndex(x => new { x.ResolvedIp, x.LastSeenAt });

        b.Entity<NetBirdFlowEvent>().HasIndex(x => new { x.RouterName, x.EventId }).IsUnique();
        b.Entity<NetBirdFlowEvent>().HasIndex(x => new { x.UserEmail, x.OccurredAt });
        b.Entity<NetBirdFlowEvent>().HasIndex(x => new { x.SourcePeerIp, x.OccurredAt });
        b.Entity<NetBirdFlowEvent>().HasIndex(x => new { x.DestinationIp, x.OccurredAt });
        b.Entity<NetBirdFlowEvent>().HasIndex(x => new { x.DestinationScope, x.OccurredAt });
        b.Entity<NetBirdFlowEvent>().HasIndex(x => x.ReceivedAt);

        b.Entity<NetBirdManagementEvent>().HasIndex(x => new { x.Site, x.ExternalId }).IsUnique();
        b.Entity<NetBirdManagementEvent>().HasIndex(x => x.OccurredAt);

        // ISO 27001 Attestations
        b.Entity<Iso27001Attestation>().HasIndex(x => new { x.ControlFamily, x.AttestedAt });
    }
}
