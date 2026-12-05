using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class OperationsDesk : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "AcknowledgedAt",
                table: "Incidents",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "AcknowledgedBy",
                table: "Incidents",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "AnalysisDecision",
                table: "Incidents",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "AnalysisReviewedBy",
                table: "Incidents",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string[]>(
                name: "Checklist",
                table: "Incidents",
                type: "text[]",
                nullable: false,
                defaultValue: new string[0]);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "DutyDueAt",
                table: "Incidents",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "DutyEscalatedAt",
                table: "Incidents",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "DutyEscalation",
                table: "Incidents",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "ReviewedAnalysisId",
                table: "Incidents",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "AuditReceipts",
                columns: table => new
                {
                    ActivityId = table.Column<long>(type: "bigint", nullable: false),
                    At = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_AuditReceipts", x => x.ActivityId);
                    table.ForeignKey(
                        name: "FK_AuditReceipts_Activities_ActivityId",
                        column: x => x.ActivityId,
                        principalTable: "Activities",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "DutyHours",
                columns: table => new
                {
                    Hour = table.Column<int>(type: "integer", nullable: false),
                    Primary = table.Column<string>(type: "text", nullable: false),
                    Escalation = table.Column<string>(type: "text", nullable: false),
                    EscalateAfter = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_DutyHours", x => x.Hour);
                });

            migrationBuilder.CreateTable(
                name: "MonitoredServices",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Name = table.Column<string>(type: "text", nullable: false),
                    Site = table.Column<string>(type: "text", nullable: false),
                    Target = table.Column<decimal>(type: "numeric", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_MonitoredServices", x => x.Id);
                    table.ForeignKey(
                        name: "FK_MonitoredServices_Sites_Site",
                        column: x => x.Site,
                        principalTable: "Sites",
                        principalColumn: "Name",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "OperationsNotices",
                columns: table => new
                {
                    Key = table.Column<string>(type: "text", nullable: false),
                    Kind = table.Column<string>(type: "text", nullable: false),
                    Message = table.Column<string>(type: "text", nullable: false),
                    Recipient = table.Column<string>(type: "text", nullable: true),
                    IncidentId = table.Column<Guid>(type: "uuid", nullable: true),
                    At = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    ForwardedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_OperationsNotices", x => x.Key);
                    table.ForeignKey(
                        name: "FK_OperationsNotices_Incidents_IncidentId",
                        column: x => x.IncidentId,
                        principalTable: "Incidents",
                        principalColumn: "Id");
                });

            migrationBuilder.CreateTable(
                name: "ServiceDependencies",
                columns: table => new
                {
                    ServiceId = table.Column<Guid>(type: "uuid", nullable: false),
                    AssetId = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ServiceDependencies", x => new { x.ServiceId, x.AssetId });
                    table.ForeignKey(
                        name: "FK_ServiceDependencies_Assets_AssetId",
                        column: x => x.AssetId,
                        principalTable: "Assets",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ServiceDependencies_MonitoredServices_ServiceId",
                        column: x => x.ServiceId,
                        principalTable: "MonitoredServices",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "ServiceMinutes",
                columns: table => new
                {
                    ServiceId = table.Column<Guid>(type: "uuid", nullable: false),
                    At = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    Status = table.Column<string>(type: "text", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ServiceMinutes", x => new { x.ServiceId, x.At });
                    table.ForeignKey(
                        name: "FK_ServiceMinutes_MonitoredServices_ServiceId",
                        column: x => x.ServiceId,
                        principalTable: "MonitoredServices",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Alerts_AssetId_Source_LastSeen",
                table: "Alerts",
                columns: new[] { "AssetId", "Source", "LastSeen" });

            migrationBuilder.CreateIndex(
                name: "IX_MonitoredServices_Site_Name",
                table: "MonitoredServices",
                columns: new[] { "Site", "Name" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_OperationsNotices_At",
                table: "OperationsNotices",
                column: "At");

            migrationBuilder.CreateIndex(
                name: "IX_OperationsNotices_ForwardedAt_At",
                table: "OperationsNotices",
                columns: new[] { "ForwardedAt", "At" });

            migrationBuilder.CreateIndex(
                name: "IX_OperationsNotices_IncidentId",
                table: "OperationsNotices",
                column: "IncidentId");

            migrationBuilder.CreateIndex(
                name: "IX_ServiceDependencies_AssetId",
                table: "ServiceDependencies",
                column: "AssetId");

            migrationBuilder.CreateIndex(
                name: "IX_ServiceMinutes_At",
                table: "ServiceMinutes",
                column: "At");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "AuditReceipts");

            migrationBuilder.DropTable(
                name: "DutyHours");

            migrationBuilder.DropTable(
                name: "OperationsNotices");

            migrationBuilder.DropTable(
                name: "ServiceDependencies");

            migrationBuilder.DropTable(
                name: "ServiceMinutes");

            migrationBuilder.DropTable(
                name: "MonitoredServices");

            migrationBuilder.DropIndex(
                name: "IX_Alerts_AssetId_Source_LastSeen",
                table: "Alerts");

            migrationBuilder.DropColumn(
                name: "AcknowledgedAt",
                table: "Incidents");

            migrationBuilder.DropColumn(
                name: "AcknowledgedBy",
                table: "Incidents");

            migrationBuilder.DropColumn(
                name: "AnalysisDecision",
                table: "Incidents");

            migrationBuilder.DropColumn(
                name: "AnalysisReviewedBy",
                table: "Incidents");

            migrationBuilder.DropColumn(
                name: "Checklist",
                table: "Incidents");

            migrationBuilder.DropColumn(
                name: "DutyDueAt",
                table: "Incidents");

            migrationBuilder.DropColumn(
                name: "DutyEscalatedAt",
                table: "Incidents");

            migrationBuilder.DropColumn(
                name: "DutyEscalation",
                table: "Incidents");

            migrationBuilder.DropColumn(
                name: "ReviewedAnalysisId",
                table: "Incidents");
        }
    }
}
