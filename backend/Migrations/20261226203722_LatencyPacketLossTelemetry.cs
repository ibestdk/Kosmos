using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class LatencyPacketLossTelemetry : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<double>(
                name: "LatencyMs",
                table: "Metrics",
                type: "double precision",
                nullable: true);

            migrationBuilder.AddColumn<double>(
                name: "PacketLossPct",
                table: "Metrics",
                type: "double precision",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Probe",
                table: "Metrics",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "SourceKey",
                table: "Metrics",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Target",
                table: "Metrics",
                type: "text",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "LatencyMs",
                table: "Metrics");

            migrationBuilder.DropColumn(
                name: "PacketLossPct",
                table: "Metrics");

            migrationBuilder.DropColumn(
                name: "Probe",
                table: "Metrics");

            migrationBuilder.DropColumn(
                name: "SourceKey",
                table: "Metrics");

            migrationBuilder.DropColumn(
                name: "Target",
                table: "Metrics");
        }
    }
}
