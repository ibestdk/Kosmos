using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class OpenRouterGui : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "PolicyKey",
                table: "Analyses",
                type: "text",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "OpenRouterPolicies",
                columns: table => new
                {
                    Id = table.Column<int>(type: "integer", nullable: false),
                    Managed = table.Column<bool>(type: "boolean", nullable: false),
                    Enabled = table.Column<bool>(type: "boolean", nullable: false),
                    Primary = table.Column<string>(type: "text", nullable: true),
                    Fallback = table.Column<string>(type: "text", nullable: true),
                    PrimaryFree = table.Column<bool>(type: "boolean", nullable: false),
                    FallbackFree = table.Column<bool>(type: "boolean", nullable: false),
                    AllowPaid = table.Column<bool>(type: "boolean", nullable: false),
                    RequireZdr = table.Column<bool>(type: "boolean", nullable: false),
                    AutoTriage = table.Column<bool>(type: "boolean", nullable: false),
                    MaxPerRequest = table.Column<decimal>(type: "numeric", nullable: false),
                    UseEnvironmentKey = table.Column<bool>(type: "boolean", nullable: false),
                    ProtectedKey = table.Column<string>(type: "text", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_OpenRouterPolicies", x => x.Id);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "OpenRouterPolicies");

            migrationBuilder.DropColumn(
                name: "PolicyKey",
                table: "Analyses");
        }
    }
}
