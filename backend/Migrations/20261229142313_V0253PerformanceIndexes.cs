using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class V0253PerformanceIndexes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_FirewallEvents_SourceIp_ReceivedAt",
                table: "FirewallEvents");

            migrationBuilder.CreateIndex(
                name: "IX_FirewallEvents_ReceivedAt_Brin",
                table: "FirewallEvents",
                column: "ReceivedAt")
                .Annotation("Npgsql:IndexMethod", "brin");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_FirewallEvents_ReceivedAt_Brin",
                table: "FirewallEvents");

            migrationBuilder.CreateIndex(
                name: "IX_FirewallEvents_SourceIp_ReceivedAt",
                table: "FirewallEvents",
                columns: new[] { "SourceIp", "ReceivedAt" });
        }
    }
}
