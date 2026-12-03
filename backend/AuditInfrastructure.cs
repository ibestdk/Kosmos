using System.Diagnostics;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class RuntimeDatabase
{
    public static void ValidatePassword(string value)
    {
        if (value.Length is < 32 or > 128 || value.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('-' or '_')))
            throw new InvalidOperationException("KOSMOS_APP_DB_PASSWORD must have 32–128 ASCII letters, digits, hyphens or underscores.");
    }

    public static async Task Provision(Store db, string password)
    {
        ValidatePassword(password);
        var salt = RandomNumberGenerator.GetBytes(16);
        var salted = Rfc2898DeriveBytes.Pbkdf2(password, salt, 4096, HashAlgorithmName.SHA256, 32);
        var stored = SHA256.HashData(HMACSHA256.HashData(salted, Encoding.ASCII.GetBytes("Client Key")));
        var server = HMACSHA256.HashData(salted, Encoding.ASCII.GetBytes("Server Key"));
        var verifier = $"SCRAM-SHA-256$4096:{Convert.ToBase64String(salt)}${Convert.ToBase64String(stored)}:{Convert.ToBase64String(server)}";
        CryptographicOperations.ZeroMemory(salted);
        CryptographicOperations.ZeroMemory(stored);
        CryptographicOperations.ZeroMemory(server);

        var connection = db.Database.GetDbConnection();
        await using var transaction = await db.Database.BeginTransactionAsync();
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904018)");
        await db.Database.ExecuteSqlRawAsync("""
            DO $role$
            BEGIN
                IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'kosmos_app') THEN
                    CREATE ROLE kosmos_app;
                END IF;
            END
            $role$
            """);
        // PostgreSQL role DDL requires a literal. Verifier characters come solely from base64 and fixed punctuation.
        await using var command = connection.CreateCommand();
        command.Transaction = Microsoft.EntityFrameworkCore.Storage.DbContextTransactionExtensions.GetDbTransaction(transaction);
        command.CommandText = "ALTER ROLE kosmos_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD '" + verifier + "'";
        await command.ExecuteNonQueryAsync();

        await db.Database.ExecuteSqlRawAsync("""
            REVOKE CREATE ON SCHEMA public FROM kosmos_app;
            GRANT USAGE ON SCHEMA public TO kosmos_app;
            GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO kosmos_app;
            GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO kosmos_app;
            REVOKE ALL ON public."__EFMigrationsHistory" FROM kosmos_app;
            GRANT SELECT ON public."__EFMigrationsHistory" TO kosmos_app;
            REVOKE UPDATE, DELETE, TRUNCATE ON public."Activities" FROM kosmos_app;
            GRANT EXECUTE ON FUNCTION public.kosmos_expire_audit() TO kosmos_app;
            """);
        await transaction.CommitAsync();
    }
}

internal sealed class RequestAudit(RequestDelegate next, ILogger<RequestAudit> logger, IConfiguration configuration)
{
    public async Task InvokeAsync(HttpContext context)
    {
        var path = context.Request.Path;
        if (configuration["REQUEST_AUDIT_LOG"] == "false" ||
            !(path.StartsWithSegments("/api/v1") || path == "/signin-authentik"))
        {
            await next(context);
            return;
        }

        var start = Stopwatch.GetTimestamp();
        try { await next(context); }
        finally
        {
            var route = (context.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText ??
                (path == "/signin-authentik" ? "/signin-authentik" : "/api/v1/{unmatched}");
            var identity = context.User.FindFirstValue(ClaimTypes.NameIdentifier);
            var ip = context.Connection.RemoteIpAddress;
            logger.LogInformation(
                "RequestAudit {Method} {Route} {HttpStatus} {DurationMs} {RequestId} {ActorId} {RemoteIp}",
                context.Request.Method, route, context.Response.StatusCode, Math.Round(Stopwatch.GetElapsedTime(start).TotalMilliseconds, 2),
                context.TraceIdentifier, identity, ip?.IsIPv4MappedToIPv6 == true ? ip.MapToIPv4().ToString() : ip?.ToString());
        }
    }
}
