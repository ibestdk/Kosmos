using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class V0250IngressVpnIsoPlatform : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "AttackTag",
                table: "TrafficTraceEvents",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Method",
                table: "TrafficTraceEvents",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "NodeName",
                table: "TrafficTraceEvents",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<double>(
                name: "OriginDurationMs",
                table: "TrafficTraceEvents",
                type: "double precision",
                nullable: true);

            migrationBuilder.AddColumn<double>(
                name: "OverheadMs",
                table: "TrafficTraceEvents",
                type: "double precision",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Path",
                table: "TrafficTraceEvents",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Provider",
                table: "TrafficTraceEvents",
                type: "text",
                nullable: false,
                defaultValue: "traefik");

            migrationBuilder.AddColumn<string>(
                name: "UserAgent",
                table: "TrafficTraceEvents",
                type: "text",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "IngressAuditFindings",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Site = table.Column<string>(type: "text", nullable: false),
                    Provider = table.Column<string>(type: "text", nullable: false),
                    ClusterGroup = table.Column<string>(type: "text", nullable: false),
                    NodeId = table.Column<Guid>(type: "uuid", nullable: true),
                    NodeName = table.Column<string>(type: "text", nullable: false),
                    RouteKey = table.Column<string>(type: "text", nullable: false),
                    RuleCode = table.Column<string>(type: "text", nullable: false),
                    Severity = table.Column<string>(type: "text", nullable: false),
                    Title = table.Column<string>(type: "text", nullable: false),
                    Detail = table.Column<string>(type: "text", nullable: false),
                    Fingerprint = table.Column<string>(type: "text", nullable: false),
                    FirstSeenAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    LastSeenAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    ResolvedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_IngressAuditFindings", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "IngressNodes",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    IntegrationId = table.Column<Guid>(type: "uuid", nullable: false),
                    Site = table.Column<string>(type: "text", nullable: false),
                    Provider = table.Column<string>(type: "text", nullable: false),
                    NodeName = table.Column<string>(type: "text", nullable: false),
                    ClusterGroup = table.Column<string>(type: "text", nullable: false),
                    DriftMode = table.Column<string>(type: "text", nullable: false),
                    Version = table.Column<string>(type: "text", nullable: false),
                    AgentVersion = table.Column<string>(type: "text", nullable: false),
                    Status = table.Column<string>(type: "text", nullable: false),
                    LastHeartbeatAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    LastSnapshotAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    ConfigHash = table.Column<string>(type: "text", nullable: false),
                    FileTreeHash = table.Column<string>(type: "text", nullable: false),
                    RouteCount = table.Column<int>(type: "integer", nullable: false),
                    ServiceCount = table.Column<int>(type: "integer", nullable: false),
                    MiddlewareCount = table.Column<int>(type: "integer", nullable: false),
                    FileCount = table.Column<int>(type: "integer", nullable: false),
                    ErrorCount = table.Column<int>(type: "integer", nullable: false),
                    WarningCount = table.Column<int>(type: "integer", nullable: false),
                    SpoolBytes = table.Column<long>(type: "bigint", nullable: false),
                    DroppedEvents = table.Column<long>(type: "bigint", nullable: false),
                    SummaryJson = table.Column<string>(type: "text", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_IngressNodes", x => x.Id);
                    table.ForeignKey(
                        name: "FK_IngressNodes_Integrations_IntegrationId",
                        column: x => x.IntegrationId,
                        principalTable: "Integrations",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "Iso27001Attestations",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    ControlFamily = table.Column<string>(type: "text", nullable: false),
                    Title = table.Column<string>(type: "text", nullable: false),
                    Status = table.Column<string>(type: "text", nullable: false),
                    Notes = table.Column<string>(type: "text", nullable: true),
                    EvidenceHash = table.Column<string>(type: "text", nullable: true),
                    AttestedBy = table.Column<string>(type: "text", nullable: false),
                    AttestedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    NextReviewDueAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Iso27001Attestations", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "NetBirdFlowEvents",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    IntegrationId = table.Column<Guid>(type: "uuid", nullable: true),
                    EventId = table.Column<string>(type: "text", nullable: false),
                    Site = table.Column<string>(type: "text", nullable: false),
                    RouterName = table.Column<string>(type: "text", nullable: false),
                    OccurredAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    ReceivedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    SourcePeerIp = table.Column<string>(type: "text", nullable: false),
                    SourcePort = table.Column<int>(type: "integer", nullable: true),
                    NatSourceIp = table.Column<string>(type: "text", nullable: true),
                    NatSourcePort = table.Column<int>(type: "integer", nullable: true),
                    DestinationIp = table.Column<string>(type: "text", nullable: false),
                    DestinationPort = table.Column<int>(type: "integer", nullable: true),
                    Protocol = table.Column<string>(type: "text", nullable: false),
                    DestinationScope = table.Column<string>(type: "text", nullable: false),
                    MatchedResource = table.Column<string>(type: "text", nullable: true),
                    PeerId = table.Column<string>(type: "text", nullable: true),
                    PeerName = table.Column<string>(type: "text", nullable: true),
                    UserEmail = table.Column<string>(type: "text", nullable: true),
                    UserName = table.Column<string>(type: "text", nullable: true),
                    PeerGroups = table.Column<string[]>(type: "text[]", nullable: false),
                    BytesSent = table.Column<long>(type: "bigint", nullable: false),
                    BytesReceived = table.Column<long>(type: "bigint", nullable: false),
                    DurationMs = table.Column<double>(type: "double precision", nullable: false),
                    Action = table.Column<string>(type: "text", nullable: false),
                    SourceKind = table.Column<string>(type: "text", nullable: false),
                    AnomalyTag = table.Column<string>(type: "text", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_NetBirdFlowEvents", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "NetBirdManagementEvents",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Site = table.Column<string>(type: "text", nullable: false),
                    ExternalId = table.Column<string>(type: "text", nullable: false),
                    OccurredAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    ActivityCode = table.Column<string>(type: "text", nullable: false),
                    ActivityName = table.Column<string>(type: "text", nullable: false),
                    InitiatorEmail = table.Column<string>(type: "text", nullable: true),
                    InitiatorName = table.Column<string>(type: "text", nullable: true),
                    TargetName = table.Column<string>(type: "text", nullable: true),
                    Detail = table.Column<string>(type: "text", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_NetBirdManagementEvents", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "NetBirdPeerDirectory",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Site = table.Column<string>(type: "text", nullable: false),
                    PeerId = table.Column<string>(type: "text", nullable: false),
                    Name = table.Column<string>(type: "text", nullable: false),
                    OverlayIp = table.Column<string>(type: "text", nullable: false),
                    UserId = table.Column<string>(type: "text", nullable: true),
                    UserEmail = table.Column<string>(type: "text", nullable: true),
                    UserName = table.Column<string>(type: "text", nullable: true),
                    Role = table.Column<string>(type: "text", nullable: false),
                    Os = table.Column<string>(type: "text", nullable: false),
                    Version = table.Column<string>(type: "text", nullable: false),
                    Connected = table.Column<bool>(type: "boolean", nullable: false),
                    Groups = table.Column<string[]>(type: "text[]", nullable: false),
                    LastSeenAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_NetBirdPeerDirectory", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "NetBirdResourceDnsCache",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Domain = table.Column<string>(type: "text", nullable: false),
                    ResolvedIp = table.Column<string>(type: "text", nullable: false),
                    ResourceName = table.Column<string>(type: "text", nullable: false),
                    NetworkName = table.Column<string>(type: "text", nullable: false),
                    Scope = table.Column<string>(type: "text", nullable: false),
                    FirstSeenAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    LastSeenAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_NetBirdResourceDnsCache", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "NetBirdResources",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Site = table.Column<string>(type: "text", nullable: false),
                    NetworkName = table.Column<string>(type: "text", nullable: false),
                    ResourceName = table.Column<string>(type: "text", nullable: false),
                    Address = table.Column<string>(type: "text", nullable: false),
                    Scope = table.Column<string>(type: "text", nullable: false),
                    Enabled = table.Column<bool>(type: "boolean", nullable: false),
                    Groups = table.Column<string[]>(type: "text[]", nullable: false),
                    Routers = table.Column<string[]>(type: "text[]", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_NetBirdResources", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "IngressConfigFiles",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    NodeId = table.Column<Guid>(type: "uuid", nullable: false),
                    RelativePath = table.Column<string>(type: "text", nullable: false),
                    ProjectGroup = table.Column<string>(type: "text", nullable: false),
                    Sha256 = table.Column<string>(type: "text", nullable: false),
                    SizeBytes = table.Column<long>(type: "bigint", nullable: false),
                    IsBackupStray = table.Column<bool>(type: "boolean", nullable: false),
                    SyntaxValid = table.Column<bool>(type: "boolean", nullable: false),
                    SyntaxError = table.Column<string>(type: "text", nullable: true),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_IngressConfigFiles", x => x.Id);
                    table.ForeignKey(
                        name: "FK_IngressConfigFiles_IngressNodes_NodeId",
                        column: x => x.NodeId,
                        principalTable: "IngressNodes",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "IngressRoutes",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    NodeId = table.Column<Guid>(type: "uuid", nullable: false),
                    Provider = table.Column<string>(type: "text", nullable: false),
                    RouteKey = table.Column<string>(type: "text", nullable: false),
                    Name = table.Column<string>(type: "text", nullable: false),
                    ProjectGroup = table.Column<string>(type: "text", nullable: false),
                    SourceFile = table.Column<string>(type: "text", nullable: false),
                    Protocol = table.Column<string>(type: "text", nullable: false),
                    Domains = table.Column<string[]>(type: "text[]", nullable: false),
                    Rule = table.Column<string>(type: "text", nullable: false),
                    EntryPoints = table.Column<string[]>(type: "text[]", nullable: false),
                    ServiceName = table.Column<string>(type: "text", nullable: false),
                    BackendTargets = table.Column<string[]>(type: "text[]", nullable: false),
                    Middlewares = table.Column<string[]>(type: "text[]", nullable: false),
                    TlsEnabled = table.Column<bool>(type: "boolean", nullable: false),
                    CertResolver = table.Column<string>(type: "text", nullable: false),
                    CertExpiresAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    Status = table.Column<string>(type: "text", nullable: false),
                    Errors = table.Column<string[]>(type: "text[]", nullable: false),
                    Warnings = table.Column<string[]>(type: "text[]", nullable: false),
                    ReadyEndpoints = table.Column<int>(type: "integer", nullable: true),
                    TotalEndpoints = table.Column<int>(type: "integer", nullable: true),
                    ConfigHash = table.Column<string>(type: "text", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_IngressRoutes", x => x.Id);
                    table.ForeignKey(
                        name: "FK_IngressRoutes_IngressNodes_NodeId",
                        column: x => x.NodeId,
                        principalTable: "IngressNodes",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_TrafficTraceEvents_AttackTag_ReceivedAt",
                table: "TrafficTraceEvents",
                columns: new[] { "AttackTag", "ReceivedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_TrafficTraceEvents_ClientIp_ReceivedAt",
                table: "TrafficTraceEvents",
                columns: new[] { "ClientIp", "ReceivedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_TrafficTraceEvents_Host_ReceivedAt",
                table: "TrafficTraceEvents",
                columns: new[] { "Host", "ReceivedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_TrafficTraceEvents_Provider_NodeName_ReceivedAt",
                table: "TrafficTraceEvents",
                columns: new[] { "Provider", "NodeName", "ReceivedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_TrafficTraceEvents_RequestId",
                table: "TrafficTraceEvents",
                column: "RequestId");

            migrationBuilder.CreateIndex(
                name: "IX_TrafficTraceEvents_Status_ReceivedAt",
                table: "TrafficTraceEvents",
                columns: new[] { "Status", "ReceivedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_IngressAuditFindings_Fingerprint",
                table: "IngressAuditFindings",
                column: "Fingerprint",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_IngressAuditFindings_ResolvedAt_Severity_LastSeenAt",
                table: "IngressAuditFindings",
                columns: new[] { "ResolvedAt", "Severity", "LastSeenAt" });

            migrationBuilder.CreateIndex(
                name: "IX_IngressConfigFiles_NodeId_RelativePath",
                table: "IngressConfigFiles",
                columns: new[] { "NodeId", "RelativePath" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_IngressNodes_IntegrationId_Provider_NodeName",
                table: "IngressNodes",
                columns: new[] { "IntegrationId", "Provider", "NodeName" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_IngressNodes_Site_Provider_ClusterGroup",
                table: "IngressNodes",
                columns: new[] { "Site", "Provider", "ClusterGroup" });

            migrationBuilder.CreateIndex(
                name: "IX_IngressRoutes_NodeId_RouteKey",
                table: "IngressRoutes",
                columns: new[] { "NodeId", "RouteKey" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_IngressRoutes_Provider_Status",
                table: "IngressRoutes",
                columns: new[] { "Provider", "Status" });

            migrationBuilder.CreateIndex(
                name: "IX_Iso27001Attestations_ControlFamily_AttestedAt",
                table: "Iso27001Attestations",
                columns: new[] { "ControlFamily", "AttestedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdFlowEvents_DestinationIp_OccurredAt",
                table: "NetBirdFlowEvents",
                columns: new[] { "DestinationIp", "OccurredAt" });

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdFlowEvents_DestinationScope_OccurredAt",
                table: "NetBirdFlowEvents",
                columns: new[] { "DestinationScope", "OccurredAt" });

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdFlowEvents_ReceivedAt",
                table: "NetBirdFlowEvents",
                column: "ReceivedAt");

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdFlowEvents_RouterName_EventId",
                table: "NetBirdFlowEvents",
                columns: new[] { "RouterName", "EventId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdFlowEvents_SourcePeerIp_OccurredAt",
                table: "NetBirdFlowEvents",
                columns: new[] { "SourcePeerIp", "OccurredAt" });

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdFlowEvents_UserEmail_OccurredAt",
                table: "NetBirdFlowEvents",
                columns: new[] { "UserEmail", "OccurredAt" });

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdManagementEvents_OccurredAt",
                table: "NetBirdManagementEvents",
                column: "OccurredAt");

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdManagementEvents_Site_ExternalId",
                table: "NetBirdManagementEvents",
                columns: new[] { "Site", "ExternalId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdPeerDirectory_OverlayIp_UpdatedAt",
                table: "NetBirdPeerDirectory",
                columns: new[] { "OverlayIp", "UpdatedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdPeerDirectory_Site_PeerId",
                table: "NetBirdPeerDirectory",
                columns: new[] { "Site", "PeerId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdPeerDirectory_UserEmail",
                table: "NetBirdPeerDirectory",
                column: "UserEmail");

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdResourceDnsCache_Domain_ResolvedIp",
                table: "NetBirdResourceDnsCache",
                columns: new[] { "Domain", "ResolvedIp" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdResourceDnsCache_ResolvedIp_LastSeenAt",
                table: "NetBirdResourceDnsCache",
                columns: new[] { "ResolvedIp", "LastSeenAt" });

            migrationBuilder.CreateIndex(
                name: "IX_NetBirdResources_Site_NetworkName_ResourceName",
                table: "NetBirdResources",
                columns: new[] { "Site", "NetworkName", "ResourceName" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "IngressAuditFindings");

            migrationBuilder.DropTable(
                name: "IngressConfigFiles");

            migrationBuilder.DropTable(
                name: "IngressRoutes");

            migrationBuilder.DropTable(
                name: "Iso27001Attestations");

            migrationBuilder.DropTable(
                name: "NetBirdFlowEvents");

            migrationBuilder.DropTable(
                name: "NetBirdManagementEvents");

            migrationBuilder.DropTable(
                name: "NetBirdPeerDirectory");

            migrationBuilder.DropTable(
                name: "NetBirdResourceDnsCache");

            migrationBuilder.DropTable(
                name: "NetBirdResources");

            migrationBuilder.DropTable(
                name: "IngressNodes");

            migrationBuilder.DropIndex(
                name: "IX_TrafficTraceEvents_AttackTag_ReceivedAt",
                table: "TrafficTraceEvents");

            migrationBuilder.DropIndex(
                name: "IX_TrafficTraceEvents_ClientIp_ReceivedAt",
                table: "TrafficTraceEvents");

            migrationBuilder.DropIndex(
                name: "IX_TrafficTraceEvents_Host_ReceivedAt",
                table: "TrafficTraceEvents");

            migrationBuilder.DropIndex(
                name: "IX_TrafficTraceEvents_Provider_NodeName_ReceivedAt",
                table: "TrafficTraceEvents");

            migrationBuilder.DropIndex(
                name: "IX_TrafficTraceEvents_RequestId",
                table: "TrafficTraceEvents");

            migrationBuilder.DropIndex(
                name: "IX_TrafficTraceEvents_Status_ReceivedAt",
                table: "TrafficTraceEvents");

            migrationBuilder.DropColumn(
                name: "AttackTag",
                table: "TrafficTraceEvents");

            migrationBuilder.DropColumn(
                name: "Method",
                table: "TrafficTraceEvents");

            migrationBuilder.DropColumn(
                name: "NodeName",
                table: "TrafficTraceEvents");

            migrationBuilder.DropColumn(
                name: "OriginDurationMs",
                table: "TrafficTraceEvents");

            migrationBuilder.DropColumn(
                name: "OverheadMs",
                table: "TrafficTraceEvents");

            migrationBuilder.DropColumn(
                name: "Path",
                table: "TrafficTraceEvents");

            migrationBuilder.DropColumn(
                name: "Provider",
                table: "TrafficTraceEvents");

            migrationBuilder.DropColumn(
                name: "UserAgent",
                table: "TrafficTraceEvents");
        }
    }
}
