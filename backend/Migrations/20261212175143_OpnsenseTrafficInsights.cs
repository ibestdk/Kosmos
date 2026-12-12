using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class OpnsenseTrafficInsights : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "Backend",
                table: "FirewallEvents",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "BackendServer",
                table: "FirewallEvents",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "DurationMs",
                table: "FirewallEvents",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Frontend",
                table: "FirewallEvents",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "HttpStatus",
                table: "FirewallEvents",
                type: "integer",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_FirewallEvents_Kind_ReceivedAt",
                table: "FirewallEvents",
                columns: new[] { "Kind", "ReceivedAt" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_FirewallEvents_Kind_ReceivedAt",
                table: "FirewallEvents");

            migrationBuilder.DropColumn(
                name: "Backend",
                table: "FirewallEvents");

            migrationBuilder.DropColumn(
                name: "BackendServer",
                table: "FirewallEvents");

            migrationBuilder.DropColumn(
                name: "DurationMs",
                table: "FirewallEvents");

            migrationBuilder.DropColumn(
                name: "Frontend",
                table: "FirewallEvents");

            migrationBuilder.DropColumn(
                name: "HttpStatus",
                table: "FirewallEvents");
        }
    }
}
