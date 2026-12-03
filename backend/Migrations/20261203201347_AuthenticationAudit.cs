using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class AuthenticationAudit : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "ActorId",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "Asn",
                table: "Activities",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Assurance",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "AuthenticationFactors",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "AuthenticationMethod",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "City",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Country",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "DeviceName",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "DeviceSource",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "IpAddress",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Issuer",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Network",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Outcome",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Platform",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "ProviderSubject",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Region",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "RequestId",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Role",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "UserAgent",
                table: "Activities",
                type: "text",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_Activities_Entity_At_Id",
                table: "Activities",
                columns: new[] { "Entity", "At", "Id" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_Activities_Entity_At_Id",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "ActorId",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "Asn",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "Assurance",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "AuthenticationFactors",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "AuthenticationMethod",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "City",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "Country",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "DeviceName",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "DeviceSource",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "IpAddress",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "Issuer",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "Network",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "Outcome",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "Platform",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "ProviderSubject",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "Region",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "RequestId",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "Role",
                table: "Activities");

            migrationBuilder.DropColumn(
                name: "UserAgent",
                table: "Activities");
        }
    }
}
