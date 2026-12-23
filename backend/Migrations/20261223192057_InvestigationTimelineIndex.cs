using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class InvestigationTimelineIndex : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // A failed concurrent build can leave an invalid index. Preserve the existing
            // SourceIp/ReceivedAt index while rebuilding the new one on a migration retry.
            migrationBuilder.Sql("""DROP INDEX CONCURRENTLY IF EXISTS "IX_FirewallEvents_IpTimeline";""",
                suppressTransaction: true);
            migrationBuilder.CreateIndex(
                name: "IX_FirewallEvents_IpTimeline",
                table: "FirewallEvents",
                columns: new[] { "SourceIp", "ReceivedAt" })
                .Annotation("Npgsql:CreatedConcurrently", true)
                .Annotation("Npgsql:IndexInclude", new[] { "Kind", "Firewall", "OccurredAt", "Id" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""DROP INDEX CONCURRENTLY IF EXISTS "IX_FirewallEvents_IpTimeline";""",
                suppressTransaction: true);
        }
    }
}
