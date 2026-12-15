using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class OpenVpnLoginAudit : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "VpnCommonName",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "VpnInstance",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "VpnPeerIp",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "VpnUsername",
                table: "Activities",
                type: "text",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "VpnCommonName",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "VpnInstance",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "VpnPeerIp",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "VpnUsername",
                table: "Activities");
        }
    }
}
