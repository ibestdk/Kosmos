using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class ServiceImpactView : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "Owner",
                table: "MonitoredServices",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "ServiceId",
                table: "IncidentEvidence",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "ServiceProxyBackends",
                columns: table => new
                {
                    ServiceId = table.Column<Guid>(type: "uuid", nullable: false),
                    Firewall = table.Column<string>(type: "text", nullable: false),
                    Backend = table.Column<string>(type: "text", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ServiceProxyBackends", x => new { x.ServiceId, x.Firewall, x.Backend });
                    table.ForeignKey(
                        name: "FK_ServiceProxyBackends_MonitoredServices_ServiceId",
                        column: x => x.ServiceId,
                        principalTable: "MonitoredServices",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ServiceProxyBackends_Firewall_Backend",
                table: "ServiceProxyBackends",
                columns: new[] { "Firewall", "Backend" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ServiceProxyBackends");

            migrationBuilder.DropColumn(
                name: "Owner",
                table: "MonitoredServices");

            migrationBuilder.DropColumn(
                name: "ServiceId",
                table: "IncidentEvidence");
        }
    }
}
