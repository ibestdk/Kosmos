using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class V0254FirewallRollups : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "FirewallDestHourly",
                columns: table => new
                {
                    BucketHour = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    Kind = table.Column<string>(type: "text", nullable: false),
                    Direction = table.Column<string>(type: "text", nullable: false),
                    DestinationIp = table.Column<string>(type: "text", nullable: false),
                    DestinationPort = table.Column<int>(type: "integer", nullable: false),
                    Protocol = table.Column<string>(type: "text", nullable: false),
                    TotalCount = table.Column<long>(type: "bigint", nullable: false),
                    PassedCount = table.Column<long>(type: "bigint", nullable: false),
                    BlockedCount = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_FirewallDestHourly", x => new { x.BucketHour, x.Kind, x.Direction, x.DestinationIp, x.DestinationPort, x.Protocol });
                });

            migrationBuilder.CreateTable(
                name: "FirewallHourlyRollups",
                columns: table => new
                {
                    BucketHour = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    Firewall = table.Column<string>(type: "text", nullable: false),
                    Kind = table.Column<string>(type: "text", nullable: false),
                    Action = table.Column<string>(type: "text", nullable: false),
                    Direction = table.Column<string>(type: "text", nullable: false),
                    EventCount = table.Column<long>(type: "bigint", nullable: false),
                    Http4xxCount = table.Column<long>(type: "bigint", nullable: false),
                    Http5xxCount = table.Column<long>(type: "bigint", nullable: false),
                    HttpOkCount = table.Column<long>(type: "bigint", nullable: false),
                    DurationSumMs = table.Column<long>(type: "bigint", nullable: false),
                    DurationCount = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_FirewallHourlyRollups", x => new { x.BucketHour, x.Firewall, x.Kind, x.Action, x.Direction });
                });

            migrationBuilder.CreateTable(
                name: "FirewallRollupHours",
                columns: table => new
                {
                    BucketHour = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    ComputedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    EventCount = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_FirewallRollupHours", x => x.BucketHour);
                });

            migrationBuilder.CreateTable(
                name: "FirewallSourceIpHourly",
                columns: table => new
                {
                    BucketHour = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    Kind = table.Column<string>(type: "text", nullable: false),
                    Direction = table.Column<string>(type: "text", nullable: false),
                    SourceIp = table.Column<string>(type: "text", nullable: false),
                    TotalCount = table.Column<long>(type: "bigint", nullable: false),
                    PassedCount = table.Column<long>(type: "bigint", nullable: false),
                    BlockedCount = table.Column<long>(type: "bigint", nullable: false),
                    LastSeenAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_FirewallSourceIpHourly", x => new { x.BucketHour, x.Kind, x.Direction, x.SourceIp });
                });

            migrationBuilder.CreateIndex(
                name: "IX_FirewallDestHourly_Kind_Direction_BucketHour",
                table: "FirewallDestHourly",
                columns: new[] { "Kind", "Direction", "BucketHour" });

            migrationBuilder.CreateIndex(
                name: "IX_FirewallHourlyRollups_Kind_BucketHour",
                table: "FirewallHourlyRollups",
                columns: new[] { "Kind", "BucketHour" });

            migrationBuilder.CreateIndex(
                name: "IX_FirewallSourceIpHourly_Kind_Direction_BucketHour",
                table: "FirewallSourceIpHourly",
                columns: new[] { "Kind", "Direction", "BucketHour" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "FirewallDestHourly");

            migrationBuilder.DropTable(
                name: "FirewallHourlyRollups");

            migrationBuilder.DropTable(
                name: "FirewallRollupHours");

            migrationBuilder.DropTable(
                name: "FirewallSourceIpHourly");
        }
    }
}
