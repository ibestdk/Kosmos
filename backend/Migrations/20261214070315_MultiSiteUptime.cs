using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class MultiSiteUptime : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_UptimeResults_CheckId_Configuration_At",
                table: "UptimeResults");

            migrationBuilder.AddColumn<Guid>(
                name: "ProbeId",
                table: "UptimeResults",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "AlertState",
                table: "UptimeChecks",
                type: "text",
                nullable: false,
                defaultValue: "Pending");

            migrationBuilder.AddColumn<bool>(
                name: "Headquarters",
                table: "UptimeChecks",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.Sql("""
                UPDATE "UptimeChecks" SET "AlertState" = CASE "State"
                    WHEN 'Down' THEN 'One site down'
                    WHEN 'Up' THEN 'Up'
                    ELSE 'Pending'
                END;
                """);

            migrationBuilder.CreateTable(
                name: "UptimeAgents",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Name = table.Column<string>(type: "text", nullable: false),
                    KeyHash = table.Column<string>(type: "text", nullable: false),
                    Enabled = table.Column<bool>(type: "boolean", nullable: false),
                    LastSeen = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    Offline = table.Column<bool>(type: "boolean", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_UptimeAgents", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "UptimeAgentChecks",
                columns: table => new
                {
                    CheckId = table.Column<Guid>(type: "uuid", nullable: false),
                    ProbeId = table.Column<Guid>(type: "uuid", nullable: false),
                    NextAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    Lease = table.Column<Guid>(type: "uuid", nullable: true),
                    LeaseUntil = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    State = table.Column<string>(type: "text", nullable: false),
                    Streak = table.Column<int>(type: "integer", nullable: false),
                    LastCheckedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    ConfigBlocked = table.Column<bool>(type: "boolean", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_UptimeAgentChecks", x => new { x.CheckId, x.ProbeId });
                    table.ForeignKey(
                        name: "FK_UptimeAgentChecks_UptimeAgents_ProbeId",
                        column: x => x.ProbeId,
                        principalTable: "UptimeAgents",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_UptimeAgentChecks_UptimeChecks_CheckId",
                        column: x => x.CheckId,
                        principalTable: "UptimeChecks",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_UptimeResults_CheckId_Configuration_ProbeId_At",
                table: "UptimeResults",
                columns: new[] { "CheckId", "Configuration", "ProbeId", "At" });

            migrationBuilder.CreateIndex(
                name: "IX_UptimeAgentChecks_ProbeId_NextAt",
                table: "UptimeAgentChecks",
                columns: new[] { "ProbeId", "NextAt" });

            migrationBuilder.CreateIndex(
                name: "IX_UptimeAgents_Name",
                table: "UptimeAgents",
                column: "Name",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "UptimeAgentChecks");

            migrationBuilder.DropTable(
                name: "UptimeAgents");

            migrationBuilder.DropIndex(
                name: "IX_UptimeResults_CheckId_Configuration_ProbeId_At",
                table: "UptimeResults");

            migrationBuilder.DropColumn(
                name: "ProbeId",
                table: "UptimeResults");

            migrationBuilder.DropColumn(
                name: "AlertState",
                table: "UptimeChecks");

            migrationBuilder.DropColumn(
                name: "Headquarters",
                table: "UptimeChecks");

            migrationBuilder.CreateIndex(
                name: "IX_UptimeResults_CheckId_Configuration_At",
                table: "UptimeResults",
                columns: new[] { "CheckId", "Configuration", "At" });
        }
    }
}
