using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Kosmos.Api.Migrations
{
    /// <inheritdoc />
    public partial class LeastPrivilegeAudit : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE FUNCTION public.kosmos_expire_audit() RETURNS void
                LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $retention$
                DECLARE
                    days integer := 365;
                    candidate text;
                    expires timestamptz;
                BEGIN
                    SELECT "Value" INTO candidate FROM public."Settings" WHERE "Key" = 'AuditRetentionDays';
                    IF candidate ~ '^[0-9]{1,4}$' AND candidate::integer BETWEEN 30 AND 3650 THEN
                        days := candidate::integer;
                    END IF;
                    expires := CURRENT_TIMESTAMP - make_interval(days => days);
                    DELETE FROM public."Activities" WHERE "At" < expires AND "Action" <> 'Comment';
                    UPDATE public."Activities"
                    SET "RequestId" = NULL, "IpAddress" = NULL, "UserAgent" = NULL, "Platform" = NULL
                    WHERE "At" < expires AND "Action" = 'Comment' AND "RequestId" IS NOT NULL;
                END
                $retention$;
                REVOKE ALL ON FUNCTION public.kosmos_expire_audit() FROM PUBLIC;
                """);

            migrationBuilder.CreateIndex(
                name: "IX_Activities_Entity_IpAddress_At",
                table: "Activities",
                columns: new[] { "Entity", "IpAddress", "At" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("DROP FUNCTION public.kosmos_expire_audit();");

            migrationBuilder.DropIndex(
                name: "IX_Activities_Entity_IpAddress_At",
                table: "Activities");
        }
    }
}
